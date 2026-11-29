# Proposed API feature requests — Telegram G2

These are requests, not claims about existing functionality. Submit only the items accepted by the event form and only after checking the current Even Hub/Telegram API references.

1. **App-scoped background message wake/notification delivery (Even Hub SDK).** Provide a user-consented, privacy-scoped event for selected apps when a relevant new message arrives, with clear expiry and foreground hand-off. This would address the current limitation that apps cannot display content after the user switches away.
2. **Secure app credential storage (Even Hub SDK).** Expose a per-app, encrypted credential store backed by the phone OS keychain/keystore, with user revocation and no credential exposure to WebView logs or screenshots. This is safer than asking users to re-enter a backend token each session.
3. **Explicit lifecycle and connectivity events (Even Hub SDK).** Standardize foreground/background, Bluetooth reconnect, network availability and app-resume callbacks so apps can show truthful pending/sent/error state and resume polling safely.
4. **Idempotency key for outgoing bot messages (Telegram Bot API).** Allow a client-supplied request key or a queryable send status so a client can safely resolve a timeout where Telegram may have accepted `sendMessage` but the response was lost. This would reduce duplicate replies without unsafe automatic retries.
5. **Official isolated Bot API test environment (Telegram).** Provide disposable test bots/chats and deterministic synthetic updates for integration testing, including rate-limit and timeout simulation, without contacting real users.
