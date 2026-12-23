# Install and use Krikbuzz offline

Open the match centre online and let it connect once. Select **Install Krikbuzz** in the footer if your browser offers a prompt. In Chromium-based browsers you can also use the browser’s install menu. On iPhone and iPad, open the Share menu in Safari and choose **Add to Home Screen**. The available options depend on the browser and operating system. The site also works in a normal tab. [Browser installation support](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)

## What is available offline

After the shell has downloaded, reopen or reload the match centre to view the last saved score, overs, innings, sequence, up to 60 recent deliveries, and the last available scorecard with batting and bowling statistics. The match centre labels saved data and shows its last successful update time. A browser that has never downloaded the shell needs an online visit first. When the shell exists and there is no saved match, it shows an empty-state message.

The browser stores one validated, versioned public match snapshot, capped at 160,000 characters. The service worker precaches the production HTML, CSS, JavaScript, manifest and icons. It ignores API responses, WebSockets, writes, and requests with authorization headers. The snapshot contains only public cricket fields. Passwords, tokens, user data, chat, predictions and Ask responses stay out of offline storage. Clearing this site's storage removes its saved snapshot and shell.

Scores stay visible while the browser or backend is unavailable. Sign-in requires access to the server. Predictions, chat and Ask submissions require a live match connection. The app queues no submissions. When the connection returns, the existing WebSocket asks for ordered deliveries after its saved sequence. It displays **Live** once the server acknowledges the replay. Then it refreshes prediction windows, standings and other live views. The scorecard refreshes during active play and after reconnect.

## Deployment and updates

The production Vite build hashes the shell and generates the worker's cache name. Express serves the worker and manifest with revalidation and continues to serve hashed assets with immutable caching. The worker requires HTTPS or localhost. A new version installs into a separate cache and waits for existing app tabs and windows to close. The footer shows an update notice when a version is waiting. Closing all Krikbuzz tabs and app windows activates the new version and cleans up the previous cache. No database migration or new hosting service is needed. [Service worker lifecycle](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Tutorials/CycleTracker/Service_workers)

## Reproduce offline verification

Build the application with `npm run build`. Point `PRODUCTION_SMOKE_DATABASE_URL` at a fresh, migrated local PostgreSQL database and run `npm run test:production`. The compiled smoke uses Chromium, an isolated match, and the existing AI fixture. It disables browser networking, reloads and verifies the saved score and sequence, advances through a cycle while offline, and tests service worker update and cache cleanup. Set `PLAYWRIGHT_EXECUTABLE_PATH` for an installed Chromium-compatible browser and `PWA_SCREENSHOTS_DIR` to capture the install affordance, mobile offline view and desktop recovery.

[Install affordance](screenshots/pwa/install-affordance.png) · [Mobile offline reload](screenshots/pwa/offline-mobile.png) · [Desktop after reconnect](screenshots/pwa/recovered-desktop.png)

The last scorecard may lag the ball feed, especially during an over. Its own delivery label shows how current it is. Browsers may evict saved data, and offline reload is available only after shell installation succeeds. Browsers without a native install prompt can still use their supported manual installation flow.
