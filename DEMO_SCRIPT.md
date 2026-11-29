# Authentic Demo Script — Telegram G2 (Max 3:00)

> **Golden rule:** Record one continuous, authentic run on the Even Hub Simulator connected to the deployed Render HTTPS backend (`https://telegram-g2-backend.onrender.com`). Keep `BACKEND_ACCESS_TOKEN` masked (password field) or already entered before starting recording; never expose `.env` or bot tokens on camera.

## Pre-recording setup (off camera — 30 seconds)
1. Arrange two windows side by side on screen:
   - **Left:** Even Hub Simulator (`127.0.0.1:5173`) already connected to `https://telegram-g2-backend.onrender.com` showing `Conectado · ...` (keep token out of clipboard/screen).
   - **Right:** Telegram Desktop / Telegram Web open on the chat with `@MegalabHeadsUpG2Bot`.
2. Start screen recording on Windows: **`Win + Alt + R`** (Xbox Game Bar) or **`Win + Shift + R`** (Snipping Tool).

---

## Continuous Recording Timeline (Target: 2:15 – 2:45)

### 0:00 – 0:20 · Opening & Scope
- Show the Even Hub Simulator (`TELEGRAM G2`) alongside Telegram.
- State clearly: *"Telegram G2 is a glanceable Telegram bot inbox for Even G2 smart glasses. It displays messages delivered to a dedicated bot, lets you read and reply with single touchpad gestures, and keeps all credentials server-side on an authenticated HTTPS proxy."*

### 0:20 – 0:55 · Live Telegram → Render HTTPS → Even G2 Simulator
- In Telegram, type and send a fresh real message to `@MegalabHeadsUpG2Bot` (e.g., `"Demo live Heads Up G2"`).
- Within seconds, show the exact message appearing on the G2 monochrome **Glasses Display** with sender and gesture hint: `From: <name> | Scroll up: OK | Scroll down: Thanks`.
- Highlight the web panel showing `Conectado · ...` pointing to `https://telegram-g2-backend.onrender.com`.

### 0:55 – 1:40 · Live Even G2 Simulator → Render HTTPS → Telegram
- Trigger **Scroll Up** (`Up`) in the Even Hub Simulator touchpad controls.
- Show `Sending...` → confirmation and queue update on Glasses Display.
- Immediately point to Telegram on the right showing the real `OK` reply delivered by `@MegalabHeadsUpG2Bot`.
- *(Optional if a second message is queued)* Trigger **Scroll Down** (`Down`) to show `Thanks` delivered in real time, or **Click** to mark read.

### 1:40 – 2:15 · Reliability, Security & Preflight (Quick Proof)
- Briefly show terminal running `npm test` (**66/66 PASS**) and `npm run preflight` (shows checks PASS with zero secrets printed).
- Explain: *"Delivery state and offsets persist locally; if a network timeout leaves delivery uncertain, the app refuses to auto-resend (`Delivery unknown - not resent | Dbl click: back`). Pre-flight auth errors stay cleanly retryable."*

### 2:15 – 2:45 · Architecture & Honest Scope Closing
- Mention the clean public repo, Render HTTPS proxy (`render.yaml`), and official `.ehpk` built with EvenHub CLI (`0.0.14`).
- State transparently: *"Validated end-to-end on the official Even Hub Simulator with real Telegram and HTTPS Render backend; physical Even G2 hardware was not tested yet; Groq voice dictation is optional."*
- Stop recording (`Win + Alt + R`). Verify total duration is **under 3:00** and zero tokens appeared on screen.
