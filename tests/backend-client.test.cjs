'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ts = require('typescript');

let moduleUnderTest;
let tempDirectory;

function resetRuntime() {
  globalThis.window = {};
  globalThis.window.__HEADS_UP_CONFIG__ = undefined;
  moduleUnderTest.configureHeadsUp({ accessToken: '' });
  globalThis.window.__HEADS_UP_CONFIG__ = undefined;
  delete globalThis.fetch;
}

before(async () => {
  tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'heads-up-backend-client-'));
  const sourcePath = path.join(__dirname, '..', 'src', 'backend.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      isolatedModules: true,
    },
    fileName: sourcePath,
  }).outputText;

  const compiledPath = path.join(tempDirectory, 'backend.mjs');
  fs.writeFileSync(compiledPath, compiled, 'utf8');

  globalThis.window = {};
  moduleUnderTest = await import(pathToFileURL(compiledPath).href);
});

after(() => {
  delete globalThis.window;
  delete globalThis.fetch;
  if (tempDirectory) fs.rmSync(tempDirectory, { recursive: true, force: true });
});

test('uses the safe loopback backend by default and has no credential', () => {
  resetRuntime();
  assert.equal(moduleUnderTest.getBackendUrl(), 'http://127.0.0.1:3000');
  assert.equal(moduleUnderTest.getAccessToken(), null);
  assert.equal(moduleUnderTest.isBackendConfigured(), false);
});

test('reads a runtime-injected HTTPS backend URL and token', () => {
  resetRuntime();
  globalThis.window.__HEADS_UP_CONFIG__ = {
    backendUrl: 'https://runtime.example/',
    accessToken: 'runtime-access-token',
  };

  assert.equal(moduleUnderTest.getBackendUrl(), 'https://runtime.example');
  assert.equal(moduleUnderTest.getAccessToken(), 'runtime-access-token');
  assert.equal(moduleUnderTest.isBackendConfigured(), true);
});

test('configureHeadsUp sets and clears the runtime credential', () => {
  resetRuntime();
  moduleUnderTest.configureHeadsUp({
    backendUrl: 'https://configured.example/',
    accessToken: 'configured-access-token',
  });

  assert.equal(moduleUnderTest.getBackendUrl(), 'https://configured.example');
  assert.equal(moduleUnderTest.getAccessToken(), 'configured-access-token');

  moduleUnderTest.configureHeadsUp({ accessToken: '' });
  assert.equal(moduleUnderTest.getAccessToken(), null);
  assert.equal(moduleUnderTest.isBackendConfigured(), false);
});

test('refuses to call fetch without a credential', async () => {
  resetRuntime();
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return new Response('{}');
  };

  await assert.rejects(
    () => moduleUnderTest.backendFetch('/api/health'),
    /Backend access token not configured/,
  );
  assert.equal(called, false);
});

test('attaches the bearer token and keeps the configured HTTPS URL', async () => {
  resetRuntime();
  moduleUnderTest.configureHeadsUp({
    backendUrl: 'https://backend.example/',
    accessToken: 'secret-access-token',
  });

  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return new Response('{}', { status: 200 });
  };

  const response = await moduleUnderTest.backendFetch(
    '/api/telegram/getUpdates?offset=7&limit=5',
    { method: 'GET' },
  );

  assert.equal(response.status, 200);
  assert.equal(captured.url, 'https://backend.example/api/telegram/getUpdates?offset=7&limit=5');

  const headers = new Headers(captured.init.headers);
  assert.equal(headers.get('Authorization'), 'Bearer secret-access-token');
  assert.equal(headers.get('Content-Type'), null);
});

test('adds JSON content type for request bodies', async () => {
  resetRuntime();
  moduleUnderTest.configureHeadsUp({
    backendUrl: 'https://backend.example',
    accessToken: 'secret-access-token',
  });

  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return new Response('{}', { status: 200 });
  };

  await moduleUnderTest.backendFetch('api/telegram/sendMessage', {
    method: 'POST',
    body: JSON.stringify({ chat_id: 1, text: 'hello' }),
  });

  assert.equal(captured.url, 'https://backend.example/api/telegram/sendMessage');
  assert.equal(new Headers(captured.init.headers).get('Content-Type'), 'application/json');
});

test('propagates network errors instead of pretending success', async () => {
  resetRuntime();
  moduleUnderTest.configureHeadsUp({ accessToken: 'secret-access-token' });
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };

  await assert.rejects(
    () => moduleUnderTest.backendFetch('/api/groq/transcribe', { method: 'POST', body: '{}' }),
    /fetch failed/,
  );
});
