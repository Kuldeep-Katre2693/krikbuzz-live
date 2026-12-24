import { createECDH, ECDH } from 'node:crypto';
import { generateRequestDetails } from 'web-push';
import { z } from 'zod';

export const wicketAlertTtlMs = 120_000;

function keyBytes(input: string, size: number) {
  const bytes = Buffer.from(input, 'base64url');
  return bytes.length === size && bytes.toString('base64url') === input ? bytes : undefined;
}

function publicKey(input: string) {
  const bytes = keyBytes(input, 65);
  if (!bytes || bytes[0] !== 4) return false;
  try { ECDH.convertKey(bytes, 'prime256v1'); return true; } catch { return false; }
}

export function trustedPushEndpoint(input: string) {
  if (input.length > 2048 || !/^[\x21-\x7e]+$/.test(input)) return false;
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.href !== input) return false;
    const token = /^[\w:-]{16,}$/;
    const { hostname, pathname, search } = url;
    if (hostname === 'fcm.googleapis.com') return !search && /^\/(?:fcm\/send|wp)\/[\w:-]{16,}$/.test(pathname);
    if (hostname === 'updates.push.services.mozilla.com') return !search && /^\/(?:wpush\/v[12]|push\/v1)\/[\w:-]{16,}$/.test(pathname);
    if (hostname === 'web.push.apple.com') return !search && token.test(pathname.slice(1));
    return /^[a-z0-9-]+\.notify\.windows\.com$/.test(hostname) && pathname === '/w/' && Boolean(url.searchParams.get('token'));
  } catch {
    return false;
  }
}

export const pushEndpoint = z.string().max(2048).refine(trustedPushEndpoint);
export const browserSubscription = z.strictObject({
  endpoint: pushEndpoint,
  expirationTime: z.int().positive().max(8_640_000_000_000_000).nullable().optional(),
  keys: z.strictObject({
    p256dh: z.string().length(87).refine(publicKey),
    auth: z.string().length(22).refine(value => Boolean(keyBytes(value, 16))),
  }),
});

export function readVapid(env: NodeJS.ProcessEnv) {
  const publicKeyValue = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  if (!publicKeyValue && !privateKey && !subject) return;
  try {
    const privateBytes = privateKey && keyBytes(privateKey, 32);
    if (privateBytes && privateKey && publicKeyValue && publicKey(publicKeyValue) && subject && subject.length <= 254) {
      const contact = new URL(subject);
      const validSubject = contact.protocol === 'mailto:' ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.pathname)
        : contact.protocol === 'https:' && contact.hostname !== 'localhost' && !contact.username && !contact.password;
      const key = createECDH('prime256v1');
      key.setPrivateKey(privateBytes);
      if (validSubject && !contact.search && !contact.hash && key.getPublicKey().toString('base64url') === publicKeyValue) {
        return { publicKey: publicKeyValue, privateKey, subject };
      }
    }
  } catch { /* Never log configuration values. */ }
  console.warn('Wicket push disabled due to incomplete or invalid VAPID configuration.');
}

export type PushTransport = (
  subscription: { endpoint: string; p256dh: string; auth: string }, payload: string, ttl: number,
) => Promise<number>;

export function createWebPushTransport(vapid: NonNullable<ReturnType<typeof readVapid>>, fetchImpl = fetch): PushTransport {
  return async ({ endpoint, p256dh, auth }, payload, ttl) => {
    if (!trustedPushEndpoint(endpoint)) return 400;
    const request = generateRequestDetails({ endpoint, keys: { p256dh, auth } }, payload,
      { vapidDetails: vapid, TTL: ttl, urgency: 'normal' });
    const response = await fetchImpl(endpoint, {
      method: 'POST', headers: request.headers as Record<string, string>, body: Uint8Array.from(request.body!),
      redirect: 'manual', signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel().catch(() => {});
    return response.status;
  };
}
