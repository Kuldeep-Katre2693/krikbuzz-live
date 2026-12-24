# Wicket alerts

Sign in as a fan, open **Wicket alerts** below the scoreboard, then choose **Enable wicket alerts**. The browser asks for permission only after that action. Use **Disable wicket alerts** from the same browser and account to remove the subscription. An enabled browser keeps receiving permitted alerts after sign-out. Disable alerts before signing out on a shared device. A subscription belongs to its original account and match. Clearing site data can remove the browser subscription, and the server drops subscriptions when providers report that they are gone.

Web Push needs a secure origin, a working PWA service worker, browser support and permission from the device. Localhost is suitable for development. On iOS and iPadOS, use a compatible Home Screen installation. Browser and OS policies can limit background delivery, especially when the browser itself is fully closed. Unavailable permissions, server configuration, or connectivity are shown in the controls. [Push API background behavior](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Offline_and_background_operation)

## VAPID and Render

Install the committed dependencies. From the repo root, use a private local shell to generate a fresh key pair without printing it. Check that Git ignores the file before generating keys:

```powershell
git check-ignore .env.push.local
@'
import { writeFileSync } from 'node:fs';
import { generateVAPIDKeys } from 'web-push';
const { publicKey, privateKey } = generateVAPIDKeys();
writeFileSync('.env.push.local', [
  `VAPID_PUBLIC_KEY=${publicKey}`,
  `VAPID_PRIVATE_KEY=${privateKey}`,
  'VAPID_SUBJECT=mailto:operator@example.com',
  '',
].join('\n'), { flag: 'wx', mode: 0o600 });
'@ | node --input-type=module -
```

Replace the example email with a real operator contact. On Windows, keep the file under your account's private filesystem permissions. The three values are `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`. Configure all three in Render's Environment settings to enable alerts. An absent or invalid set disables them. Use stable keys. If the keys rotate, disable and re-enable each affected browser subscription. The private key stays on the server. The authenticated configuration endpoint returns only the public key and availability. [Web Push library and VAPID](https://github.com/web-push-libs/web-push)

Apply migration `20261224160000_wicket_web_push` through the documented production migration procedure before deploying the revision with alerts enabled. Keep Render auto-deploy off. The worker requires no notification subscription service, payment details or plan change. Render Free sleeping and provider or OS throttling can delay or prevent alerts. [Deployment guide](DEPLOYMENT.md)

## Delivery and privacy

The simulator writes a wicket outbox row in the same transaction as the ball. A rollback removes both. A worker uses PostgreSQL row locks to claim outbox rows and atomically create per-recipient jobs for subscriptions that existed when the wicket was recorded. Workers lease delivery jobs using `FOR UPDATE SKIP LOCKED`. Push requests run outside the match transaction and WebSocket path, with up to four requests in flight per process and a five-second timeout. Network errors, HTTP 429 and HTTP 5xx responses can retry up to three total attempts. Jobs and browser messages expire after two minutes. HTTP 404 and 410 remove the dead subscription. A process restart can recover an expired lease. Provider acceptance near a worker failure can still lead to a second send. A stable notification tag based on the match and delivery sequence lets the browser replace duplicate displays.

Registration validates encryption-key encodings and accepts only HTTPS endpoints on the approved FCM, Mozilla Autopush, Apple Web Push and Windows Push Notification Services hosts and paths. The sender validates the endpoint again and never follows redirects. The backend limits a fan to five subscriptions, the demo to 250 subscriptions, and writes to 12 per account per minute. Subscription endpoints and encryption material are excluded from public responses, the PWA cache and notification content. The encrypted payload carries public cricket facts, an expiration timestamp and the delivery sequence. The worker opens or focuses the same-origin demo match on click.

## Verification

Run `npm run test` with the usual isolated PostgreSQL test environment. The suite tests the authenticated routes and worker with a controlled push transport. Run `npm run build`, then `npm run test:production` against a fresh, migrated local database. This exercises the compiled preferences with controlled permission and subscription behavior, delivers a simulated Chromium push to the real service worker, and exercises its notification click handler. Chromium injection bypasses the external push service.

Set `TRY_REAL_WEB_PUSH=1` to attempt a real browser subscription and delivery to that isolated browser. For a manual closed-page check, open the configured app online, enable alerts, close the app tab or installed app window while keeping the browser running, and wait for a live wicket. Click the notification and verify the score and match. Reopen the settings and disable alerts when finished.

The local compiled Edge/Chromium smoke passed the controlled permission flow and browser-injected service worker events, including a simulated delivery with the match page closed. The click test exercised focus and same-origin opening with controlled platform calls. The separate native `PushManager.subscribe()` attempt returned `AbortError` before the browser enrolled. Genuine provider delivery remains unverified, including provider delivery with the page closed.
