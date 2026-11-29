# DoraHacks submission text — Telegram G2

**Project:** Telegram G2 — a glanceable, user-controlled Telegram Bot inbox for Even G2  
**Track:** Messaging & News

## Short description

Telegram G2 brings text messages delivered to a dedicated Telegram bot onto the Even G2 display. Users can glance at the sender and message, navigate the inbox with touch input, and send a preset or composed reply through an explicit user gesture. An HTTPS backend proxies the Telegram Bot API; the client persists its inbox and reply state locally and does not automatically resend a message when delivery is uncertain. The project does not mirror a user's personal Telegram inbox or all private conversations. Optional speech transcription uses Groq only when configured and verified.

## What it does / user value

The app is designed for short, glanceable messaging: see a message from the dedicated bot, choose a response, and act without taking out the phone. The current code includes preset `OK` / `Thanks` replies and a custom reply flow. The quick-reply gesture sends its preset immediately; the custom reply flow displays the draft before the send gesture.

## Technical summary

Even Hub SDK WebView app (TypeScript/Vite) → authenticated HTTPS Node.js backend → Telegram Bot API. Message update offsets and pending reply state are stored locally. Backend credentials remain server-side. The client receives a separate backend access token at runtime.

## Evidence and limitations — do not overstate

- Backend Telegram Bot API authentication, receive, test send and update acknowledgement were recorded as PASS on 27 November 2026.
- The current source package has 51 functional tests passing in the coordination environment. The additional manifest test was not run there because the SDK dependency could not be installed in that environment; run `npm ci` and `npm test` on the submission machine.
- The complete live Telegram → Even Hub Simulator UI → user gesture → Telegram reply flow is **not yet evidenced in this package**.
- Authentic demo video, public repository publication and official DoraHacks submission receipt remain pending until the owner completes them.
- The optional `.ehpk` is not included in this source archive.

## Safety / privacy

The app only receives messages delivered to its dedicated bot under Telegram's bot rules. It does not access a user's general private Telegram conversations. Custom replies require a user send gesture; preset quick replies are sent on their explicitly labelled touch gesture. If Telegram's send outcome is uncertain, the app must not automatically resend or claim delivery. Secrets must never be placed in the public repository or the video.

## Five API feature requests (proposed)

See [`API_FEATURE_REQUESTS.md`](API_FEATURE_REQUESTS.md). These are proposals, not implemented features; keep only those accepted by the official submission form.

## Demo

See [`DEMO_SCRIPT.md`](DEMO_SCRIPT.md). Record a continuous, authentic run only after the complete flow works in the simulator. If a leg fails, do not replace it with a mock or present separate runs as one continuous success.
