# Telegram G2 — MEGALAB OMEGA

A glanceable, user-controlled Telegram bot inbox prototype for Even G2 smart glasses.

## What it does

- Displays text messages delivered to a dedicated Telegram bot (and supported group messages the bot is allowed to receive).
- Shows sender and a short message preview on the G2 monochrome display.
- Uses touch input to navigate the inbox. The displayed `OK` and `Thanks` quick-reply gestures send those preset replies immediately when selected.
- Supports composing a custom reply after a long press; a subsequent click sends the displayed draft. Voice transcription is optional and requires a configured Groq key on the backend.
- Persists the inbox, update offset and reply status locally. If delivery outcome is unknown, the app does not automatically retry or claim success.
- Includes a browser-only mock with typed input for development. That browser fallback is not evidence of typed input working in the Even Hub simulator or on hardware.

**Telegram scope:** this is a Telegram Bot API client for messages delivered to its dedicated bot. It does not mirror a user's personal Telegram inbox, notifications or all private chats. Group visibility follows Telegram bot privacy and membership rules.

## Architecture

```text
Telegram Bot API <-> Node.js backend proxy (HTTPS)
                           ^
                           | authenticated HTTPS
                           v
                 Even Hub WebView / G2 app
                  (TypeScript + Vite + SDK)
```

Telegram and Groq credentials belong only in private backend environment variables. The frontend uses a separate `BACKEND_ACCESS_TOKEN`, entered at runtime; never confuse it with the Telegram bot token.

## Requirements

- Node.js 22+ and npm.
- A Telegram bot created with `@BotFather`.
- A backend server reachable over HTTPS for real Telegram use.
- Backend environment variables:
  - `TELEGRAM_BOT_TOKEN` — required.
  - `BACKEND_ACCESS_TOKEN` — required; use a random value of at least 32 bytes.
  - `GROQ_API_KEY` — optional, only for speech transcription.
  - `ALLOWED_ORIGINS` — exact origins allowed to call the backend; do not use `*` in production.
  - `BACKEND_HOST=0.0.0.0` and platform-provided `PORT` when deployed.

## Local development

1. Clone/download this repository and open its root directory.
2. Run `npm ci`.
3. Copy `.env.example` to `.env` and enter local test credentials. Never commit `.env`.
4. Start the backend: `npm run backend`.
5. Start Vite in another terminal: `npm run dev -- --host 127.0.0.1`.
6. Open `http://127.0.0.1:5173`; enter the backend URL and `BACKEND_ACCESS_TOKEN` in the connection form.
7. Start the dedicated Telegram bot and send it a message from a test account you control.

## Even Hub simulator (Windows helper)

On Windows, double-click `SIMULAR_G2_WINDOWS.cmd`. It reuses installed dependencies or runs `npm ci`, starts Vite and opens the Even Hub simulator with its HTTP automation API on port 9898. Keep both terminal windows open. In the app, enter the HTTPS backend origin and the private `BACKEND_ACCESS_TOKEN` yourself. Never put a secret in the repository, screenshots or video.

The simulator is useful for layout and application-flow testing without glasses. It does not execute a packaged `.ehpk` and is not a hardware test or reviewer-parity test. See the [official Even testing modes](https://hub.evenrealities.com/docs/test).

## Tests and build

```bash
npm test
npm run build
```

The simulator helper and package scripts use the dependency versions pinned in `package-lock.json`.

## Security and limitations

- Backend endpoints require the separate access token. Keep Telegram/Groq credentials server-side.
- Replies require an explicit user gesture. A quick-reply gesture sends its preset text; custom replies are shown as a draft before the send gesture.
- A network timeout or uncertain Telegram response is treated as unknown and is not automatically resent.
- Groq speech-to-text is optional; do not claim voice works unless the backend key and live audio path have been tested.
- The bot only receives messages Telegram delivers to it. It is not a personal-account notification mirror.
- CORS should allow only the actual local/Even Hub origins in use. Never broaden to all origins merely to bypass a connection error.
- Simulator rendering, audio, lifecycle and input can differ from physical G2 hardware.

## Validation status (29 Nov 2026)

- 51 local functional tests passed in the coordination environment.
- One additional manifest test could not run there because the Even Hub SDK dependency was unavailable: package installation timed out due to DNS/network resolution. This is an environment limitation, not a passing test.
- A Windows build receipt dated 27 Nov reports successful dependency install, tests, TypeScript/Vite build and official EvenHub packaging for a 48,784-byte `.ehpk`; its SHA-256 was independently matched to the supplied receipt. That receipt does not prove the current simulator UI flow.
- Backend Telegram Bot API authentication, receive, test reply and acknowledgement were recorded as passing on 27 Nov. Current live backend health and the full app UI-to-Telegram flow have not been independently rechecked in this environment.
- The integrated simulator journey, authentic demo video and official hackathon submission receipt remain unverified here.

Do not describe the app as fully E2E verified until a continuous test demonstrates: real Telegram message → G2 app in simulator → user action → actual Telegram reply → success shown in the app.

## Pre-existing components and hackathon work

The project uses pre-existing public technologies and APIs: Node.js, TypeScript, Vite, Even Hub SDK/CLI/simulator, Telegram Bot API and (optionally) Groq speech-to-text. Their own licences and service terms remain applicable. The project-specific Telegram inbox, backend proxy, G2 interface, persistence and test code are supplied in this repository snapshot. The submission team should confirm the exact source chronology against its local Git/files before submitting; do not claim that third-party libraries or APIs were created during the hackathon.

## License

Original project files are offered under the MIT License in `LICENSE`. Third-party packages, services and APIs are governed by their own terms and licences.
