'use strict';

const http = require('http');
const https = require('https');
const crypto = require('crypto');

const DEFAULT_PORT = 3000;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_UPSTREAM_BYTES = 10 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 25000;

// Browser origins commonly used by local dev and phone WebViews. The Even
// WebView origin can differ per platform; add it to ALLOWED_ORIGINS when known.
const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'https://appassets.androidplatform.net',
  'capacitor://localhost',
  'ionic://localhost',
  'https://hub.evenrealities.com',
  'https://evenhub.evenrealities.com',
  'null',
];

function parsePort(value, fallback) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) return fallback;
  return parsed;
}

function parsePositiveInt(value, fallback) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function parseProtocol(value, fallback = 'https') {
  return value === 'http' || value === 'https' ? value : fallback;
}

function parseOriginList(value) {
  if (value === undefined) return DEFAULT_ALLOWED_ORIGINS.slice();
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function loadConfig(env = process.env) {
  const accessToken = String(env.BACKEND_ACCESS_TOKEN || '').trim();

  if (!accessToken) {
    throw new Error('BACKEND_ACCESS_TOKEN is required; refusing to start unauthenticated');
  }
  if (accessToken.length < 16) {
    throw new Error('BACKEND_ACCESS_TOKEN must be at least 16 characters');
  }

  const allowedOrigins = parseOriginList(env.ALLOWED_ORIGINS);

  return {
    accessToken,
    allowedOrigins: allowedOrigins.length > 0 ? allowedOrigins : DEFAULT_ALLOWED_ORIGINS.slice(),
    host: env.BACKEND_HOST || DEFAULT_HOST,
    port: parsePort(env.BACKEND_PORT ?? env.PORT, DEFAULT_PORT),
    telegramToken: String(env.TELEGRAM_BOT_TOKEN || '').trim(),
    groqKey: String(env.GROQ_API_KEY || '').trim(),
    telegramApiHost: env.TELEGRAM_API_HOST || 'api.telegram.org',
    telegramApiPort: parsePort(env.TELEGRAM_API_PORT, 443),
    telegramApiProtocol: parseProtocol(env.TELEGRAM_API_PROTOCOL),
    groqApiHost: env.GROQ_API_HOST || 'api.groq.com',
    groqApiPort: parsePort(env.GROQ_API_PORT, 443),
    groqApiProtocol: parseProtocol(env.GROQ_API_PROTOCOL),
    maxBodyBytes: parsePositiveInt(env.MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES),
    upstreamTimeoutMs: parsePositiveInt(env.UPSTREAM_TIMEOUT_MS, UPSTREAM_TIMEOUT_MS),
  };
}

function sendJson(res, status, payload) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function applySecurityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function applyCors(req, res, allowedOrigins) {
  const origin = req.headers.origin;

  res.setHeader('Vary', 'Origin');

  if (!origin) return true;

  if (allowedOrigins.includes('*')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    return false;
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Access-Token');
  res.setHeader('Access-Control-Max-Age', '600');
  return true;
}

function getProvidedToken(req) {
  const authorization = req.headers.authorization;
  if (typeof authorization === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match) return match[1].trim();
  }

  const headerToken = req.headers['x-access-token'];
  return typeof headerToken === 'string' ? headerToken.trim() : '';
}

function isAuthorized(req, accessToken) {
  const provided = getProvidedToken(req);
  if (!provided) return false;

  const providedBuffer = Buffer.from(provided, 'utf8');
  const expectedBuffer = Buffer.from(accessToken, 'utf8');

  if (providedBuffer.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

function readBody(req, res, maxBodyBytes, callback) {
  const chunks = [];
  let size = 0;
  let finished = false;

  req.on('data', (chunk) => {
    if (finished) return;

    size += chunk.length;
    if (size > maxBodyBytes) {
      finished = true;
      sendJson(res, 413, { ok: false, error: 'Request body too large' });
      req.resume();
      return;
    }

    chunks.push(chunk);
  });

  req.on('end', () => {
    if (finished) return;
    finished = true;
    callback(Buffer.concat(chunks));
  });

  req.on('error', () => {
    if (finished) return;
    finished = true;
    sendJson(res, 400, { ok: false, error: 'Request body error' });
  });
}

function proxyUpstream(options, res) {
  const {
    protocol = 'https',
    body,
    timeoutMs,
    ...requestOptions
  } = options;

  const transport = protocol === 'http' ? http : https;
  let settled = false;

  const finishWithError = (status, message) => {
    if (settled) return;
    settled = true;
    sendJson(res, status, { ok: false, error: message });
  };

  const upstreamReq = transport.request(requestOptions, (upstreamRes) => {
    let data = '';
    let size = 0;

    upstreamRes.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_UPSTREAM_BYTES) {
        upstreamRes.destroy(new Error('Upstream response too large'));
        finishWithError(502, 'Upstream response error');
        return;
      }
      data += chunk;
    });

    upstreamRes.on('end', () => {
      if (settled) return;
      settled = true;
      if (res.headersSent || res.writableEnded) return;

      res.writeHead(upstreamRes.statusCode || 502, {
        'Content-Type': upstreamRes.headers['content-type'] || 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(data),
        'Cache-Control': 'no-store',
      });
      res.end(data);
    });

    upstreamRes.on('error', () => {
      finishWithError(502, 'Upstream response error');
    });
  });

  upstreamReq.setTimeout(timeoutMs || UPSTREAM_TIMEOUT_MS, () => {
    upstreamReq.destroy(new Error('Upstream timeout'));
  });

  upstreamReq.on('error', (err) => {
    if (err.message === 'Upstream timeout') {
      finishWithError(504, 'Upstream timeout');
    } else {
      finishWithError(502, 'Upstream network error');
    }
  });

  if (body) {
    upstreamReq.write(body);
  }
  upstreamReq.end();
}

function createServer(config = loadConfig()) {
  const accessToken = String(config.accessToken || '').trim();
  if (!accessToken) {
    throw new Error('BACKEND_ACCESS_TOKEN is required; refusing to start unauthenticated');
  }
  if (accessToken.length < 16) {
    throw new Error('BACKEND_ACCESS_TOKEN must be at least 16 characters');
  }

  const allowedOrigins = Array.isArray(config.allowedOrigins) && config.allowedOrigins.length > 0
    ? config.allowedOrigins
    : DEFAULT_ALLOWED_ORIGINS.slice();
  const telegramToken = String(config.telegramToken || '').trim();
  const groqKey = String(config.groqKey || '').trim();
  const telegramApiHost = config.telegramApiHost || 'api.telegram.org';
  const telegramApiPort = parsePort(config.telegramApiPort, 443);
  const telegramApiProtocol = parseProtocol(config.telegramApiProtocol);
  const groqApiHost = config.groqApiHost || 'api.groq.com';
  const groqApiPort = parsePort(config.groqApiPort, 443);
  const groqApiProtocol = parseProtocol(config.groqApiProtocol);
  const maxBodyBytes = parsePositiveInt(config.maxBodyBytes, DEFAULT_MAX_BODY_BYTES);
  const upstreamTimeoutMs = parsePositiveInt(config.upstreamTimeoutMs, UPSTREAM_TIMEOUT_MS);

  return http.createServer((req, res) => {
    applySecurityHeaders(res);

    const requestUrl = new URL(req.url, 'http://127.0.0.1');
    const pathname = requestUrl.pathname;

    if (!applyCors(req, res, allowedOrigins)) {
      sendJson(res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (pathname === '/api/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    const protectedPath = pathname.startsWith('/api/telegram/') || pathname.startsWith('/api/groq/');
    if (!protectedPath) {
      sendJson(res, 404, { ok: false, error: 'Not found' });
      return;
    }

    if (!isAuthorized(req, accessToken)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    if (pathname === '/api/telegram/getUpdates' && req.method === 'GET') {
      if (!telegramToken) {
        sendJson(res, 503, { ok: false, error: 'Telegram not configured' });
        return;
      }

      const rawOffset = requestUrl.searchParams.get('offset') || '0';
      const rawLimit = requestUrl.searchParams.get('limit') || '5';
      const offset = /^\d{1,20}$/.test(rawOffset) ? rawOffset : '0';
      const limit = /^\d{1,3}$/.test(rawLimit)
        ? String(Math.min(Math.max(Number(rawLimit), 1), 100))
        : '5';

      proxyUpstream({
        protocol: telegramApiProtocol,
        hostname: telegramApiHost,
        port: telegramApiPort,
        path: `/bot${encodeURIComponent(telegramToken)}/getUpdates?offset=${offset}&limit=${limit}&timeout=10`,
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        timeoutMs: upstreamTimeoutMs,
      }, res);
      return;
    }

    if (pathname === '/api/telegram/sendMessage' && req.method === 'POST') {
      if (!telegramToken) {
        sendJson(res, 503, { ok: false, error: 'Telegram not configured' });
        return;
      }

      readBody(req, res, maxBodyBytes, (buffer) => {
        let parsed;
        try {
          parsed = JSON.parse(buffer.toString('utf8'));
        } catch {
          sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
          return;
        }

        const chatId = parsed && parsed.chat_id;
        const text = parsed && parsed.text;
        const validChatId = typeof chatId === 'number' || typeof chatId === 'string';
        if (!validChatId || typeof text !== 'string' || text.trim().length === 0) {
          sendJson(res, 400, { ok: false, error: 'chat_id and text are required' });
          return;
        }

        const payload = JSON.stringify({ chat_id: chatId, text });

        proxyUpstream({
          protocol: telegramApiProtocol,
          hostname: telegramApiHost,
          port: telegramApiPort,
          path: `/bot${encodeURIComponent(telegramToken)}/sendMessage`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
          },
          body: payload,
          timeoutMs: upstreamTimeoutMs,
        }, res);
      });
      return;
    }

    if (pathname === '/api/groq/transcribe' && req.method === 'POST') {
      if (!groqKey) {
        sendJson(res, 503, { ok: false, error: 'Groq not configured' });
        return;
      }

      readBody(req, res, maxBodyBytes, (buffer) => {
        let parsed;
        try {
          parsed = JSON.parse(buffer.toString('utf8'));
        } catch {
          sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
          return;
        }

        const audioBase64 = parsed && parsed.audio;
        if (typeof audioBase64 !== 'string' || audioBase64.length === 0) {
          sendJson(res, 400, { ok: false, error: 'No audio data provided' });
          return;
        }
        if (!/^[A-Za-z0-9+/=\s]+$/.test(audioBase64)) {
          sendJson(res, 400, { ok: false, error: 'Invalid audio data' });
          return;
        }

        const audioBytes = Buffer.from(audioBase64, 'base64');
        if (audioBytes.length === 0) {
          sendJson(res, 400, { ok: false, error: 'Invalid audio data' });
          return;
        }
        if (audioBytes.length > MAX_UPSTREAM_BYTES) {
          sendJson(res, 413, { ok: false, error: 'Audio data too large' });
          return;
        }

        const boundary = '----FormBoundary' + Date.now().toString(16);
        const formParts = [
          `--${boundary}`,
          'Content-Disposition: form-data; name="file"; filename="audio.wav"',
          'Content-Type: audio/wav',
          '',
          audioBytes.toString('binary'),
          `--${boundary}`,
          'Content-Disposition: form-data; name="model"',
          '',
          'whisper-large-v3',
          `--${boundary}`,
          `--${boundary}`,
          'Content-Disposition: form-data; name="response_format"',
          '',
          'text',
          `--${boundary}--`,
        ];
        const formBody = Buffer.from(formParts.join('\r\n'), 'binary');

        proxyUpstream({
          protocol: groqApiProtocol,
          hostname: groqApiHost,
          port: groqApiPort,
          path: '/openai/v1/audio/transcriptions',
          method: 'POST',
          headers: {
            Authorization: `Bearer ${groqKey}`,
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': formBody.length,
          },
          body: formBody,
          timeoutMs: upstreamTimeoutMs,
        }, res);
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });
}

async function startServer(config = loadConfig()) {
  const server = createServer(config);
  const host = config.host || DEFAULT_HOST;
  const port = parsePort(config.port, DEFAULT_PORT);

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  return server;
}

if (require.main === module) {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(`Backend startup refused: ${err.message}`);
    process.exit(1);
  }

  startServer(config)
    .then((server) => {
      const address = server.address();
      console.log(`Backend proxy listening on http://${address.address}:${address.port}`);
      console.log('Access token: configured');
      console.log(`Telegram: ${config.telegramToken ? 'configured' : 'not configured'}`);
      console.log(`Groq: ${config.groqKey ? 'configured' : 'not configured'}`);
      console.log(`Allowed origins: ${config.allowedOrigins.join(', ')}`);
    })
    .catch((err) => {
      console.error(`Backend failed to start: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  createServer,
  startServer,
  loadConfig,
  DEFAULT_ALLOWED_ORIGINS,
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_MAX_BODY_BYTES,
};
