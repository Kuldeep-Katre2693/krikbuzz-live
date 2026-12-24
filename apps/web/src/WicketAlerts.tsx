import { Bell } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError, authorization, matchPath } from './api';

function applicationKey(key: string) {
  return Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
}

export function WicketAlerts({ matchId, token, online }: { matchId: string; token: string; online: boolean }) {
  const supported = import.meta.env.PROD && 'serviceWorker' in navigator && 'Notification' in window && 'PushManager' in window;
  const [opened, setOpened] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [browserSubscribed, setBrowserSubscribed] = useState(false);
  const [config, setConfig] = useState<{ available: boolean; publicKey?: string }>();
  const [permission, setPermission] = useState<NotificationPermission>(() => supported ? Notification.permission : 'default');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const path = `${matchPath(matchId)}/notifications`;

  useEffect(() => {
    if (!supported || !online || !opened) return;
    const controller = new AbortController();
    setPermission(Notification.permission);
    setConfig(undefined);
    setMessage('');
    void (async () => {
      const options = { headers: authorization(token), signal: controller.signal };
      const [data, registration] = await Promise.all([api(path, options), navigator.serviceWorker.getRegistration()]);
      const settings = data as { available: boolean; publicKey?: string };
      const subscription = await registration?.pushManager.getSubscription();
      const status = subscription && settings.available
        ? await api(path + '/status', { ...options, method: 'POST',
          headers: { ...options.headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: subscription.endpoint }) }) as { enabled: boolean }
        : undefined;
      if (!controller.signal.aborted) {
        setConfig(settings);
        setBrowserSubscribed(Boolean(subscription));
        setEnabled(Boolean(status?.enabled));
      }
    })().catch(() => { if (!controller.signal.aborted) setMessage('Could not check wicket alerts. Close and reopen this panel to retry.'); });
    return () => controller.abort();
  }, [supported, online, opened, path, token]);

  async function change(wantAlerts: boolean) {
    if (!supported || !online || !navigator.onLine || busy || (wantAlerts && !config?.publicKey)) return;
    setBusy(true);
    setMessage('');
    try {
      if (wantAlerts) {
        const choice = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
        setPermission(choice);
        if (choice !== 'granted') { setMessage('Notifications were not allowed.'); return; }
      }
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration?.active) { setMessage('The app is still setting up. Reload and try again.'); return; }
      let subscription = await registration.pushManager.getSubscription();
      if (wantAlerts) subscription ??= await registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: applicationKey(config!.publicKey!),
      });
      if (subscription) {
        const data = wantAlerts ? subscription.toJSON() : { endpoint: subscription.endpoint };
        const response = await fetch(path, {
          method: wantAlerts ? 'PUT' : 'DELETE', cache: 'no-store',
          headers: { ...authorization(token), 'Content-Type': 'application/json' }, body: JSON.stringify(data),
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new ApiError(response.status, 'Could not change wicket alerts');
        if (!wantAlerts) await subscription.unsubscribe().catch(() => false);
      }
      setEnabled(wantAlerts);
      setBrowserSubscribed(wantAlerts);
      setMessage(wantAlerts ? 'Wicket alerts enabled for this browser.' : 'Wicket alerts disabled for this browser.');
    } catch (error) {
      setMessage(error instanceof ApiError && error.status === 409
        ? 'This subscription may belong to another account, or the subscription limit was reached.'
        : 'Could not change wicket alerts. Check your browser and connection, then try again.');
    } finally { setBusy(false); }
  }

  return <details className="wicket-alerts" onToggle={event => setOpened(event.currentTarget.open)}>
    <summary><Bell size={16} aria-hidden="true" /> Wicket alerts</summary>
    {!supported ? <p>This browser cannot subscribe to wicket alerts.</p> : <>
      <p>Delivery depends on browser support, device permissions and server availability. Alerts stay enabled after signing out.</p>
      <p>Browser permission {permission === 'default' ? 'has not been requested' : `is ${permission}`}.</p>
      {!online ? <p>Connect to manage wicket alerts.</p>
        : config && !config.available ? <p>Wicket alerts are unavailable on this server.</p> : null}
      {online && config?.available && permission === 'denied' && <p>Allow notifications in your browser settings to enable alerts.</p>}
      {(enabled || browserSubscribed) && <button type="button" className="button button-secondary" disabled={!online || busy}
        onClick={() => void change(false)}>Disable wicket alerts</button>}
      {!enabled && online && config?.available && permission !== 'denied' && <button type="button" className="button button-secondary"
        disabled={busy} onClick={() => void change(true)}>Enable wicket alerts</button>}
      {message && <p role="status">{message}</p>}
    </>}
  </details>;
}
