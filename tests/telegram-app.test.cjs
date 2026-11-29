'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ts = require('typescript');

let appModule;
let inboxModule;
let tempDirectory;

function compile(sourcePath, outPath) {
  const source = fs.readFileSync(sourcePath, 'utf8');
  let output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      isolatedModules: true,
    },
    fileName: sourcePath,
  }).outputText;

  output = output.replace(/from '\.\/([A-Za-z0-9_]+)'/g, "from './$1.mjs'");
  output = output.replace(/from "\.\/([A-Za-z0-9_]+)"/g, 'from "./$1.mjs"');
  fs.writeFileSync(outPath, output, 'utf8');
}

before(async () => {
  tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'heads-up-app-'));
  const src = path.join(__dirname, '..', 'src');
  compile(path.join(src, 'telegramInbox.ts'), path.join(tempDirectory, 'telegramInbox.mjs'));
  compile(path.join(src, 'telegramClient.ts'), path.join(tempDirectory, 'telegramClient.mjs'));
  compile(path.join(src, 'App.ts'), path.join(tempDirectory, 'App.mjs'));

  inboxModule = await import(pathToFileURL(path.join(tempDirectory, 'telegramInbox.mjs')).href);
  appModule = await import(pathToFileURL(path.join(tempDirectory, 'App.mjs')).href);
});

after(() => {
  if (tempDirectory) fs.rmSync(tempDirectory, { recursive: true, force: true });
});

class MemoryStorage {
  constructor() {
    this.data = new Map();
    this.failWrites = false;
  }

  async get(key) {
    return this.data.has(key) ? this.data.get(key) : null;
  }

  async set(key, value) {
    if (this.failWrites) throw new Error('simulated storage failure');
    this.data.set(key, value);
  }

  parsed() {
    const raw = this.data.get(inboxModule.STATE_KEY);
    return raw ? JSON.parse(raw) : null;
  }
}

class FakeBridge {
  constructor() {
    this.mainText = '';
    this.subtitle = '';
    this.touchCallbacks = new Set();
    this.audioCallbacks = new Set();
    this.vibrations = 0;
  }

  onTouchEvent(callback) {
    this.touchCallbacks.add(callback);
  }

  onAudioEvent(callback) {
    this.audioCallbacks.add(callback);
  }

  setDisplayText(text) {
    this.mainText = text;
  }

  setDisplaySubtitle(text) {
    this.subtitle = text;
  }

  vibrate() {
    this.vibrations += 1;
  }

  touch(type) {
    for (const callback of this.touchCallbacks) callback({ type });
  }

  audio(event) {
    for (const callback of this.audioCallbacks) callback(event);
  }
}

class FakeTelegram {
  constructor() {
    this.offsets = [];
    this.updates = [];
    this.sendCalls = [];
    this.sendResult = { status: 'sent' };
  }

  async getUpdates(offset) {
    this.offsets.push(offset);
    return this.updates.slice();
  }

  async sendMessage(chatId, text) {
    this.sendCalls.push({ chatId, text });
    return this.sendResult;
  }
}

class FakeStt {
  constructor(text) {
    this.text = text;
  }

  async transcribe() {
    return this.text;
  }
}

function message(updateId, text = `message-${updateId}`, chatId = 100) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId * 10,
      from: { id: 7, first_name: 'Ana', username: 'ana' },
      chat: { id: chatId, type: 'private' },
      text,
      date: 1700000000,
    },
  };
}

async function seed(storage, messages) {
  const inbox = new inboxModule.TelegramInbox(storage);
  await inbox.acceptUpdates(messages);
}

function waitFor(predicate, label = 'condition', timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      try {
        if (predicate()) {
          resolve();
          return;
        }
      } catch (err) {
        reject(err);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`Timed out waiting for ${label}`));
        return;
      }
      setTimeout(tick, 5);
    };
    tick();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('pending messages survive reading, menu navigation and a restart', async () => {
  const storage = new MemoryStorage();
  await seed(storage, [message(1, 'primero'), message(2, 'segundo')]);

  const bridge = new FakeBridge();
  const telegram = new FakeTelegram();
  const app = new appModule.TelegramIntegrationApp(bridge, false, telegram, null, storage);
  await app.init();

  assert.match(bridge.subtitle, /2 pending/);

  bridge.touch('click');
  assert.equal(bridge.mainText, 'primero');

  bridge.touch('click');
  await waitFor(() => storage.parsed().pending.length === 1, 'first message persisted as read');
  assert.equal(bridge.mainText, 'segundo');
  assert.equal(telegram.offsets[0], 3);

  // Simulate returning to the menu while one message is still pending.
  app.returnToMenu();
  assert.match(bridge.subtitle, /1 pending/);
  assert.equal(storage.parsed().pending[0].update_id, 2);

  // Reception remains available while pending messages exist.
  telegram.updates = [message(3, 'tercero')];
  await app.poller.pollOnce();
  await waitFor(() => storage.parsed().pending.length === 2, 'new message received with pending queue');

  app.dispose();

  const restartedBridge = new FakeBridge();
  const restartedTelegram = new FakeTelegram();
  const restarted = new appModule.TelegramIntegrationApp(
    restartedBridge,
    false,
    restartedTelegram,
    null,
    storage,
  );
  await restarted.init();

  assert.match(restartedBridge.subtitle, /2 pending/);
  assert.equal(restartedTelegram.offsets[0], 4);

  restartedBridge.touch('click');
  assert.equal(restartedBridge.mainText, 'segundo');
  restarted.dispose();
});

test('unsupported updates are ignored during a real poll and do not block supported messages', async () => {
  const storage = new MemoryStorage();
  const bridge = new FakeBridge();
  const telegram = new FakeTelegram();
  telegram.updates = [
    { update_id: 10, callback_query: { id: 'cb' } },
    { update_id: 11, edited_message: { message_id: 1, chat: { id: 1, type: 'private' } } },
    message(12, 'valido'),
  ];

  const app = new appModule.TelegramIntegrationApp(bridge, false, telegram, null, storage);
  await app.init();

  await waitFor(() => storage.parsed() && storage.parsed().pending.length === 1, 'supported update stored');
  assert.equal(storage.parsed().pending[0].update_id, 12);
  assert.equal(storage.parsed().offset, 13);
  assert.match(bridge.subtitle, /1 pending/);

  bridge.touch('click');
  assert.equal(bridge.mainText, 'valido');
  app.dispose();
});

test('a send failure stays visible, keeps the draft and survives restart', async () => {
  const storage = new MemoryStorage();
  await seed(storage, [message(20, 'mensaje original')]);

  const bridge = new FakeBridge();
  const telegram = new FakeTelegram();
  telegram.sendResult = { status: 'failed', error: 'chat not found' };
  const app = new appModule.TelegramIntegrationApp(
    bridge,
    true,
    telegram,
    new FakeStt('respuesta hablada'),
    storage,
  );
  await app.init();

  bridge.touch('click');
  bridge.touch('longPress');
  bridge.audio({ isFinal: true, audioData: 'audio' });
  await waitFor(() => storage.parsed().reply && storage.parsed().reply.text === 'respuesta hablada', 'draft saved');

  bridge.touch('click');
  await waitFor(() => storage.parsed().reply.status === 'failed', 'failed status saved');
  assert.equal(telegram.sendCalls.length, 1);
  assert.match(bridge.subtitle, /Send failed/);
  assert.match(bridge.mainText, /respuesta hablada/);
  assert.equal(storage.parsed().pending.length, 1);
  assert.equal(storage.parsed().reply.text, 'respuesta hablada');

  app.dispose();

  const restartedBridge = new FakeBridge();
  const restartedTelegram = new FakeTelegram();
  const restarted = new appModule.TelegramIntegrationApp(
    restartedBridge,
    true,
    restartedTelegram,
    new FakeStt('no usado'),
    storage,
  );
  await restarted.init();
  restartedBridge.touch('click');
  restartedBridge.touch('longPress');

  assert.match(restartedBridge.subtitle, /Send failed/);
  assert.match(restartedBridge.mainText, /respuesta hablada/);
  assert.equal(restartedTelegram.sendCalls.length, 0, 'restart must not resend automatically');
  restarted.dispose();
});

test('an unknown send outcome is never resent automatically or reported as delivered', async () => {
  const storage = new MemoryStorage();
  await seed(storage, [message(30, 'mensaje original')]);

  const bridge = new FakeBridge();
  const telegram = new FakeTelegram();
  telegram.sendResult = { status: 'unknown', error: 'Request timed out' };
  const app = new appModule.TelegramIntegrationApp(
    bridge,
    true,
    telegram,
    new FakeStt('draft incierto'),
    storage,
  );
  await app.init();

  bridge.touch('click');
  bridge.touch('longPress');
  bridge.audio({ isFinal: true, audioData: 'audio' });
  await waitFor(() => storage.parsed().reply && storage.parsed().reply.text === 'draft incierto', 'draft saved');

  bridge.touch('click');
  await waitFor(() => storage.parsed().reply.status === 'unknown', 'unknown status saved');
  assert.equal(telegram.sendCalls.length, 1);
  assert.match(bridge.subtitle, /Delivery unknown - not resent/);
  assert.doesNotMatch(bridge.subtitle, /Reply sent/);
  assert.equal(storage.parsed().pending.length, 1);

  bridge.touch('click');
  await sleep(50);
  assert.equal(telegram.sendCalls.length, 1, 'a second tap must not resend an unknown outcome');
  assert.match(bridge.subtitle, /Delivery unknown - not resent/);

  app.dispose();

  const restartedBridge = new FakeBridge();
  const restartedTelegram = new FakeTelegram();
  const restarted = new appModule.TelegramIntegrationApp(
    restartedBridge,
    true,
    restartedTelegram,
    new FakeStt('no usado'),
    storage,
  );
  await restarted.init();
  restartedBridge.touch('click');
  restartedBridge.touch('longPress');

  assert.match(restartedBridge.subtitle, /Delivery unknown - not resent/);
  assert.equal(restartedTelegram.sendCalls.length, 0, 'restart must not resend an unknown outcome');
  restarted.dispose();
});

test('a confirmed send removes only that pending message and clears the draft', async () => {
  const storage = new MemoryStorage();
  await seed(storage, [message(40, 'uno'), message(41, 'dos')]);

  const bridge = new FakeBridge();
  const telegram = new FakeTelegram();
  const app = new appModule.TelegramIntegrationApp(
    bridge,
    true,
    telegram,
    new FakeStt('respuesta ok'),
    storage,
  );
  await app.init();

  bridge.touch('click');
  bridge.touch('longPress');
  bridge.audio({ isFinal: true, audioData: 'audio' });
  await waitFor(() => storage.parsed().reply && storage.parsed().reply.text === 'respuesta ok', 'draft saved');

  bridge.touch('click');
  await waitFor(() => storage.parsed().pending.length === 1, 'sent message removed');

  assert.equal(telegram.sendCalls.length, 1);
  assert.equal(storage.parsed().pending[0].update_id, 41);
  assert.equal(storage.parsed().reply, null);
  assert.equal(bridge.mainText, 'dos');
  assert.equal(bridge.vibrations, 1);

  app.dispose();
});

test('a storage failure while reading keeps the message and shows an error', async () => {
  const storage = new MemoryStorage();
  await seed(storage, [message(50, 'no perder')]);

  const bridge = new FakeBridge();
  const telegram = new FakeTelegram();
  const app = new appModule.TelegramIntegrationApp(bridge, false, telegram, null, storage);
  await app.init();

  bridge.touch('click');
  storage.failWrites = true;
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    bridge.touch('click');
    await waitFor(() => /Save failed - message kept/.test(bridge.subtitle), 'visible save error');
  } finally {
    console.error = originalConsoleError;
    storage.failWrites = false;
  }

  assert.equal(storage.parsed().pending.length, 1);
  assert.equal(bridge.mainText, 'no perder');

  app.dispose();
});


test('a typed browser fallback reply is persisted and sent without STT', async () => {
  const storage = new MemoryStorage();
  await seed(storage, [message(70, 'hola')]);
  const bridge = new FakeBridge();
  const telegram = new FakeTelegram();
  const app = new appModule.TelegramIntegrationApp(bridge, false, telegram, null, storage);
  await app.init();
  bridge.touch('click');
  bridge.touch('longPress');
  assert.equal(await app.setReplyText('Respuesta escrita E2E'), true);
  assert.equal(storage.parsed().reply.text, 'Respuesta escrita E2E');
  bridge.touch('click');
  await waitFor(() => telegram.sendCalls.length === 1, 'typed reply was sent');
  await waitFor(() => storage.parsed().pending.length === 0, 'sent reply removed from pending');
  assert.equal(telegram.sendCalls[0].text, 'Respuesta escrita E2E');
  app.dispose();
});

test('quick reply before auth fails cleanly as failed (retryable) instead of locking as unknown', async () => {
  const storage = new MemoryStorage();
  await seed(storage, [message(80, 'hola g2')]);
  const bridge = new FakeBridge();
  const telegram = new FakeTelegram();
  telegram.sendResult = { status: 'failed', error: 'Backend access token not configured' };

  const app = new appModule.TelegramIntegrationApp(bridge, false, telegram, null, storage);
  await app.init();

  bridge.touch('click');
  bridge.touch('scrollTop');
  await waitFor(() => storage.parsed().reply && storage.parsed().reply.status === 'failed', 'failed status saved');
  assert.match(bridge.subtitle, /Send failed/);
  assert.match(bridge.subtitle, /Click: retry/);
  assert.doesNotMatch(bridge.subtitle, /Delivery unknown/);

  // Once backend token is configured, a single click retries and delivers cleanly.
  telegram.sendResult = { status: 'sent' };
  bridge.touch('click');
  await waitFor(() => telegram.sendCalls.length === 2, 'retry sent');
  await waitFor(() => storage.parsed().pending.length === 0, 'message cleared after confirmed send');
  assert.equal(telegram.sendCalls[1].text, 'OK');
  app.dispose();
});

test('quick reply refuses to resend a message whose persisted reply is already unknown', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);
  await inbox.acceptUpdates([message(90, 'no duplicar')]);
  await inbox.setReply({ updateId: 90, text: 'OK', status: 'sending', updatedAt: 100 });

  const bridge = new FakeBridge();
  const telegram = new FakeTelegram();
  const app = new appModule.TelegramIntegrationApp(bridge, false, telegram, null, storage);
  await app.init();

  // After crash recovery, persisted "sending" becomes "unknown".
  bridge.touch('click');
  bridge.touch('scrollTop');
  await sleep(40);

  assert.equal(telegram.sendCalls.length, 0, 'quick reply must never resend an unknown delivery');
  assert.match(bridge.subtitle, /Delivery unknown - not resent/);
  assert.match(bridge.subtitle, /Dbl click: back/);

  // New incoming message during unknown state is surfaced visibly and reachable after double click.
  telegram.updates = [message(91, 'nuevo mensaje real')];
  await app.pollNow();
  await waitFor(() => storage.parsed().pending.length === 2, 'new message received');
  assert.match(bridge.subtitle, /\+1 new/);

  bridge.touch('doubleClick');
  await waitFor(() => bridge.mainText === 'no duplicar', 'returned to reading');
  assert.match(bridge.subtitle, /\(1\/2\)/);
  app.dispose();
});

test('status listener receives poll success and failure updates', async () => {
  const storage = new MemoryStorage();
  const bridge = new FakeBridge();
  const telegram = new FakeTelegram();
  const events = [];

  const app = new appModule.TelegramIntegrationApp(bridge, false, telegram, null, storage);
  app.setStatusListener((info) => events.push(info));
  await app.init();

  await waitFor(() => events.length >= 1, 'initial poll status reported');
  assert.equal(events[0].ok, true);
  assert.equal(events[0].pendingCount, 0);

  telegram.getUpdates = async () => { throw new Error('HTTP 401'); };
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    await app.pollNow();
  } finally {
    console.error = originalConsoleError;
  }

  const last = events[events.length - 1];
  assert.equal(last.ok, false);
  assert.match(last.error, /HTTP 401/);
  app.dispose();
});
