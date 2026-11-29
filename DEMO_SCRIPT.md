# Demo plan — maximum 3 minutes

**Only record after the full simulator flow works.** Do not splice separate attempts to make a failed flow appear continuous.

- 0:00–0:20 — Introduce Telegram G2 and state precisely that it displays messages sent to a dedicated bot.
- 0:20–0:55 — In Telegram, send one test message to that bot; show the same message arriving on the G2 simulator display.
- 0:55–1:25 — Use the touch controls to navigate and read the message. Keep the screen uncluttered and legible.
- 1:25–2:10 — Demonstrate a custom reply if the voice path is truly configured, or one of the visible `OK` / `Thanks` quick replies. Make clear that the selected gesture sends the preset immediately; for custom replies, show the draft and then the send gesture.
- 2:10–2:35 — Show the actual reply in the Telegram test chat and the app's truthful sent/unknown state.
- 2:35–3:00 — Show architecture and security boundary: dedicated bot, HTTPS backend, user-initiated replies, credentials kept server-side.

If the real message does not appear in the simulator, or the send gesture does not produce the real Telegram reply, stop. Do not substitute screenshots or a browser mock and call it a G2 simulator E2E demo.
