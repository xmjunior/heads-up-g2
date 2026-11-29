/**
 * Durable Telegram inbox state.
 *
 * Only non-secret delivery state is stored here: the Telegram update offset,
 * the pending message queue and the current reply draft/status. Credentials
 * and access tokens never enter this module.
 */

export interface TelegramUser {
  id: number;
  first_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: string;
}

export interface TelegramMessage {
  update_id: number;
  message: {
    message_id: number;
    from?: TelegramUser;
    chat: TelegramChat;
    text?: string;
    date: number;
  };
}

export type ReplyStatus = 'editing' | 'sending' | 'failed' | 'unknown';

export interface PersistedReply {
  updateId: number;
  text: string;
  status: ReplyStatus;
  error?: string;
  updatedAt: number;
}

export interface InboxState {
  version: 1;
  offset: number;
  pending: TelegramMessage[];
  reply: PersistedReply | null;
}

export interface StateStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

export interface LocalStorageBridge {
  getLocalStorage?(key: string): Promise<string | null | undefined>;
  setLocalStorage?(key: string, value: string): Promise<boolean | void>;
}

export interface AcceptUpdatesResult {
  accepted: TelegramMessage[];
  ignored: number;
  duplicates: number;
  persisted: boolean;
  offset: number;
}

export const STATE_KEY = 'heads-up.telegram.state.v1';
export const STATE_VERSION = 1;

export class InboxStorageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'InboxStorageError';
    if (options && 'cause' in options) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// Telegram chat IDs are positive for private chats and negative for groups.
function isChatId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value !== 0;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createEmptyState(): InboxState {
  return {
    version: STATE_VERSION,
    offset: 0,
    pending: [],
    reply: null,
  };
}

/**
 * Returns a sanitized, supported message update or null for update types this
 * app cannot display/reply to (edited_message, callback_query, channel posts
 * without a chat, malformed entries, ...).
 */
export function normalizeMessageUpdate(raw: unknown): TelegramMessage | null {
  if (!isRecord(raw) || !isInteger(raw.update_id)) return null;
  if (!isRecord(raw.message)) return null;

  const message = raw.message;
  if (!isInteger(message.message_id)) return null;
  if (!isRecord(message.chat) || !isChatId(message.chat.id)) return null;

  const chat: TelegramChat = {
    id: message.chat.id,
    type: typeof message.chat.type === 'string' ? message.chat.type : 'private',
  };

  let from: TelegramUser | undefined;
  if (isRecord(message.from) && isInteger(message.from.id)) {
    from = { id: message.from.id };
    if (typeof message.from.first_name === 'string') from.first_name = message.from.first_name;
    if (typeof message.from.username === 'string') from.username = message.from.username;
  }

  return {
    update_id: raw.update_id,
    message: {
      message_id: message.message_id,
      ...(from ? { from } : {}),
      chat,
      ...(typeof message.text === 'string' ? { text: message.text } : {}),
      date: typeof message.date === 'number' ? message.date : 0,
    },
  };
}

function normalizeReply(raw: unknown, pending: TelegramMessage[]): PersistedReply | null {
  if (!isRecord(raw) || !isInteger(raw.updateId)) return null;
  if (typeof raw.text !== 'string') return null;
  if (!pending.some((item) => item.update_id === raw.updateId)) return null;

  let status: ReplyStatus = 'editing';
  if (raw.status === 'failed' || raw.status === 'unknown' || raw.status === 'editing') {
    status = raw.status;
  } else if (raw.status === 'sending') {
    // A process restart while a request was in flight leaves an unknown
    // outcome. Never auto-resend it.
    status = 'unknown';
  }

  const reply: PersistedReply = {
    updateId: raw.updateId,
    text: raw.text,
    status,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
  };
  if (typeof raw.error === 'string') reply.error = raw.error;
  return reply;
}

export function normalizeState(raw: string | null): InboxState {
  if (typeof raw !== 'string' || raw.length === 0) return createEmptyState();

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return createEmptyState();
  }
  if (!isRecord(parsed) || parsed.version !== STATE_VERSION) return createEmptyState();

  const pendingById = new Map<number, TelegramMessage>();
  if (Array.isArray(parsed.pending)) {
    for (const item of parsed.pending) {
      const message = normalizeMessageUpdate(item);
      if (message && !pendingById.has(message.update_id)) {
        pendingById.set(message.update_id, message);
      }
    }
  }
  const pending = Array.from(pendingById.values()).sort((a, b) => a.update_id - b.update_id);

  let offset = isInteger(parsed.offset) ? parsed.offset : 0;
  for (const message of pending) {
    // A persisted pending message is already committed, so the next offset is
    // always beyond it even if the stored offset was stale/corrupted.
    offset = Math.max(offset, message.update_id + 1);
  }

  return {
    version: STATE_VERSION,
    offset,
    pending,
    reply: normalizeReply(parsed.reply, pending),
  };
}

function sanitizeReply(reply: PersistedReply): PersistedReply {
  const clean: PersistedReply = {
    updateId: reply.updateId,
    text: reply.text,
    status: reply.status,
    updatedAt: reply.updatedAt,
  };
  if (reply.error) clean.error = reply.error;
  return clean;
}

export function createBridgeStorage(bridge: LocalStorageBridge | null | undefined): StateStorage {
  if (bridge && typeof bridge.getLocalStorage === 'function' && typeof bridge.setLocalStorage === 'function') {
    return {
      async get(key: string): Promise<string | null> {
        const value = await bridge.getLocalStorage!(key);
        return typeof value === 'string' && value.length > 0 ? value : null;
      },
      async set(key: string, value: string): Promise<void> {
        const written = await bridge.setLocalStorage!(key, value);
        if (written === false) {
          throw new InboxStorageError('Even Hub storage rejected the write');
        }
      },
    };
  }

  if (typeof window !== 'undefined') {
    try {
      const storage = window.localStorage;
      if (storage) {
        return {
          async get(key: string): Promise<string | null> {
            return storage.getItem(key);
          },
          async set(key: string, value: string): Promise<void> {
            storage.setItem(key, value);
          },
        };
      }
    } catch {
      // Accessing localStorage can throw (privacy mode / sandboxed WebView).
    }
  }

  return {
    async get(): Promise<string | null> {
      return null;
    },
    async set(): Promise<void> {
      throw new InboxStorageError('Persistent storage is unavailable');
    },
  };
}

/**
 * Serialized, persist-before-apply state store.
 *
 * Every mutation first writes the complete next state (offset + pending +
 * reply) to durable storage. The in-memory state is only advanced after the
 * write succeeds, so the Telegram offset can never confirm an update that was
 * not recoverable.
 */
export class TelegramInbox {
  private state: InboxState = createEmptyState();
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: StateStorage,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async load(): Promise<void> {
    return this.enqueue(async () => {
      const raw = await this.storage.get(STATE_KEY);
      this.state = normalizeState(raw);
    });
  }

  get offset(): number {
    return this.state.offset;
  }

  get pending(): TelegramMessage[] {
    return clone(this.state.pending);
  }

  get reply(): PersistedReply | null {
    return this.state.reply ? clone(this.state.reply) : null;
  }

  get snapshot(): InboxState {
    return clone(this.state);
  }

  private async write(next: InboxState): Promise<void> {
    try {
      await this.storage.set(STATE_KEY, JSON.stringify(next));
    } catch (err) {
      throw err instanceof InboxStorageError
        ? err
        : new InboxStorageError('Could not persist Telegram inbox state', { cause: err });
    }
  }

  /**
   * Persists supported messages/offset before turning them into UI state.
   * Unsupported updates are ignored deliberately but still advance the offset
   * after persistence so they are not fetched forever.
   */
  async acceptUpdates(rawUpdates: unknown): Promise<AcceptUpdatesResult> {
    return this.enqueue(async () => {
      const updates = Array.isArray(rawUpdates) ? rawUpdates : [];
      const current = this.state;

      let maxUpdateId = -1;
      let ignored = 0;
      const candidates: TelegramMessage[] = [];

      for (const raw of updates) {
        const updateId = isRecord(raw) && isInteger(raw.update_id) ? raw.update_id : null;
        if (updateId === null) {
          ignored += 1;
          continue;
        }
        maxUpdateId = Math.max(maxUpdateId, updateId);

        const message = normalizeMessageUpdate(raw);
        if (!message) {
          ignored += 1;
          continue;
        }
        candidates.push(message);
      }

      candidates.sort((a, b) => a.update_id - b.update_id);

      const seen = new Set(current.pending.map((item) => item.update_id));
      const accepted: TelegramMessage[] = [];
      let duplicates = 0;

      for (const candidate of candidates) {
        if (candidate.update_id < current.offset || seen.has(candidate.update_id)) {
          duplicates += 1;
          continue;
        }
        seen.add(candidate.update_id);
        accepted.push(candidate);
      }

      const nextOffset = maxUpdateId >= 0 ? Math.max(current.offset, maxUpdateId + 1) : current.offset;
      if (accepted.length === 0 && nextOffset === current.offset) {
        return {
          accepted: [],
          ignored,
          duplicates,
          persisted: false,
          offset: current.offset,
        };
      }

      const next: InboxState = {
        version: STATE_VERSION,
        offset: nextOffset,
        pending: [...current.pending, ...accepted].sort((a, b) => a.update_id - b.update_id),
        reply: current.reply,
      };

      await this.write(next);
      this.state = next;

      return {
        accepted: clone(accepted),
        ignored,
        duplicates,
        persisted: true,
        offset: nextOffset,
      };
    });
  }

  /** Removes a read/skipped message. Persistence success is required. */
  async removePending(updateId: number): Promise<boolean> {
    return this.enqueue(async () => {
      const current = this.state;
      if (!current.pending.some((item) => item.update_id === updateId)) return false;

      const next: InboxState = {
        ...current,
        pending: current.pending.filter((item) => item.update_id !== updateId),
        reply: current.reply && current.reply.updateId === updateId ? null : current.reply,
      };

      await this.write(next);
      this.state = next;
      return true;
    });
  }

  async setReply(reply: PersistedReply): Promise<void> {
    return this.enqueue(async () => {
      const current = this.state;
      if (!current.pending.some((item) => item.update_id === reply.updateId)) {
        throw new Error('Cannot save a reply draft for a message that is no longer pending');
      }

      const next: InboxState = {
        ...current,
        reply: sanitizeReply({
          ...reply,
          updatedAt: reply.updatedAt || this.now(),
        }),
      };

      await this.write(next);
      this.state = next;
    });
  }

  async clearReply(): Promise<boolean> {
    return this.enqueue(async () => {
      const current = this.state;
      if (!current.reply) return false;

      const next: InboxState = { ...current, reply: null };
      await this.write(next);
      this.state = next;
      return true;
    });
  }

  /**
   * Applies a confirmed delivery locally even if the final storage write
   * fails. Reappearing after a restart is safe; resending automatically is
   * not. The storage error is still reported to the caller.
   */
  async completeSend(updateId: number): Promise<void> {
    return this.enqueue(async () => {
      const current = this.state;
      const next: InboxState = {
        ...current,
        pending: current.pending.filter((item) => item.update_id !== updateId),
        reply: current.reply && current.reply.updateId === updateId ? null : current.reply,
      };

      try {
        await this.write(next);
      } finally {
        this.state = next;
      }
    });
  }
}

export interface PollerOptions {
  intervalMs?: number;
  onResult?: (result: AcceptUpdatesResult) => void;
  onError?: (error: unknown) => void;
}

/**
 * Single-flight Telegram polling. A slow request keeps `inFlight` set, so
 * interval ticks (or explicit calls) cannot start an overlapping request.
 */
export class TelegramPoller {
  private inFlight: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly inbox: TelegramInbox,
    private readonly fetchUpdates: (offset: number) => Promise<unknown[]>,
    private readonly options: PollerOptions = {},
  ) {}

  get isPolling(): boolean {
    return this.inFlight !== null;
  }

  pollOnce(): Promise<void> {
    if (this.inFlight) return this.inFlight;

    const run = this.run();
    this.inFlight = run;
    run.then(
      () => {
        if (this.inFlight === run) this.inFlight = null;
      },
      () => {
        if (this.inFlight === run) this.inFlight = null;
      },
    );
    return run;
  }

  private async run(): Promise<void> {
    try {
      const updates = await this.fetchUpdates(this.inbox.offset);
      const result = await this.inbox.acceptUpdates(updates);
      this.options.onResult?.(result);
    } catch (err) {
      this.options.onError?.(err);
    }
  }

  start(): void {
    if (this.timer) return;
    const interval = this.options.intervalMs ?? 5000;
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, interval);
    void this.pollOnce();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
