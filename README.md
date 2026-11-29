# Telegram G2 — MEGALAB OMEGA

A glanceable, user-controlled Telegram bot inbox for **Even G2** smart glasses built with the **Even Hub SDK**.

Designed around *"Design for a Glance"*: short monochrome display layout (`576x288`), single-gesture quick replies (`OK` / `Thanks`), durable local inbox state, strict duplicate-send protection, and an authenticated HTTPS backend proxy that keeps all upstream secrets off the glasses.

> **Telegram scope:** This app receives and replies to messages delivered to a dedicated Telegram bot (`@BotFather`) under Telegram Bot API rules. It does **not** mirror a user's personal Telegram account inbox or unrelated private chats.

---

## Architecture

```text
Telegram Bot API <---> Authenticated Node.js HTTPS Proxy (server.cjs / Render)
                                     ^
                                     | Bearer BACKEND_ACCESS_TOKEN + strict CORS
                                     v
                     Even Hub WebView / Even G2 App
                      (TypeScript + Vite + SDK 0.0.14)
```

- **`src/main.ts`** — Even Hub SDK bridge (`CreateStartUpPageContainer`, `RebuildPageContainer` HMR recovery, `textContainerUpgrade`, `shutDownPageContainer`), session-only connection form with immediate poll trigger and live sync status, plus a browser-only mock fallback for local dev.
- **`src/evenhubEvents.ts`** — Normalizes Even Hub `sysEvent` and `textEvent` touch inputs, handling protobuf zero-value omission for `CLICK_EVENT = 0` and prioritizing explicit double-click, long-press, and scroll gestures.
- **`src/App.ts`** — State machine (`menu` → `reading` → `replying` → `result`), queue position indicator `(i/N)`, quick replies (`Scroll Up` → `OK`, `Scroll Down` → `Thanks`), voice dictation hook (optional Groq STT), duplicate-send guard across both custom and quick replies, and actionable recovery hints on `failed` / `unknown` delivery states.
- **`src/telegramClient.ts` & `src/backend.ts`** — Authenticated proxy transport distinguishing pre-flight local config errors (`BackendConfigurationError` → retryable `failed`) from uncertain transport/timeout/`5xx` outcomes (`unknown` — never auto-resent).
- **`src/telegramInbox.ts`** — Durable local queue, Telegram update `offset`, and persisted reply state (`heads-up.telegram.state.v1`). Persists before advancing offset; never stores credentials.
- **`server.cjs`** — Zero-dependency Node.js HTTPS/HTTP proxy requiring `BACKEND_ACCESS_TOKEN` (timing-safe comparison) and explicit `ALLOWED_ORIGINS` CORS enforcement.
- **`scripts/preflight.cjs`** — Automatic pre-startup diagnostic verifying Node.js, `.env` mandatory variables, token separation (never printing secrets), local dependencies, ports `3000`/`5173`/`9898`, `/api/health`, Telegram `getMe`, and webhook absence (`getWebhookInfo`, never calling `getUpdates`).

---

## Requirements

- **Node.js 22+** and `npm`
- A dedicated Telegram bot token from `@BotFather` (with no active webhook so `getUpdates` works)
- `BACKEND_ACCESS_TOKEN` (random secret, minimum 16 chars; recommended 32+ random bytes, **distinct** from `TELEGRAM_BOT_TOKEN`)
- `GROQ_API_KEY` *(optional — only needed for voice transcription; reading and `OK`/`Thanks` quick replies work without Groq)*

---

## Quick Start (Local + Even Hub Simulator)

1. Install pinned dependencies:
   ```bash
   npm ci
   ```
2. Configure environment locally (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
   Fill in `BACKEND_ACCESS_TOKEN` and `TELEGRAM_BOT_TOKEN` (`GROQ_API_KEY` optional).
3. Run the automatic preflight check:
   ```bash
   npm run preflight
   ```
4. Start the local authenticated backend proxy (runs preflight automatically):
   ```bash
   npm run backend
   ```
5. Launch Vite + official Even Hub Simulator:
   - On Windows: double-click `SIMULAR_G2_WINDOWS.cmd` (runs preflight, checks port `5173`, verifies `Telegram G2` HTML, and opens `evenhub-simulator` with `--automation-port 9898`).
   - Or manually: `npm run dev -- --host 127.0.0.1 --strictPort` and `npm run sim`.
6. In the simulator web panel, enter the backend URL (`http://127.0.0.1:3000` locally, or your deployed HTTPS Render URL) and your private `BACKEND_ACCESS_TOKEN` (ephemeral in memory; never enter the Telegram bot token). Click **Conectar**.
7. Send a message to your bot in Telegram and use the G2 touchpad controls:
   - **Click**: open pending messages / mark read / retry a `failed` reply
   - **Scroll Up**: send quick reply `OK`
   - **Scroll Down**: send quick reply `Thanks`
   - **Long Press**: open reply mode (or exit from menu)
   - **Double Click**: dismiss draft / return to reading (including clearing `Delivery unknown - not resent`)

---

## Tests, Build & `.ehpk` Packaging

```bash
npm test         # 66 automated unit & integration tests
npm run build    # TypeScript check + Vite production bundle
```

To build a production HTTPS `.ehpk` (SDK `0.0.14`):
```powershell
COMPILAR_G2_WINDOWS.cmd
```
Or:
```bash
VITE_BACKEND_URL=https://your-backend.onrender.com npm run build
npx --no-install evenhub pack app.json dist --sdk-ver 0.0.14 -o telegram-g2.ehpk
```

See also [`EJECUCION_COMPETICION.md`](EJECUCION_COMPETICION.md) for the concise Spanish execution guide.

---

## Verification Status (29 Nov 2026)

| Check | Status | Notes |
|---|---|---|
| Automated test suite (`npm test`) | **PASS (66/66)** | Covers backend auth/CORS, inbox durability, duplicate-send protection, EventHub input normalization, pre-flight error classification, launcher contract, manifest, and preflight script |
| TypeScript + Vite production build | **PASS** | Compiled cleanly with `VITE_BACKEND_URL=https://telegram-g2-backend.onrender.com` |
| Official `.ehpk` pack (SDK `0.0.14`) | **PASS** | Valid `EHPK` header (`49,617` bytes), zero secrets; see [`BUILD_RECEIPT_G2_29NOV2026.txt`](BUILD_RECEIPT_G2_29NOV2026.txt) |
| Deployed Render HTTPS backend | **PASS** | Verified `/api/health` (`200`), strict CORS (`200` allowed origins / `403` unknown), auth (`401` without token / `200` authenticated `getUpdates` / `400` payload validation on `sendMessage`) |
| Real bidirectional flow in **Even Hub Simulator** | **PASS** | Real Telegram messages received on Glasses Display (`@MegalabHeadsUpG2Bot`), `OK` quick reply delivered to real Telegram (`200 OK` in `880 ms`), queue advanced, pre-auth failure verified retryable instead of locking in `unknown` |
| Physical Even G2 hardware | **Not tested** | Validated on the official desktop Even Hub Simulator; no physical glasses available during build week |

---

## Pre-existing Components & Build-Week Provenance (Before Nov 23 Disclosure)

See [`BUILD_WEEK_PROVENANCE.md`](BUILD_WEEK_PROVENANCE.md). The following third-party components and APIs existed **before November 23, 2026** and are standard external dependencies (not claimed as original hackathon work): `@evenrealities/even_hub_sdk`, `@evenrealities/evenhub-cli`, `@evenrealities/evenhub-simulator`, Node.js, TypeScript, Vite, Telegram Bot API, optional Groq Whisper API, and Render HTTPS hosting. All Telegram G2 application source, proxy, persistence, input normalization, preflight tooling, and tests were authored and refined during the **November 23–29, 2026** build week.

## Security

- Credentials (`TELEGRAM_BOT_TOKEN`, `GROQ_API_KEY`) live exclusively on the backend server.
- Frontend access uses a separate ephemeral `BACKEND_ACCESS_TOKEN` entered at runtime; never persisted to disk or bundled into `.ehpk`.
- Uncertain delivery outcomes (`unknown`) never auto-resend.
- Strict CORS origin allowlist (never `*` in production).

## License

MIT — see [`LICENSE`](LICENSE).
