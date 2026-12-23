import { useEffect, useState } from 'react';

interface InstallPrompt extends Event {
  prompt(): Promise<unknown>;
}

export function InstallApp() {
  const [prompt, setPrompt] = useState<InstallPrompt>();
  const [installed, setInstalled] = useState(() => matchMedia('(display-mode: standalone)').matches
    || Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
  const [update, setUpdate] = useState(false);

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    let mounted = true;
    const watched = new AbortController();
    const options = { signal: watched.signal };
    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      setPrompt(event as InstallPrompt);
    }, options);
    window.addEventListener('appinstalled', () => { setInstalled(true); setPrompt(undefined); }, options);
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(registration => {
      if (!mounted) return;
      function watch() {
        const worker = registration.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) setUpdate(true);
        }, options);
      }
      if (registration.waiting) setUpdate(true);
      registration.addEventListener('updatefound', watch, options);
      watch();
    }).catch(() => { /* The online application works without an installed worker. */ });
    return () => { mounted = false; watched.abort(); };
  }, []);

  if (!import.meta.env.PROD) return null;
  return <div className="pwa-controls">
    {update && <p role="status">An update is ready. When you’re finished, close all Krikbuzz tabs and app windows, then reopen.</p>}
    {!installed && (prompt ? <button className="button button-secondary" onClick={() => {
      setPrompt(undefined);
      void prompt.prompt().catch(() => {});
    }}>Install Krikbuzz</button> : <details>
      <summary>Install Krikbuzz</summary>
      <p>Open the browser menu and choose Install or Add to Home Screen if available. In Safari on iPhone or iPad, use Share → Add to Home Screen.</p>
    </details>)}
  </div>;
}
