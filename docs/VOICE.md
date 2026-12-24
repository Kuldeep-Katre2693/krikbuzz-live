# Voice input for Ask the Match

Sign in, open **Match AI**, and select **Start voice input** beside the question box. Wait for **Listening**, then speak one question. Select **Stop listening** to finish. Select **Cancel voice input** to discard recognition in progress. Final recognition adds text to the end of the current draft, up to the existing 300-character limit. Edit the draft and press Enter or select **Ask** when you’re ready. Starting voice input uses no Ask or Groq quota. The usual authentication, rate limits and AI availability apply when you submit.

The app checks for `SpeechRecognition` and `webkitSpeechRecognition`. Availability depends on the browser, operating system, microphone permissions, and browser speech service. Use a secure origin such as HTTPS or localhost. The app requests recognition only after you select the microphone. If permission was denied, the browser's site settings may let you allow it. The text box stays available when the browser lacks recognition or when the microphone or speech service fails. [Browser SpeechRecognition support](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition)

Recognition uses the first English language preference reported by the browser, with `en-IN` as a fallback. The current UI has no language selector. Voice input is available online while the match is live. It stops when the browser goes offline, you leave the Ask panel, or you sign out.

The browser may send microphone audio to its vendor's speech service. Krikbuzz does not receive, record, or store raw audio. Recognized text stays in the current draft and is excluded from the offline snapshot. Submitting sends the question as text to the existing authenticated Ask endpoint. [Browser speech processing](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition)

## Verification

Build with `npm run build`. Set `PRODUCTION_SMOKE_DATABASE_URL` to a fresh local database with the existing migrations applied, then run `npm run test:production`. Set `PLAYWRIGHT_EXECUTABLE_PATH` for an installed Chromium-compatible browser and `VOICE_SCREENSHOTS_DIR` to capture the listening state at mobile and desktop widths.

The compiled browser smoke tests the real UI with a controlled recognition implementation. It checks editing before submission, no automatic submission, keyboard controls, cancellation, offline transitions, failure handling, and the draft limit. Its native capability probe runs without replacing the browser interface. If a capture device is exposed, the smoke attempts recognition through the native browser interface. Completing a real microphone-to-text check requires a supported browser, a microphone and an audible question. For a manual check, speak “What is the score?”, stop listening, confirm the editable transcript, and submit only if desired.

The Chromium smoke passed with controlled recognition. The native Edge probe exposed both constructors and one audio input. The browser reported that it could not capture from a microphone and returned no transcript. The screenshots show the controlled recognition run. [Mobile listening](screenshots/voice/listening-mobile.png) · [Desktop listening](screenshots/voice/listening-desktop.png)
