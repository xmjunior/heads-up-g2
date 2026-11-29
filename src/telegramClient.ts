/**
 * Telegram transport over the authenticated B1 backend proxy.
 *
 * The client is intentionally pure: it receives the already-authenticated
 * request function from the app. It never owns an offset (the durable inbox
 * does) and it distinguishes definite rejection from an unknown outcome.
 */

export type TelegramRequest = (path: string, init?: RequestInit) => Promise<Response>;

export type SendOutcome =
  | { status: 'sent' }
  | { status: 'failed'; error: string }
  | { status: 'unknown'; error: string };

export interface TelegramClientOptions {
  pollTimeoutMs?: number;
  sendTimeoutMs?: number;
  limit?: number;
}

const DEFAULT_POLL_TIMEOUT_MS = 30_000;
const DEFAULT_SEND_TIMEOUT_MS = 30_000;
const DEFAULT_LIMIT = 5;

function describeError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'AbortError') return 'Request timed out';
    return err.message || err.name;
  }
  return String(err);
}

function isUnknownHttpStatus(status: number): boolean {
  // 502/504 and generic 5xx can happen after Telegram accepted the request
  // but before the proxy received the response. Treat those as unknown.
  // 503 is only emitted by this backend for "Telegram not configured".
  if (status === 503) return false;
  return status >= 500;
}

function isPreFlightConfigError(err: unknown): boolean {
  // Local pre-flight errors occur before any HTTP request leaves the client,
  // so Telegram definitely did not receive the message.
  if (!(err instanceof Error)) return false;
  if (err.name === 'BackendConfigurationError') return true;
  return /backend access token not configured/i.test(err.message);
}

async function withTimeout<T>(
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    const cleanup = () => {
      clearTimeout(timeout);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      controller.signal.removeEventListener('abort', onTimeoutAbort);
    };
    const settle = (callback: (value: T | Error) => void, value: T | Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };
    const onTimeoutAbort = () => {
      const error = new Error('Request timed out');
      error.name = 'AbortError';
      settle(reject, error);
    };
    const onExternalAbort = () => controller.abort();

    controller.signal.addEventListener('abort', onTimeoutAbort, { once: true });
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    task(controller.signal).then(
      (value) => settle(resolve as (value: T | Error) => void, value),
      (err) => settle(reject as (value: T | Error) => void, err as Error),
    );
  });
}

export class TelegramClient {
  private readonly pollTimeoutMs: number;
  private readonly sendTimeoutMs: number;
  private readonly limit: number;

  constructor(
    private readonly request: TelegramRequest,
    options: TelegramClientOptions = {},
  ) {
    this.pollTimeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
    this.sendTimeoutMs = options.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS;
    this.limit = options.limit ?? DEFAULT_LIMIT;
  }

  async getUpdates(offset: number, signal?: AbortSignal): Promise<unknown[]> {
    const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
    const safeLimit = Number.isInteger(this.limit) && this.limit > 0 ? this.limit : DEFAULT_LIMIT;

    return withTimeout(this.pollTimeoutMs, signal, async (abortSignal) => {
      const response = await this.request(
        `/api/telegram/getUpdates?offset=${safeOffset}&limit=${safeLimit}`,
        { method: 'GET', signal: abortSignal },
      );

      if (!response.ok) {
        throw new Error(`Telegram getUpdates failed with HTTP ${response.status}`);
      }

      const data: unknown = await response.json();
      if (
        typeof data !== 'object' ||
        data === null ||
        (data as { ok?: unknown }).ok !== true ||
        !Array.isArray((data as { result?: unknown }).result)
      ) {
        throw new Error('Telegram getUpdates returned an invalid response');
      }

      return (data as { result: unknown[] }).result;
    });
  }

  async sendMessage(chatId: number, text: string): Promise<SendOutcome> {
    try {
      return await withTimeout(this.sendTimeoutMs, undefined, async (abortSignal) => {
        const response = await this.request('/api/telegram/sendMessage', {
          method: 'POST',
          body: JSON.stringify({ chat_id: chatId, text }),
          signal: abortSignal,
        });

        if (!response.ok) {
          const error = `HTTP ${response.status}`;
          return isUnknownHttpStatus(response.status)
            ? { status: 'unknown', error }
            : { status: 'failed', error };
        }

        let data: unknown;
        try {
          data = await response.json();
        } catch {
          return { status: 'unknown', error: 'Unreadable send response' };
        }

        if (typeof data === 'object' && data !== null && (data as { ok?: unknown }).ok === true) {
          return { status: 'sent' };
        }

        const description =
          typeof data === 'object' && data !== null
            ? (data as { description?: unknown; error?: unknown }).description ??
              (data as { error?: unknown }).error
            : undefined;
        return {
          status: 'failed',
          error: typeof description === 'string' && description.length > 0 ? description : 'Telegram rejected the message',
        };
      });
    } catch (err) {
      if (isPreFlightConfigError(err)) {
        return { status: 'failed', error: describeError(err) };
      }
      // A timeout or transport failure means the request may or may not have
      // reached Telegram. The caller must never auto-resend or claim delivery.
      return { status: 'unknown', error: describeError(err) };
    }
  }
}
