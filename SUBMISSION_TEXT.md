# DoraHacks Submission Pack — Telegram G2 (MEGALAB OMEGA)

> Ready-to-paste texts for **Heads Up: Even Realities Hackathon** (`https://dorahacks.io/hackathon/even-realities`).  
> Deadline verified on DoraHacks: **2026-11-29 19:59 UTC (16:59 BRT / 23:59 Dubai)**.  
> Status: Prepared for owner review — **NOT yet submitted**.

---

## Project Name
**Telegram G2**

## One-line Tagline
Glanceable, touch-controlled Telegram bot inbox for Even G2 smart glasses with durable local state, duplicate-send protection, and zero-secret client architecture.

## Track
**Messaging & News** *(eligible for Messaging & News and Best Telegram integration)*

---

## Short Description
Telegram G2 brings real messages sent to a dedicated Telegram bot onto the Even G2 monochrome heads-up display (`576×288`). Built around "Design for a Glance", users can read sender and message previews, navigate queued messages with touchpad gestures, and send one-tap preset replies (`OK` / `Thanks`) or optional voice-dictated replies (via Groq Whisper when configured). An authenticated HTTPS Node.js backend proxy keeps Telegram and Groq credentials strictly server-side, while the client persists its inbox, Telegram update offset, and reply state locally—refusing to auto-resend whenever delivery status is uncertain.

---

## Problem & User Value
Checking incoming Telegram messages usually means pulling out a phone, unlocking it, and breaking focus. On Even G2 smart glasses, messaging has to be minimal, reliable, and safe:
- **Glanceable UX:** One message at a time with clear sender, queue position `(1/N)`, and explicit gesture hints (`Scroll up: OK | Scroll down: Thanks`).
- **Real-world reliability:** Persist-before-advance offset management guarantees messages are never silently dropped on restart, and strict state tracking prevents duplicate replies if a network timeout leaves delivery uncertain (`Delivery unknown - not resent | Dbl click: back`).
- **Zero-secret client:** No Telegram bot token or API key is ever bundled into the `.ehpk` package or persisted on the device.

---

## Technical Architecture
`Telegram Bot API ↔ Authenticated HTTPS Node.js Proxy (Render) ↔ Even Hub WebView / Even G2 (TypeScript + Vite + Even Hub SDK 0.0.14)`

- **Even Hub SDK Adapter (`src/main.ts`, `src/evenhubEvents.ts`):** Handles `CreateStartUpPageContainer`, `RebuildPageContainer` recovery, `textContainerUpgrade`, `shutDownPageContainer`, and normalizes both `sysEvent` and `textEvent` including protobuf zero-value omission (`CLICK_EVENT = 0`).
- **Durable Inbox & Single-Flight Poller (`src/telegramInbox.ts`):** Serialized persist-before-apply local state (`heads-up.telegram.state.v1`), duplicate filtering, negative group chat ID support, and non-overlapping polling.
- **Safe Transport (`src/backend.ts`, `src/telegramClient.ts`):** Separates local pre-flight configuration errors (`BackendConfigurationError` → retryable `failed`) from uncertain transport/timeout/`5xx` outcomes (`unknown` → never auto-resent).
- **Authenticated HTTPS Backend (`server.cjs`):** Timing-safe `Bearer` / `X-Access-Token` authentication, strict CORS origin allowlist, body-size caps, and zero external runtime dependencies.
- **Automated Preflight (`scripts/preflight.cjs`):** Checks Node.js, `.env` configuration and token separation, ports `3000/5173/9898`, `/api/health`, Telegram `getMe`, and webhook absence (`getWebhookInfo`) before startup without leaking secrets or triggering `409 Conflict`.

---

## Verification & Honest Scope
- **66/66 automated tests PASS** (`npm test`), covering backend auth/CORS, durable inbox, duplicate-send protection on both custom and quick replies, pre-flight error classification, Even Hub startup geometry, Windows launcher contract, manifest validation, and preflight checks.
- **Production HTTPS build & `.ehpk` PASS:** Built with `VITE_BACKEND_URL=https://telegram-g2-backend.onrender.com` and packed with official EvenHub CLI (`--sdk-ver 0.0.14`), verified `EHPK` magic (`49,617` bytes, SHA-256 `f2edb651b890376d5e3625041f6a8f1608d1309e5701df3cab1e900af0721580`), 0 findings in secret scan.
- **Deployed Render HTTPS backend PASS:** Verified live `200 /api/health`, strict CORS (`200` allowed origins / `403` unknown), `401` unauthenticated rejection, `200` authenticated `getUpdates`, and `400` authenticated payload validation on `sendMessage`.
- **Real bidirectional Telegram ↔ Even Hub Simulator PASS:** Real messages sent to `@MegalabHeadsUpG2Bot` displayed on Glasses Display; `Scroll Up` (`OK`) delivered live to Telegram (`200 OK` in `880 ms`), cleared from queue, vibrated, and advanced to the next real message.
- **Limitations stated transparently:**
  - Validated on the official **Even Hub Simulator** (no physical Even G2 hardware tested).
  - Operates on messages delivered to a dedicated Telegram bot (not a personal-account mirror).
  - Groq voice transcription is optional and only active when `GROQ_API_KEY` is configured on the backend; quick replies (`OK` / `Thanks`) work without Groq.

---

## Proposed API Feature Requests (5 items)
See [`API_FEATURE_REQUESTS.md`](API_FEATURE_REQUESTS.md).

## Links to Fill at Submission Time
- **Hackathon Page:** `https://dorahacks.io/hackathon/even-realities`
- **Public Repository (Required):** `https://github.com/xmjunior/heads-up-g2`
- **Optional `.ehpk` Release Asset:** `https://github.com/xmjunior/heads-up-g2/releases/tag/v1.0.0-competition` (`MEGALAB_HEADS_UP_G2_HTTPS_29NOV2026.ehpk`, SHA-256 `f2edb651b890376d5e3625041f6a8f1608d1309e5701df3cab1e900af0721580`)
- **Demo Video (Required, ≤3 min):** *(paste uploaded video URL after recording the continuous simulator + Render HTTPS run)*
