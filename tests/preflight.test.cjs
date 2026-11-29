'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { runPreflight } = require('../scripts/preflight.cjs');

const VALID_ACCESS_TOKEN = 'test-access-token-' + '0'.repeat(16);
const VALID_BOT_TOKEN = ['1234567890', 'T'.repeat(25)].join(':');

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g2-preflight-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

async function withHttpServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await fn(server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('backend preflight fails when mandatory tokens are missing or invalid and never leaks secrets', async () => {
  await withTempDir(async (dir) => {
    const missing = await runPreflight({
      rootDir: dir,
      mode: 'backend',
      envFile: path.join(dir, '.env'),
      env: {},
      noNetwork: true,
      backendPort: 59991,
    });
    assert.equal(missing.ok, false);
    assert.ok(missing.checks.some((c) => c.id === 'backend_access_token' && c.status === 'FAIL'));
    assert.ok(missing.checks.some((c) => c.id === 'telegram_bot_token' && c.status === 'FAIL'));

    // Same value for both tokens must fail
    const envPath = path.join(dir, '.env');
    fs.writeFileSync(
      envPath,
      `BACKEND_ACCESS_TOKEN=${VALID_BOT_TOKEN}\nTELEGRAM_BOT_TOKEN=${VALID_BOT_TOKEN}\n`,
      'utf8',
    );
    const sameToken = await runPreflight({
      rootDir: dir,
      mode: 'backend',
      envFile: envPath,
      env: {},
      noNetwork: true,
      backendPort: 59991,
    });
    assert.equal(sameToken.ok, false);
    assert.ok(sameToken.checks.some((c) => c.id === 'token_separation' && c.status === 'FAIL'));
    const serialized = JSON.stringify(sameToken);
    assert.equal(serialized.includes(VALID_BOT_TOKEN), false, 'preflight must never echo tokens');
  });
});

test('backend preflight passes with valid config and free port, and detects occupied backend port', async () => {
  await withTempDir(async (dir) => {
    const envPath = path.join(dir, '.env');
    fs.writeFileSync(
      envPath,
      `BACKEND_ACCESS_TOKEN=${VALID_ACCESS_TOKEN}\nTELEGRAM_BOT_TOKEN=${VALID_BOT_TOKEN}\nGROQ_API_KEY=\n`,
      'utf8',
    );

    await withHttpServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      } else {
        res.writeHead(404);
        res.end();
      }
    }, async (busyPort) => {
      const busy = await runPreflight({
        rootDir: dir,
        mode: 'backend',
        envFile: envPath,
        env: {},
        noNetwork: true,
        backendPort: busyPort,
      });
      assert.equal(busy.ok, false);
      assert.ok(busy.checks.some((c) => c.id === 'port_backend' && c.status === 'FAIL'));
    });

    const free = await runPreflight({
      rootDir: dir,
      mode: 'backend',
      envFile: envPath,
      env: {},
      noNetwork: true,
      backendPort: 59992,
    });
    assert.equal(free.ok, true);
    assert.equal(JSON.stringify(free).includes(VALID_ACCESS_TOKEN), false);
    assert.equal(JSON.stringify(free).includes(VALID_BOT_TOKEN), false);
  });
});

test('preflight validates Telegram getMe and detects active webhook conflicts', async () => {
  await withTempDir(async (dir) => {
    const envPath = path.join(dir, '.env');
    fs.writeFileSync(
      envPath,
      `BACKEND_ACCESS_TOKEN=${VALID_ACCESS_TOKEN}\nTELEGRAM_BOT_TOKEN=${VALID_BOT_TOKEN}\n`,
      'utf8',
    );

    await withHttpServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url.endsWith('/getMe')) {
        res.end(JSON.stringify({ ok: true, result: { id: 42, username: 'TestG2Bot' } }));
      } else if (req.url.endsWith('/getWebhookInfo')) {
        res.end(JSON.stringify({ ok: true, result: { url: 'https://conflict.example/hook', pending_update_count: 2 } }));
      } else {
        res.end(JSON.stringify({ ok: false }));
      }
    }, async (mockApiPort) => {
      const result = await runPreflight({
        rootDir: dir,
        mode: 'backend',
        envFile: envPath,
        env: {},
        noNetwork: false,
        backendPort: 59993,
        telegramApiBase: `http://127.0.0.1:${mockApiPort}`,
      });
      assert.equal(result.ok, false);
      assert.ok(result.checks.some((c) => c.id === 'telegram_getme' && c.status === 'PASS' && /@TestG2Bot/.test(c.message)));
      assert.ok(result.checks.some((c) => c.id === 'telegram_webhook' && c.status === 'FAIL'));
      assert.equal(JSON.stringify(result).includes(VALID_BOT_TOKEN), false);
    });
  });
});
