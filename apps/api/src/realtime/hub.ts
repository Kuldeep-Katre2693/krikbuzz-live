import { STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { BallEvent, ChatEvent, Leaderboard, MatchAiEvent, PredictionEvent, PredictionWindow } from '@krikbuzz/shared';
import { WebSocket, WebSocketServer } from 'ws';
import type { MatchService } from '../services/matches.ts';
import { clockTime, serverClockId } from '../lib/server-clock.ts';

const batchSize = 128;

interface Subscription {
  socket: WebSocket;
  cursor: number;
  target: number;
  replaying: boolean;
  alive: boolean;
  acknowledgeReplay: boolean;
}

interface MatchFeed {
  clients: Set<Subscription>;
  dispatched: number;
  target: number;
  newest?: BallEvent;
  newestCommittedAt?: number;
  observedGap?: number;
  dispatching: boolean;
  windowSeq?: number;
  leaderboardSeq?: number;
  leaderboardDirty?: boolean;
  readingLeaderboard?: boolean;
}

function parseSubscription(target: string) {
  const query = new URLSearchParams(target.slice('/ws?'.length));
  if ([...query.keys()].some(key => key !== 'matchId' && key !== 'since' && key !== 'ready')) return null;
  const ids = query.getAll('matchId');
  const cursors = query.getAll('since');
  const matchId = ids[0];
  const cursor = cursors[0] ?? '0';
  const ready = query.getAll('ready');
  if (ids.length !== 1 || !matchId || !/^[a-zA-Z0-9_-]{1,64}$/.test(matchId)
    || cursors.length > 1 || !/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor))
    || ready.length > 1 || (ready.length === 1 && ready[0] !== '1')) return null;
  return { matchId, since: Number(cursor), acknowledgeReplay: ready.length === 1 };
}

function reject(socket: Duplex, status: number) {
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function attachBallHub(
  server: Server,
  history: Pick<MatchService, 'latestSeq' | 'ballBatch'>,
  { heartbeatMs = 30_000, maxBufferedBytes = 1_048_576, readLeaderboard }: {
    heartbeatMs?: number;
    maxBufferedBytes?: number;
    readLeaderboard?: (matchId: string) => Promise<Leaderboard>;
  } = {},
) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  const feeds = new Map<string, MatchFeed>();
  const upgrading = new Set<Duplex>();
  let closing = false;

  function send(client: Subscription, payload: string, bytes: number, seq?: number) {
    if (client.socket.readyState !== WebSocket.OPEN) return false;
    if (client.socket.bufferedAmount + bytes > maxBufferedBytes) {
      client.socket.terminate();
      return false;
    }
    client.socket.send(payload, error => {
      if (error) client.socket.terminate();
    });
    if (seq !== undefined) client.cursor = seq;
    return true;
  }

  async function replay(matchId: string, client: Subscription) {
    try {
      const highWater = await history.latestSeq(matchId);
      if (highWater === null) throw new Error('Match disappeared');
      client.target = Math.max(client.target, highWater);
      while (client.socket.readyState === WebSocket.OPEN) {
        if (client.cursor >= client.target) {
          // There is no await between checking the target and switching to live.
          client.replaying = false;
          if (client.acknowledgeReplay) {
            const ready = JSON.stringify({ type: 'ready', matchId, seq: client.cursor });
            send(client, ready, Buffer.byteLength(ready));
          }
          return;
        }
        const balls = await history.ballBatch(matchId, client.cursor, client.target, batchSize);
        if (client.socket.readyState !== WebSocket.OPEN) return;
        if (balls.length === 0) throw new Error('Missing committed replay');
        for (const ball of balls) {
          if (ball.seq !== client.cursor + 1) throw new Error('Non-contiguous replay');
          const payload = JSON.stringify(ball);
          if (!send(client, payload, Buffer.byteLength(payload), ball.seq)) return;
        }
      }
    } catch {
      client.socket.close(1011, 'Replay unavailable');
    }
  }

  function fanOut(feed: MatchFeed, ball: BallEvent, committedAt?: number) {
    const payload = JSON.stringify(committedAt === undefined ? ball : {
      ...ball, deliveryTiming: { clockId: serverClockId, committedAt, publishedAt: clockTime() },
    });
    const bytes = Buffer.byteLength(payload);
    for (const client of feed.clients) {
      if (ball.seq <= client.cursor || client.socket.readyState !== WebSocket.OPEN) continue;
      client.target = Math.max(client.target, ball.seq);
      if (client.replaying) continue;
      if (ball.seq === client.cursor + 1) {
        send(client, payload, bytes, ball.seq);
      } else {
        client.replaying = true;
        void replay(ball.matchId, client);
      }
    }
    feed.dispatched = ball.seq;
  }

  async function dispatch(matchId: string, feed: MatchFeed) {
    feed.dispatching = true;
    try {
      while (feed.target > feed.dispatched && feed.clients.size > 0 && !closing) {
        if (feed.newest?.seq === feed.dispatched + 1) {
          fanOut(feed, feed.newest, feed.newestCommittedAt);
          continue;
        }
        const through = feed.newest && feed.newest.seq > feed.dispatched ? feed.newest.seq - 1 : feed.target;
        const balls = await history.ballBatch(matchId, feed.dispatched, through, batchSize);
        if (closing || feed.clients.size === 0) return;
        if (balls.length === 0) throw new Error('Missing committed delivery');
        for (const ball of balls) {
          if (ball.seq !== feed.dispatched + 1) throw new Error('Non-contiguous publication');
          if (feed.newest?.seq === ball.seq) fanOut(feed, feed.newest, feed.newestCommittedAt);
          else fanOut(feed, ball);
        }
      }
    } catch {
      for (const client of feed.clients) client.socket.close(1011, 'Live delivery unavailable');
    } finally {
      feed.dispatching = false;
    }
  }

  function publish(ball: BallEvent, committedAt?: number) {
    const feed = feeds.get(ball.matchId);
    if (closing || !feed || ball.seq <= feed.dispatched || ball.seq <= (feed.newest?.seq ?? 0)) return;
    feed.newest = ball;
    feed.newestCommittedAt = committedAt;
    feed.target = Math.max(feed.target, ball.seq);
    if (!feed.dispatching) void dispatch(ball.matchId, feed);
  }

  function sendNonBallEvent(feed: MatchFeed, event: PredictionEvent | ChatEvent | MatchAiEvent) {
    const payload = JSON.stringify(event);
    const bytes = Buffer.byteLength(payload);
    for (const client of feed.clients) send(client, payload, bytes);
  }

  async function publishLeaderboard(matchId: string, feed: MatchFeed) {
    if (!readLeaderboard) return;
    try {
      while (feed.leaderboardDirty && !closing && feed.clients.size > 0) {
        feed.leaderboardDirty = false;
        const snapshot = await readLeaderboard(matchId);
        if (closing || feed.clients.size === 0) return;
        if (snapshot.asOfBallSeq > (feed.leaderboardSeq ?? -1)) {
          feed.leaderboardSeq = snapshot.asOfBallSeq;
          sendNonBallEvent(feed, { type: 'leaderboard', ...snapshot });
        }
      }
    } catch {
      console.error('Unable to publish leaderboard update');
    } finally {
      feed.readingLeaderboard = false;
    }
  }

  function publishPredictions(matchId: string, updates: { window?: PredictionWindow; leaderboardChanged: boolean }) {
    const feed = feeds.get(matchId);
    if (closing || !feed) return;
    if (updates.window) {
      const window = updates.window;
      setImmediate(() => {
        if (closing || window.asOfBallSeq <= (feed.windowSeq ?? -1)) return;
        feed.windowSeq = window.asOfBallSeq;
        sendNonBallEvent(feed, { type: 'prediction-window', ...window });
      });
    }
    if (updates.leaderboardChanged && readLeaderboard) {
      feed.leaderboardDirty = true;
      if (!feed.readingLeaderboard) {
        feed.readingLeaderboard = true;
        setImmediate(() => { void publishLeaderboard(matchId, feed); });
      }
    }
  }

  async function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const target = request.url ?? '';
    if (target.split('?', 1)[0] !== '/ws') return reject(socket, 404);
    if (closing) return reject(socket, 503);
    const params = parseSubscription(target);
    if (!params) return reject(socket, 400);
    const { matchId, since, acknowledgeReplay } = params;
    upgrading.add(socket);
    try {
      const latest = await history.latestSeq(matchId);
      if (socket.destroyed || closing) return;
      if (latest === null) return reject(socket, 404);
      if (since > latest) return reject(socket, 409);
      wss.handleUpgrade(request, socket, head, ws => {
        let feed = feeds.get(matchId);
        if (!feed) {
          feed = { clients: new Set(), dispatched: latest, target: latest, dispatching: false };
          feeds.set(matchId, feed);
        }
        const client: Subscription = { socket: ws, cursor: since, target: since, replaying: true, alive: true, acknowledgeReplay };
        const clients = feed.clients;
        clients.add(client);
        ws.on('pong', () => { client.alive = true; });
        ws.on('message', () => { ws.close(1008, 'Read-only connection'); });
        ws.on('error', () => { ws.terminate(); });
        ws.once('close', () => {
          clients.delete(client);
          if (clients.size === 0) feeds.delete(matchId);
        });
        void replay(matchId, client);
      });
    } catch {
      if (!socket.destroyed) reject(socket, 503);
    } finally {
      upgrading.delete(socket);
    }
  }

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const onError = () => socket.destroy();
    socket.once('error', onError);
    socket.once('close', () => socket.off('error', onError));
    void upgrade(request, socket, head);
  };
  server.on('upgrade', onUpgrade);

  const heartbeat = setInterval(() => {
    for (const { clients } of feeds.values()) {
      for (const client of clients) {
        if (!client.alive) {
          client.socket.terminate();
        } else if (client.socket.readyState === WebSocket.OPEN) {
          client.alive = false;
          client.socket.ping(undefined, undefined, error => {
            if (error) client.socket.terminate();
          });
        }
      }
    }
  }, heartbeatMs);
  heartbeat.unref();

  let shutdown: Promise<void> | undefined;
  let lastRefresh = -Infinity;
  function refreshClients() {
    if (closing || performance.now() - lastRefresh < 1000) return;
    lastRefresh = performance.now();
    // Existing browser reconnect reloads durable chat, AI and prediction snapshots.
    for (const ws of wss.clients) ws.close(1012, 'Realtime transport recovered');
  }
  return {
    publish,
    publishPredictions,
    async reconcile(degraded: boolean) {
      for (const [matchId, feed] of feeds) {
        const latest = await history.latestSeq(matchId);
        if (closing || feeds.get(matchId) !== feed || latest === null) continue;
        if (latest <= feed.target) {
          feed.observedGap = undefined;
          continue;
        }
        // Give an in-flight Redis notification one polling interval to arrive.
        // While Redis is down, catch up immediately on the next poll.
        if (degraded || (feed.observedGap !== undefined && feed.observedGap > feed.target)) {
          feed.target = latest;
          if (!feed.dispatching) await dispatch(matchId, feed);
          if (!degraded) refreshClients();
        }
        feed.observedGap = latest;
      }
    },
    refreshClients,
    publishChat(event: ChatEvent) {
      const feed = feeds.get(event.matchId);
      if (!closing && feed) sendNonBallEvent(feed, event);
    },
    publishAi(event: MatchAiEvent) {
      const feed = feeds.get(event.matchId);
      if (!closing && feed) sendNonBallEvent(feed, event);
    },
    get connectionCount() {
      return wss.clients.size;
    },
    close() {
      if (shutdown) return shutdown;
      closing = true;
      clearInterval(heartbeat);
      for (const socket of upgrading) socket.destroy();
      for (const ws of wss.clients) ws.close(1001, 'Server shutting down');
      const deadline = setTimeout(() => {
        for (const ws of wss.clients) ws.terminate();
      }, 1000);
      deadline.unref();
      shutdown = new Promise<void>(resolve => {
        wss.close(() => {
          clearTimeout(deadline);
          server.off('upgrade', onUpgrade);
          resolve();
        });
      });
      return shutdown;
    },
  };
}
