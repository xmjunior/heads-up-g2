# Source Provenance & Build-Week Disclosure

## Third-party components and APIs (pre-existing, NOT claimed as original work)
- **Even Hub SDK / CLI / Simulator:** `@evenrealities/even_hub_sdk` (`0.0.14`), `@evenrealities/evenhub-cli` (`0.2.0`), `@evenrealities/evenhub-simulator` (`0.9.5`)
- **Runtime & tooling:** Node.js 22+, TypeScript (`5.x`), Vite (`7.x`)
- **External APIs:** Telegram Bot API (`api.telegram.org`), optional Groq Whisper API (`api.groq.com`), Render HTTPS hosting

All third-party libraries and services remain under their respective licenses and terms.

## Hackathon Build-Week Work (November 23–29, 2026)
All project-specific code in this repository was built and validated during the **November 23–29, 2026** hackathon build week:
- Authenticated HTTPS proxy (`server.cjs`) with timing-safe token auth and strict CORS
- Even Hub G2 app, display layout, protobuf zero-value input normalizer (`src/main.ts`, `src/evenhubEvents.ts`, `src/App.ts`)
- Durable inbox persistence, single-flight poller, and pre-flight vs uncertain-delivery separation (`src/telegramInbox.ts`, `src/telegramClient.ts`, `src/backend.ts`)
- Pre-startup automated diagnostic tool (`scripts/preflight.cjs`) and Windows simulator/packaging helpers (`SIMULAR_G2_WINDOWS.*`, `PREPARAR_WINDOWS.ps1`, `COMPILAR_G2_WINDOWS.cmd`)
- 66 automated Node unit and integration tests (`tests/*.test.cjs`)

No private unrelated repositories, no `.env` files, and no credentials are included in this repository or its git history.
