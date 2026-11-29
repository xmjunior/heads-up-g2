'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ts = require('typescript');

let clientModule;
let tempDirectory;

before(async () => {
  tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'heads-up-client-'));
  const sourcePath = path.join(__dirname, '..', 'src', 'telegramClient.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      isolatedModules: true,
    },
    fileName: sourcePath,
  }).outputText;

  const compiledPath = path.join(tempDirectory, 'telegramClient.mjs');
  fs.writeFileSync(compiledPath, output, 'utf8');
  clientModule = await import(pathToFileURL(compiledPath).href);
});

after(() => {
  if (tempDirectory) fs.rmSync(tempDirectory, { recursive: true, force: true });
});

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('getUpdates passes the durable offset and limit to the authenticated proxy', async () => {
  let captured;
  const client = new clientModule.TelegramClient(async (requestPath, init) => {
    captured = { requestPath, init };
    return jsonResponse({ ok: true, result: [{ update_id: 8 }] });
  });

  const updates = await client.getUpdates(7);

  assert.equal(captured.requestPath, '/api/telegram/getUpdates?offset=7&limit=5');
  assert.equal(captured.init.method, 'GET');
  assert.ok(captured.init.signal instanceof AbortSignal);
  assert.deepEqual(updates, [{ update_id: 8 }]);
});

test('getUpdates surfaces backend and invalid-response failures instead of silently returning []', async () => {
  const failing = new clientModule.TelegramClient(async () => jsonResponse({ ok: false }, 502));
  await assert.rejects(() => failing.getUpdates(1), /HTTP 502/);

  const invalid = new clientModule.TelegramClient(async () => jsonResponse({ ok: false, error: 'bad' }));
  await assert.rejects(() => invalid.getUpdates(1), /invalid response/);
});

test('successful send is reported as sent with the expected payload', async () => {
  let captured;
  const client = new clientModule.TelegramClient(async (requestPath, init) => {
    captured = { requestPath, init };
    return jsonResponse({ ok: true, result: { message_id: 1 } });
  });

  const outcome = await client.sendMessage(123, 'hola');

  assert.deepEqual(outcome, { status: 'sent' });
  assert.equal(captured.requestPath, '/api/telegram/sendMessage');
  assert.equal(captured.init.method, 'POST');
  assert.deepEqual(JSON.parse(captured.init.body), { chat_id: 123, text: 'hola' });
  assert.ok(captured.init.signal instanceof AbortSignal);
});

test('a definite Telegram rejection keeps the draft recoverable as failed', async () => {
  const rejected = new clientModule.TelegramClient(async () =>
    jsonResponse({ ok: false, description: 'message is too long' }, 400),
  );
  const rejectedOutcome = await rejected.sendMessage(1, 'x');
  assert.equal(rejectedOutcome.status, 'failed');
  assert.match(rejectedOutcome.error, /HTTP 400/);

  const apiRejected = new clientModule.TelegramClient(async () =>
    jsonResponse({ ok: false, description: 'Bad Request: chat not found' }),
  );
  const apiOutcome = await apiRejected.sendMessage(1, 'x');
  assert.equal(apiOutcome.status, 'failed');
  assert.match(apiOutcome.error, /chat not found/);
});

test('proxy 5xx/502/504 and network errors have an unknown outcome', async () => {
  for (const status of [500, 502, 504]) {
    const client = new clientModule.TelegramClient(async () => jsonResponse({ ok: false }, status));
    const outcome = await client.sendMessage(1, 'x');
    assert.equal(outcome.status, 'unknown', `HTTP ${status} must be unknown`);
  }

  const offline = new clientModule.TelegramClient(async () => {
    throw new TypeError('fetch failed');
  });
  const offlineOutcome = await offline.sendMessage(1, 'x');
  assert.equal(offlineOutcome.status, 'unknown');
  assert.match(offlineOutcome.error, /fetch failed/);

  const unreadable = new clientModule.TelegramClient(async () => new Response('not json', { status: 200 }));
  const unreadableOutcome = await unreadable.sendMessage(1, 'x');
  assert.equal(unreadableOutcome.status, 'unknown');
});

test('Telegram not configured (503) is a definite failure, not an unknown delivery', async () => {
  const client = new clientModule.TelegramClient(async () => jsonResponse({ ok: false }, 503));
  const outcome = await client.sendMessage(1, 'x');
  assert.equal(outcome.status, 'failed');
});

test('pre-flight missing backend access token is a definite failure, never unknown delivery', async () => {
  const namedError = new Error('Backend access token not configured');
  namedError.name = 'BackendConfigurationError';
  const clientA = new clientModule.TelegramClient(async () => {
    throw namedError;
  });
  const outcomeA = await clientA.sendMessage(1, 'OK');
  assert.equal(outcomeA.status, 'failed');
  assert.match(outcomeA.error, /Backend access token not configured/);

  const clientB = new clientModule.TelegramClient(async () => {
    throw new Error('Backend access token not configured');
  });
  const outcomeB = await clientB.sendMessage(1, 'OK');
  assert.equal(outcomeB.status, 'failed');
});

test('a send timeout with unknown outcome is reported as unknown, never as sent', async () => {
  const client = new clientModule.TelegramClient(
    () => new Promise(() => {}),
    { sendTimeoutMs: 20 },
  );

  const outcome = await client.sendMessage(1, 'x');
  assert.equal(outcome.status, 'unknown');
  assert.match(outcome.error, /timed out/i);
});

test('a polling timeout rejects so the single-flight poller can retry later', async () => {
  const client = new clientModule.TelegramClient(
    () => new Promise(() => {}),
    { pollTimeoutMs: 20 },
  );

  await assert.rejects(
    () => client.getUpdates(3),
    (err) => err instanceof Error && err.name === 'AbortError',
  );
});
