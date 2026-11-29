import {
  InboxStorageError,
  TelegramInbox,
  TelegramPoller,
  createBridgeStorage,
} from './telegramInbox';
import type {
  AcceptUpdatesResult,
  PersistedReply,
  ReplyStatus,
  StateStorage,
  TelegramMessage,
} from './telegramInbox';
import { TelegramClient } from './telegramClient';

interface STTProvider {
  transcribe(audioBase64: string): Promise<string | null>;
}

export interface ConnectionStatusInfo {
  ok: boolean;
  pendingCount: number;
  error?: string;
}

type AppState = 'menu' | 'reading' | 'replying' | 'result';

export class TelegramIntegrationApp {
  private state: AppState = 'menu';
  private bridge: any;
  private sttProvider: STTProvider | null;
  private sttEnabled: boolean;
  private telegram: TelegramClient | null;
  private inbox: TelegramInbox;
  private poller: TelegramPoller | null = null;
  private statusListener: ((info: ConnectionStatusInfo) => void) | null = null;
  private currentMessageIndex: number = 0;
  private currentMessage: TelegramMessage | null = null;
  private replyText: string = '';
  private replyStatus: ReplyStatus = 'editing';
  private replyError: string = '';
  private storageError: string = '';
  private syncError: string = '';
  private resultText: string = 'Reply sent';
  private pollIntervalMs: number = 5000;
  private busy: boolean = false;
  private initialized: boolean = false;

  constructor(
    bridge: any,
    sttEnabled: boolean,
    telegram: TelegramClient | null,
    sttProvider: STTProvider | null = null,
    storage?: StateStorage,
  ) {
    this.bridge = bridge;
    this.sttEnabled = sttEnabled;
    this.telegram = telegram;
    this.sttProvider = sttProvider;
    this.inbox = new TelegramInbox(storage ?? createBridgeStorage(bridge));

    if (this.telegram) {
      this.poller = new TelegramPoller(
        this.inbox,
        (offset) => this.telegram!.getUpdates(offset),
        {
          intervalMs: this.pollIntervalMs,
          onResult: (result) => this.handlePollResult(result),
          onError: (err) => this.handlePollError(err),
        },
      );
    }

    this.setupEventListeners();
    this.render();
  }

  /**
   * Loads durable pending messages/offset before interactions and starts the
   * single-flight poller. Polling is not stopped while pending messages exist.
   */
  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    try {
      await this.inbox.load();
      this.storageError = '';
    } catch (err) {
      console.error('Failed to load Telegram inbox:', err);
      this.storageError = 'Storage read failed';
    }

    this.restoreReplyFromState();
    this.syncCurrent();
    this.render();

    this.poller?.start();
  }

  dispose(): void {
    this.poller?.stop();
  }

  setStatusListener(listener: ((info: ConnectionStatusInfo) => void) | null): void {
    this.statusListener = listener;
  }

  pollNow(): Promise<void> {
    return this.poller ? this.poller.pollOnce() : Promise.resolve();
  }

  private get pending(): TelegramMessage[] {
    return this.inbox.pending;
  }

  private setupEventListeners(): void {
    if (!this.bridge) return;

    this.bridge.onTouchEvent((e: any) => {
      this.handleTouchEvent(e);
    });

    this.bridge.onAudioEvent((e: any) => {
      void this.handleAudioEvent(e);
    });
  }

  private handleTouchEvent(e: any): void {
    if (this.busy) return;

    switch (this.state) {
      case 'menu':
        if (e.type === 'click') {
          this.startReading();
        } else if (e.type === 'longPress') {
          void this.shutdownApp();
        }
        break;
      case 'reading':
        this.handleReadingTouch(e);
        break;
      case 'replying':
        this.handleReplyingTouch(e);
        break;
      case 'result':
        if (e.type === 'click') {
          this.returnToMenu();
        } else if (e.type === 'longPress') {
          void this.shutdownApp();
        }
        break;
    }
  }

  private handleReadingTouch(e: any): void {
    switch (e.type) {
      case 'click':
        void this.removeCurrentMessage();
        break;
      case 'doubleClick':
        void this.removeCurrentMessage();
        break;
      case 'longPress':
        this.startReplying();
        break;
      case 'scrollTop':
        void this.sendQuickReply('OK');
        break;
      case 'scrollBottom':
        void this.sendQuickReply('Thanks');
        break;
    }
  }

  private handleReplyingTouch(e: any): void {
    switch (e.type) {
      case 'click':
        void this.sendReply();
        break;
      case 'doubleClick':
        void this.clearReplyAndReturn();
        break;
      case 'longPress':
        void this.clearReplyAndReturn();
        break;
    }
  }

  private async handleAudioEvent(e: any): Promise<void> {
    if (this.state !== 'replying' || this.busy || !this.sttEnabled || !this.sttProvider) return;

    if (!e.isFinal) return;

    const audioData = e.audioData || e.transcript;
    if (!audioData) return;

    try {
      const transcript = await this.sttProvider.transcribe(audioData);
      if (!transcript) return;

      this.replyText = transcript;
      this.replyStatus = 'editing';
      this.replyError = '';
      this.render();
      await this.persistDraft('editing');
    } catch (err) {
      console.error('STT processing failed:', err);
    }
  }

  private startReading(): void {
    this.state = 'reading';
    this.syncCurrent();
    this.render();

    // Idempotent: the poller refuses to overlap an in-flight request.
    void this.poller?.pollOnce();
  }

  private handlePollResult(result: AcceptUpdatesResult): void {
    const hadSyncError = this.syncError.length > 0;
    this.syncError = '';
    this.statusListener?.({ ok: true, pendingCount: this.pending.length });

    if (result.accepted.length === 0 && !result.persisted) {
      if (hadSyncError) this.render();
      return;
    }

    this.storageError = '';
    this.syncCurrent(this.currentMessage?.update_id);
    this.render();
  }

  private handlePollError(err: unknown): void {
    // Error instances serialize as {} in the EvenHub Simulator console.
    // Log a plain string so HTTP status, auth, CORS and network failures remain observable.
    const detail = err instanceof Error
      ? `${err.name}: ${err.message || '(no message)'}`
      : String(err);
    console.error(`Telegram polling failed: ${detail}`);
    this.statusListener?.({ ok: false, pendingCount: this.pending.length, error: detail });
    if (err instanceof InboxStorageError) {
      this.storageError = 'Storage error - messages kept';
    } else {
      this.syncError = 'Sync failed - retrying';
    }
    this.render();
  }

  private syncCurrent(preferredUpdateId?: number): void {
    const pending = this.pending;
    if (pending.length === 0) {
      this.currentMessage = null;
      this.currentMessageIndex = 0;
      return;
    }

    let index = -1;
    if (preferredUpdateId !== undefined) {
      index = pending.findIndex((item) => item.update_id === preferredUpdateId);
    }
    if (index < 0 && this.currentMessage) {
      index = pending.findIndex((item) => item.update_id === this.currentMessage!.update_id);
    }
    if (index < 0) {
      index = Math.min(Math.max(this.currentMessageIndex, 0), pending.length - 1);
    }

    this.currentMessageIndex = index;
    this.currentMessage = pending[index];
  }

  private restoreReplyFromState(): void {
    const reply = this.inbox.reply;
    if (!reply) {
      this.replyStatus = 'editing';
      return;
    }

    const index = this.pending.findIndex((item) => item.update_id === reply.updateId);
    if (index < 0) return;

    this.currentMessageIndex = index;
    this.currentMessage = this.pending[index];
    this.replyText = reply.text;
    this.replyStatus = reply.status;
    this.replyError = reply.error ?? '';
  }

  private async removeCurrentMessage(): Promise<void> {
    if (this.busy || !this.currentMessage) return;

    const updateId = this.currentMessage.update_id;
    this.busy = true;

    try {
      const removed = await this.inbox.removePending(updateId);
      if (removed) {
        this.storageError = '';
        this.syncCurrent();
        if (this.pending.length === 0) {
          this.state = 'result';
          this.resultText = 'No pending messages';
        } else {
          this.state = 'reading';
        }
        this.render();
      }
    } catch (err) {
      console.error('Failed to persist read message:', err);
      this.storageError = 'Save failed - message kept';
      this.render();
    } finally {
      this.busy = false;
    }
  }

  private startReplying(): void {
    if (!this.currentMessage || this.busy) return;

    this.state = 'replying';
    const stored = this.inbox.reply;

    if (stored && stored.updateId === this.currentMessage.update_id) {
      this.replyText = stored.text;
      this.replyStatus = stored.status;
      this.replyError = stored.error ?? '';
    } else {
      this.replyText = '';
      this.replyStatus = 'editing';
      this.replyError = '';
    }

    this.render();
    if (typeof this.bridge.startAudioCapture === 'function') {
      void this.bridge.startAudioCapture().catch((err: unknown) => {
        console.error('Audio capture unavailable:', err);
        this.syncError = 'Microphone unavailable';
        this.render();
      });
    }

    if (!stored || stored.updateId !== this.currentMessage.update_id) {
      void this.persistDraft('editing');
    }
  }

  /** Browser/simulator-only typed reply fallback for verifying real Telegram E2E
   * without requiring live microphone capture or a Groq subscription.
   */
  async setReplyText(text: string): Promise<boolean> {
    if (this.state !== 'replying' || this.busy || !this.currentMessage) return false;
    this.replyText = text.slice(0, 4096);
    this.replyStatus = 'editing';
    this.replyError = '';
    this.render();
    return this.persistDraft('editing');
  }

  private async persistDraft(status: ReplyStatus, error?: string): Promise<boolean> {
    if (!this.currentMessage) return false;

    const reply: PersistedReply = {
      updateId: this.currentMessage.update_id,
      text: this.replyText,
      status,
      updatedAt: Date.now(),
    };
    if (error) reply.error = error;

    try {
      await this.inbox.setReply(reply);
      this.storageError = '';
      return true;
    } catch (err) {
      console.error('Failed to persist reply draft:', err);
      this.storageError = 'Draft not saved';
      this.render();
      return false;
    }
  }

  private async sendQuickReply(text: string): Promise<void> {
    if (this.busy || !this.currentMessage || !this.telegram) return;

    const updateId = this.currentMessage.update_id;
    const existingReply = this.inbox.reply;
    if (
      existingReply &&
      existingReply.updateId === updateId &&
      (existingReply.status === 'unknown' || existingReply.status === 'sending')
    ) {
      this.replyText = existingReply.text;
      this.replyStatus = existingReply.status;
      this.replyError = existingReply.error ?? '';
      this.state = 'replying';
      this.render();
      return;
    }

    const chatId = this.currentMessage.message.chat.id;

    this.busy = true;
    this.replyText = text;
    this.replyStatus = 'sending';
    this.replyError = '';

    try {
      const intentSaved = await this.persistDraft('sending');
      if (!intentSaved) {
        this.replyStatus = 'failed';
        this.replyError = 'Draft not saved - message not sent';
        this.state = 'replying';
        this.render();
        return;
      }

      this.render();
      const outcome = await this.telegram.sendMessage(chatId, text);

      if (outcome.status === 'sent') {
        try {
          await this.inbox.completeSend(updateId);
          this.storageError = '';
        } catch (err) {
          console.error('Sent message but failed to persist inbox state:', err);
          this.storageError = 'Sent, local state not saved';
        }

        this.replyText = '';
        this.replyStatus = 'editing';
        this.replyError = '';
        this.syncCurrent();

        if (this.pending.length > 0) {
          this.state = 'reading';
          this.resultText = 'Reply sent';
        } else {
          this.state = 'result';
          this.resultText = this.storageError ? 'Reply sent (save failed)' : 'Reply sent';
        }
        this.bridge.vibrate([50, 30, 50]);
      } else {
        this.replyStatus = outcome.status === 'unknown' ? 'unknown' : 'failed';
        this.replyError = outcome.error;
        this.state = 'replying';
        await this.persistDraft(this.replyStatus, outcome.error);
      }

      this.render();
    } finally {
      this.busy = false;
    }
  }
  private async sendReply(): Promise<void> {
    if (this.busy || !this.currentMessage || !this.telegram || !this.replyText.trim()) return;

    // An unknown outcome must never be auto-resent or shown as delivered.
    if (this.replyStatus === 'unknown' || this.replyStatus === 'sending') {
      this.render();
      return;
    }

    const updateId = this.currentMessage.update_id;
    const chatId = this.currentMessage.message.chat.id;
    const text = this.replyText;

    this.busy = true;
    if (typeof this.bridge.stopAudioCapture === 'function') {
      try { await this.bridge.stopAudioCapture(); } catch (err) {
        console.error('Failed to stop audio capture:', err);
      }
    }
    this.replyStatus = 'sending';
    this.replyError = '';

    try {
      // Persist the in-flight intent first. A crash from here on can only be
      // recovered as "unknown", never as an automatic resend.
      const intentSaved = await this.persistDraft('sending');
      if (!intentSaved) {
        this.replyStatus = 'failed';
        this.replyError = 'Draft not saved - message not sent';
        this.state = 'replying';
        this.render();
        return;
      }

      this.render();
      const outcome = await this.telegram.sendMessage(chatId, text);

      if (outcome.status === 'sent') {
        try {
          await this.inbox.completeSend(updateId);
          this.storageError = '';
        } catch (err) {
          console.error('Sent message but failed to persist inbox state:', err);
          this.storageError = 'Sent, local state not saved';
        }

        this.replyText = '';
        this.replyStatus = 'editing';
        this.replyError = '';
        this.syncCurrent();

        if (this.pending.length > 0) {
          this.state = 'reading';
          this.resultText = 'Reply sent';
        } else {
          this.state = 'result';
          this.resultText = this.storageError ? 'Reply sent (save failed)' : 'Reply sent';
        }
        this.bridge.vibrate([50, 30, 50]);
      } else {
        this.replyStatus = outcome.status === 'unknown' ? 'unknown' : 'failed';
        this.replyError = outcome.error;
        this.state = 'replying';
        await this.persistDraft(this.replyStatus, outcome.error);
        if (this.replyStatus === 'failed' && typeof this.bridge.startAudioCapture === 'function') {
          try { await this.bridge.startAudioCapture(); } catch (err) {
            console.error('Failed to resume audio capture:', err);
          }
        }
      }

      this.render();
    } finally {
      this.busy = false;
    }
  }

  private async clearReplyAndReturn(): Promise<void> {
    if (this.busy) return;
    this.busy = true;

    try {
      await this.inbox.clearReply();
      if (typeof this.bridge.stopAudioCapture === 'function') {
        try { await this.bridge.stopAudioCapture(); } catch (err) {
          console.error('Failed to stop audio capture:', err);
        }
      }
      this.replyText = '';
      this.replyStatus = 'editing';
      this.replyError = '';
      this.state = 'reading';
      this.render();
    } catch (err) {
      console.error('Failed to clear reply draft:', err);
      this.storageError = 'Draft not cleared';
      this.render();
    } finally {
      this.busy = false;
    }
  }

  private returnToMenu(): void {
    if (this.busy) return;

    // Pending messages and their offset remain in the durable inbox.
    this.state = 'menu';
    this.currentMessage = null;
    this.currentMessageIndex = 0;
    this.render();
  }

  private async shutdownApp(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      this.poller?.stop();
      if (typeof this.bridge.shutDownPageContainer === 'function') {
        await this.bridge.shutDownPageContainer(1);
      }
    } catch (err) {
      console.error('Shutdown failed:', err);
    } finally {
      this.busy = false;
    }
  }

  private render(): void {
    if (!this.bridge) return;

    const b = this.bridge;
    switch (this.state) {
      case 'menu':
        this.renderMenu(b);
        break;
      case 'reading':
        this.renderReading(b);
        break;
      case 'replying':
        this.renderReplying(b);
        break;
      case 'result':
        this.renderResult(b);
        break;
    }
  }

  private renderMenu(b: any): void {
    const pending = this.pending.length;
    b.setDisplayText('TELEGRAM G2', 'center');

    if (this.storageError) {
      b.setDisplaySubtitle(this.storageError);
    } else if (!this.telegram) {
      b.setDisplaySubtitle('No Telegram configured');
    } else     if (pending > 0) {
      b.setDisplaySubtitle(`Click to read ${pending} pending | Long press to exit`);
    } else if (this.syncError) {
      b.setDisplaySubtitle(this.syncError);
    } else {
      b.setDisplaySubtitle('Click to read messages | Long press to exit');
    }
  }

  private renderReading(b: any): void {
    if (!this.currentMessage) {
      b.setDisplayText('TELEGRAM G2', 'center');
      b.setDisplaySubtitle(this.storageError || this.syncError || 'Waiting for messages...');
      return;
    }

    const msg = this.currentMessage.message;
    const sender = msg.from?.first_name || 'Unknown';
    const text = msg.text || '(no text)';
    const displayText = text.length > 40 ? text.substring(0, 37) + '...' : text;
    const queue = this.pending.length > 1 ? ` (${this.currentMessageIndex + 1}/${this.pending.length})` : '';
    const suffix = this.storageError ? ` | ${this.storageError}` : '';

    b.setDisplayText(displayText, 'center');
    b.setDisplaySubtitle(`From: ${sender}${queue} | Scroll up: OK | Scroll down: Thanks${suffix}`);
  }

  private renderReplying(b: any): void {
    if (!this.currentMessage) return;

    const sender = this.currentMessage.message.from?.first_name || 'Unknown';
    const preview = this.replyText.length > 40 ? this.replyText.substring(0, 37) + '...' : this.replyText;

    if (this.replyStatus === 'sending') {
      b.setDisplayText('Sending...', 'center');
      b.setDisplaySubtitle(preview);
      return;
    }

    if (this.replyStatus === 'unknown') {
      const extra = this.pending.length > 1 ? ` | +${this.pending.length - 1} new` : '';
      b.setDisplayText(preview || 'Reply draft', 'center');
      b.setDisplaySubtitle(`Delivery unknown - not resent | Dbl click: back${extra}`);
      return;
    }

    if (this.replyStatus === 'failed') {
      const error = this.replyError || 'Send failed';
      const detail = error.length > 28 ? error.substring(0, 25) + '...' : error;
      b.setDisplayText(preview || 'Reply draft', 'center');
      b.setDisplaySubtitle(`Send failed: ${detail} | Click: retry`);
      return;
    }

    b.setDisplayText('Reply to ' + sender, 'center');
    b.setDisplaySubtitle(preview || '(dictate reply)');
  }

  private renderResult(b: any): void {
    b.setDisplayText('TELEGRAM G2', 'center');
    b.setDisplaySubtitle(this.storageError ? `${this.resultText} - save error` : this.resultText);
  }
}

export { TelegramClient } from './telegramClient';
export type { TelegramMessage, PersistedReply, ReplyStatus } from './telegramInbox';
