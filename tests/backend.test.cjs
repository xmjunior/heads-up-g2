'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const {
  createServer,
  startServer,
  loadConfig,
} = require('../server.cjs');

const TOKEN = 'test-access-token-0123456789abcdef';
const ALLOWED_ORIGIN = 'http://allowed.example';
const DENIED_ORIGIN = 'http://denied.example';

function makeConfig(overrides = {}) {
  return {
    accessToken: TOKEN,
    allowedOrigins: [ALLOWED_ORIGIN],
    telegramToken: 'test-telegram-token',
    groqKey: 'test-groq-key',
    telegramApiHost: '127.0.0.1',
    telegramApiPort: 1,
    telegramApiProtocol: 'http',
    groqApiHost: '127.0.0.1',
    groqApiPort: 1,
    groqApiProtocol: 'http',
    upstreamTimeoutMs: 2000,
    maxBodyBytes: 1024 * 1024,
    ...overrides,
  };
}

async function withServer(overrides, callback) {
  const server = createServer(makeConfig(overrides));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  try {
    return await callback({ server, port: address.port });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function request(port, path, options = {}) {
  const { method = 'GET', headers = {}, body } = options;

  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method, headers, agent: false },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, body: data });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function bearer(token = TOKEN) {
  return { Authorization: `Bearer ${token}` };
}

async function withMockUpstream(handler, callback) {
  const captured = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      captured.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      });
      handler(req, res, body);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    return await callback({ port: server.address().port, captured });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('health is public and does not leak backend configuration', async () => {
  await withServer({}, async ({ port }) => {
    const response = await request(port, '/api/health');
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.body), { ok: true });
    assert.equal(response.headers['access-control-allow-origin'], undefined);
  });
});

test('authorized requests reach the protected Telegram/Groq handlers', async () => {
  await withServer({}, async ({ port }) => {
    const groq = await request(port, '/api/groq/transcribe', {
      method: 'POST',
      headers: { ...bearer(), 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(groq.status, 400);
    assert.equal(JSON.parse(groq.body).error, 'No audio data provided');

    const telegram = await request(port, '/api/telegram/sendMessage', {
      method: 'POST',
      headers: { ...bearer(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: 1, text: 'hello' }),
    });
    assert.equal(telegram.status, 502);
    assert.equal(JSON.parse(telegram.body).error, 'Upstream network error');
  });
});

test('accepts the X-Access-Token header as well as Bearer', async () => {
  await withServer({}, async ({ port }) => {
    const response = await request(port, '/api/groq/transcribe', {
      method: 'POST',
      headers: { 'X-Access-Token': TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(response.status, 400);
    assert.equal(JSON.parse(response.body).error, 'No audio data provided');
  });
});

test('denies missing, wrong and malformed credentials without echoing them', async () => {
  await withServer({}, async ({ port }) => {
    const cases = [
      {},
      bearer('wrong-access-token-0123456789abcdef'),
      { Authorization: 'Bearer' },
      { Authorization: `Basic ${TOKEN}` },
    ];

    for (const headers of cases) {
      const response = await request(port, '/api/groq/transcribe', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(response.status, 401);
      assert.equal(JSON.parse(response.body).error, 'Unauthorized');
      assert.equal(response.body.includes(TOKEN), false);
    }
  });
});

test('protects Telegram updates and returns a network error instead of calling upstream', async () => {
  await withServer({}, async ({ port }) => {
    const response = await request(port, '/api/telegram/getUpdates?offset=0&limit=5', {
      headers: bearer(),
    });
    assert.equal(response.status, 502);
    assert.equal(JSON.parse(response.body).error, 'Upstream network error');
    assert.equal(response.body.includes('test-telegram-token'), false);
  });
});

test('returns a network error for Groq without leaking the API key', async () => {
  await withServer({}, async ({ port }) => {
    const response = await request(port, '/api/groq/transcribe', {
      method: 'POST',
      headers: { ...bearer(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: Buffer.from('RIFF').toString('base64') }),
    });
    assert.equal(response.status, 502);
    assert.equal(JSON.parse(response.body).error, 'Upstream network error');
    assert.equal(response.body.includes('test-groq-key'), false);
  });
});

test('proxies authorized Telegram getUpdates to the configured upstream', async () => {
  await withMockUpstream((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: [] }));
  }, async ({ port: upstreamPort, captured }) => {
    await withServer(
      { telegramApiPort: upstreamPort, telegramApiProtocol: 'http' },
      async ({ port }) => {
        const response = await request(port, '/api/telegram/getUpdates?offset=5&limit=2', {
          headers: bearer(),
        });

        assert.equal(response.status, 200);
        assert.deepEqual(JSON.parse(response.body), { ok: true, result: [] });
        assert.equal(captured.length, 1);
        assert.match(
          captured[0].url,
          /^\/bottest-telegram-token\/getUpdates\?offset=5&limit=2&timeout=10$/,
        );
      },
    );
  });
});

test('proxies an authorized Telegram sendMessage payload and drops unknown fields', async () => {
  await withMockUpstream((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: 7 } }));
  }, async ({ port: upstreamPort, captured }) => {
    await withServer(
      { telegramApiPort: upstreamPort, telegramApiProtocol: 'http' },
      async ({ port }) => {
        const response = await request(port, '/api/telegram/sendMessage', {
          method: 'POST',
          headers: { ...bearer(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: 123, text: 'hola', extra: 'drop-me' }),
        });

        assert.equal(response.status, 200);
        assert.deepEqual(
          JSON.parse(captured[0].body.toString('utf8')),
          { chat_id: 123, text: 'hola' },
        );
        assert.equal(captured[0].url, '/bottest-telegram-token/sendMessage');
      },
    );
  });
});

test('proxies Groq audio without corrupting the binary multipart payload', async () => {
  const audio = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff, 0x0a, 0x0d, 0x42]);

  await withMockUpstream((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('hola mundo');
  }, async ({ port: upstreamPort, captured }) => {
    await withServer(
      { groqApiPort: upstreamPort, groqApiProtocol: 'http' },
      async ({ port }) => {
        const response = await request(port, '/api/groq/transcribe', {
          method: 'POST',
          headers: { ...bearer(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ audio: audio.toString('base64') }),
        });

        assert.equal(response.status, 200);
        assert.equal(response.body, 'hola mundo');
        assert.equal(captured.length, 1);
        assert.equal(captured[0].headers.authorization, 'Bearer test-groq-key');
        assert.equal(captured[0].body.includes(audio), true);
        assert.equal(captured[0].body.includes(Buffer.from('whisper-large-v3')), true);
        assert.equal(captured[0].body.includes(Buffer.from('name="language"')), false, 'Whisper should detect Spanish/Portuguese automatically');
      },
    );
  });
});

test('allows configured CORS origins and rejects unknown ones', async () => {
  await withServer({}, async ({ port }) => {
    const preflight = await request(port, '/api/telegram/getUpdates', {
      method: 'OPTIONS',
      headers: {
        Origin: ALLOWED_ORIGIN,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], ALLOWED_ORIGIN);
    assert.match(preflight.headers['access-control-allow-headers'], /Authorization/);

    const allowed = await request(port, '/api/health', {
      headers: { Origin: ALLOWED_ORIGIN },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers['access-control-allow-origin'], ALLOWED_ORIGIN);

    const denied = await request(port, '/api/health', {
      headers: { Origin: DENIED_ORIGIN },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers['access-control-allow-origin'], undefined);

    const deniedPreflight = await request(port, '/api/telegram/getUpdates', {
      method: 'OPTIONS',
      headers: { Origin: DENIED_ORIGIN },
    });
    assert.equal(deniedPreflight.status, 403);
    assert.equal(deniedPreflight.headers['access-control-allow-origin'], undefined);
  });
});

test('can allow any origin explicitly while still requiring authentication', async () => {
  await withServer({ allowedOrigins: ['*'] }, async ({ port }) => {
    const unauthorized = await request(port, '/api/groq/transcribe', {
      method: 'POST',
      headers: { Origin: DENIED_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers['access-control-allow-origin'], '*');
  });
});

test('binds to loopback by default', async () => {
  await withServer({}, async ({ server }) => {
    assert.equal(server.address().address, '127.0.0.1');
  });

  const config = loadConfig({ BACKEND_ACCESS_TOKEN: TOKEN });
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 3000);
  assert.equal(config.telegramApiProtocol, 'https');
  assert.equal(config.groqApiProtocol, 'https');
  assert.equal(config.allowedOrigins.includes('http://localhost:5173'), true);
});

test('fails closed without a strong access token', async () => {
  assert.throws(
    () => loadConfig({}),
    /BACKEND_ACCESS_TOKEN is required/,
  );
  assert.throws(
    () => loadConfig({ BACKEND_ACCESS_TOKEN: 'short' }),
    /at least 16 characters/,
  );
  assert.throws(
    () => createServer({ accessToken: '' }),
    /BACKEND_ACCESS_TOKEN is required/,
  );

  await assert.rejects(
    () => startServer({ accessToken: 'short', host: '127.0.0.1', port: 0 }),
    /at least 16 characters/,
  );
});

test('startServer reports the bound loopback address', async () => {
  const server = await startServer(makeConfig({ host: '127.0.0.1', port: 0 }));
  try {
    const address = server.address();
    assert.equal(address.address, '127.0.0.1');
    assert.equal(typeof address.port, 'number');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('rejects malformed bodies and oversized requests', async () => {
  await withServer({ maxBodyBytes: 64 }, async ({ port }) => {
    const invalidJson = await request(port, '/api/telegram/sendMessage', {
      method: 'POST',
      headers: { ...bearer(), 'Content-Type': 'application/json' },
      body: '{not-json',
    });
    assert.equal(invalidJson.status, 400);
    assert.equal(JSON.parse(invalidJson.body).error, 'Invalid JSON body');

    const missingFields = await request(port, '/api/telegram/sendMessage', {
      method: 'POST',
      headers: { ...bearer(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: 1 }),
    });
    assert.equal(missingFields.status, 400);
    assert.equal(JSON.parse(missingFields.body).error, 'chat_id and text are required');

    const tooLarge = await request(port, '/api/telegram/sendMessage', {
      method: 'POST',
      headers: { ...bearer(), 'Content-Type': 'application/json' },
      body: 'x'.repeat(128),
    });
    assert.equal(tooLarge.status, 413);
    assert.equal(JSON.parse(tooLarge.body).error, 'Request body too large');
  });
});


test('Render PORT is honored unless BACKEND_PORT is explicitly set', () => {
  const common = { BACKEND_ACCESS_TOKEN: TOKEN };
  assert.equal(loadConfig({ ...common, PORT: '10000' }).port, 10000);
  assert.equal(loadConfig({ ...common, PORT: '10000', BACKEND_PORT: '3050' }).port, 3050);
});
