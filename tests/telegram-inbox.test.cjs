'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ts = require('typescript');

let inboxModule;
let tempDirectory;

function compileModule(sourcePath, outPath) {
  const source = fs.readFileSync(sourcePath, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      isolatedModules: true,
    },
    fileName: sourcePath,
  }).outputText;
  fs.writeFileSync(outPath, output, 'utf8');
}

before(async () => {
  tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'heads-up-inbox-'));
  const outPath = path.join(tempDirectory, 'telegramInbox.mjs');
  compileModule(path.join(__dirname, '..', 'src', 'telegramInbox.ts'), outPath);
  inboxModule = await import(pathToFileURL(outPath).href);
});

after(() => {
  if (tempDirectory) fs.rmSync(tempDirectory, { recursive: true, force: true });
});

class MemoryStorage {
  constructor(initial = {}) {
    this.data = new Map(Object.entries(initial));
    this.failWrites = false;
    this.writes = 0;
  }

  async get(key) {
    return this.data.has(key) ? this.data.get(key) : null;
  }

  async set(key, value) {
    if (this.failWrites) throw new Error('simulated storage failure');
    this.data.set(key, value);
    this.writes += 1;
  }

  raw() {
    return this.data.get(inboxModule.STATE_KEY);
  }

  parsed() {
    const raw = this.raw();
    return raw ? JSON.parse(raw) : null;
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

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('consecutive out-of-order messages are stored sorted and offset advances once', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);

  const result = await inbox.acceptUpdates([message(3), message(1), message(2)]);

  assert.deepEqual(result.accepted.map((item) => item.update_id), [1, 2, 3]);
  assert.equal(result.persisted, true);
  assert.equal(result.offset, 4);
  assert.deepEqual(inbox.pending.map((item) => item.update_id), [1, 2, 3]);
  assert.equal(inbox.offset, 4);

  const persisted = new inboxModule.TelegramInbox(storage);
  await persisted.load();
  assert.deepEqual(persisted.pending.map((item) => item.update_id), [1, 2, 3]);
  assert.equal(persisted.offset, 4);
});

test('duplicates in a batch and already-persisted update ids are ignored', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);

  await inbox.acceptUpdates([message(1), message(1), message(2)]);
  assert.deepEqual(inbox.pending.map((item) => item.update_id), [1, 2]);

  const duplicate = await inbox.acceptUpdates([message(1), message(2)]);
  assert.deepEqual(duplicate.accepted, []);
  assert.equal(duplicate.persisted, false);
  assert.equal(duplicate.offset, 3);
  assert.deepEqual(inbox.pending.map((item) => item.update_id), [1, 2]);
});

test('the offset is never advanced when the durable write fails', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);
  storage.failWrites = true;

  await assert.rejects(
    () => inbox.acceptUpdates([message(10)]),
    (err) => err instanceof inboxModule.InboxStorageError,
  );

  assert.equal(inbox.offset, 0);
  assert.deepEqual(inbox.pending, []);
  assert.equal(storage.raw(), undefined);

  storage.failWrites = false;
  const retry = await inbox.acceptUpdates([message(10)]);
  assert.deepEqual(retry.accepted.map((item) => item.update_id), [10]);
  assert.equal(inbox.offset, 11);
});

test('unsupported Telegram update types are ignored while the offset still advances durably', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);

  const result = await inbox.acceptUpdates([
    { update_id: 20, edited_message: { message_id: 1, chat: { id: 5, type: 'private' } } },
    { update_id: 21, callback_query: { id: 'cb-1' } },
    { update_id: 22, channel_post: { message_id: 9 } },
    message(23),
    { update_id: 24, message: { message_id: 'bad', chat: { id: 5, type: 'private' } } },
  ]);

  assert.deepEqual(result.accepted.map((item) => item.update_id), [23]);
  assert.equal(result.ignored, 4);
  assert.equal(result.offset, 25);
  assert.deepEqual(inbox.pending.map((item) => item.update_id), [23]);

  const reloaded = new inboxModule.TelegramInbox(storage);
  await reloaded.load();
  assert.equal(reloaded.offset, 25);
  assert.deepEqual(reloaded.pending.map((item) => item.update_id), [23]);
});

test('an unsupported-only batch persists the offset without creating pending messages', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);

  const result = await inbox.acceptUpdates([{ update_id: 41, callback_query: { id: 'x' } }]);

  assert.deepEqual(result.accepted, []);
  assert.equal(result.ignored, 1);
  assert.equal(result.persisted, true);
  assert.equal(inbox.offset, 42);
  assert.deepEqual(inbox.pending, []);
});

test('pending reads and drafts survive a simulated restart, and sending becomes unknown after a crash', async () => {
  const storage = new MemoryStorage();
  const first = new inboxModule.TelegramInbox(storage);
  await first.acceptUpdates([message(50), message(51)]);

  await first.removePending(50);
  await first.setReply({
    updateId: 51,
    text: 'borrador pendiente',
    status: 'sending',
    updatedAt: 123,
  });

  const restarted = new inboxModule.TelegramInbox(storage);
  await restarted.load();

  assert.deepEqual(restarted.pending.map((item) => item.update_id), [51]);
  assert.equal(restarted.offset, 52);
  assert.equal(restarted.reply.status, 'unknown');
  assert.equal(restarted.reply.text, 'borrador pendiente');
});

test('navigation/read operations persist removals before reporting success', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);
  await inbox.acceptUpdates([message(60), message(61)]);

  const removed = await inbox.removePending(60);
  assert.equal(removed, true);

  const navigated = new inboxModule.TelegramInbox(storage);
  await navigated.load();
  assert.deepEqual(navigated.pending.map((item) => item.update_id), [61]);

  storage.failWrites = true;
  await assert.rejects(
    () => navigated.removePending(61),
    (err) => err instanceof inboxModule.InboxStorageError,
  );
  assert.deepEqual(navigated.pending.map((item) => item.update_id), [61]);
});

test('the persisted payload contains only non-secret inbox fields', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);
  await inbox.acceptUpdates([message(70, 'hola')]);

  const raw = storage.raw();
  assert.equal(/access[_-]?token|bearer|telegram[_-]?token|groq[_-]?key|authorization/i.test(raw), false);

  const parsed = storage.parsed();
  assert.deepEqual(Object.keys(parsed).sort(), ['offset', 'pending', 'reply', 'version']);
  assert.deepEqual(Object.keys(parsed.pending[0]).sort(), ['message', 'update_id']);
  assert.deepEqual(
    Object.keys(parsed.pending[0].message).sort(),
    ['chat', 'date', 'from', 'message_id', 'text'],
  );
});

test('corrupt or incompatible persisted state falls back to an empty inbox', async () => {
  const storage = new MemoryStorage({
    [inboxModule.STATE_KEY]: '{"version":99,"offset":5,"pending":"nope"}',
  });
  const inbox = new inboxModule.TelegramInbox(storage);
  await inbox.load();

  assert.equal(inbox.offset, 0);
  assert.deepEqual(inbox.pending, []);
  assert.equal(inbox.reply, null);
});

test('single-flight polling does not overlap slow requests', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);
  const gate = deferred();
  let calls = 0;

  const poller = new inboxModule.TelegramPoller(
    inbox,
    async () => {
      calls += 1;
      if (calls === 1) return gate.promise;
      return [];
    },
    { onError: (err) => { throw err; } },
  );

  const first = poller.pollOnce();
  const second = poller.pollOnce();

  assert.equal(first, second);
  assert.equal(calls, 1);
  assert.equal(poller.isPolling, true);

  gate.resolve([message(80)]);
  await first;

  assert.equal(calls, 1);
  assert.equal(poller.isPolling, false);
  assert.deepEqual(inbox.pending.map((item) => item.update_id), [80]);
  assert.equal(inbox.offset, 81);

  await poller.pollOnce();
  assert.equal(calls, 2);
});

test('a network polling failure keeps the offset and pending queue intact', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);
  const errors = [];
  let calls = 0;

  const poller = new inboxModule.TelegramPoller(
    inbox,
    async () => {
      calls += 1;
      if (calls === 1) throw new Error('offline');
      return [message(90)];
    },
    { onError: (err) => errors.push(err) },
  );

  await poller.pollOnce();
  assert.equal(errors.length, 1);
  assert.equal(inbox.offset, 0);
  assert.deepEqual(inbox.pending, []);
  assert.equal(poller.isPolling, false);

  await poller.pollOnce();
  assert.deepEqual(inbox.pending.map((item) => item.update_id), [90]);
  assert.equal(inbox.offset, 91);
});

test('a storage failure during polling is reported and retried from the same offset', async () => {
  const storage = new MemoryStorage();
  const inbox = new inboxModule.TelegramInbox(storage);
  const errors = [];
  let calls = 0;

  const poller = new inboxModule.TelegramPoller(
    inbox,
    async () => {
      calls += 1;
      return [message(100)];
    },
    { onError: (err) => errors.push(err) },
  );

  storage.failWrites = true;
  await poller.pollOnce();
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof inboxModule.InboxStorageError);
  assert.equal(inbox.offset, 0);
  assert.deepEqual(inbox.pending, []);

  storage.failWrites = false;
  await poller.pollOnce();
  assert.equal(calls, 2);
  assert.deepEqual(inbox.pending.map((item) => item.update_id), [100]);
  assert.equal(inbox.offset, 101);
});


test('negative Telegram group chat IDs are retained for replies', async () => {
  const update = {
    update_id: 140,
    message: {
      message_id: 1400,
      chat: { id: -1001234567890, type: 'supergroup' },
      text: 'group test',
      date: 1700000000,
    },
  };
  const result = inboxModule.normalizeMessageUpdate(update);
  assert.ok(result);
  assert.equal(result.message.chat.id, -1001234567890);
});
