'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');

const TELEGRAM_TOKEN_RE = /^\d+:[A-Za-z0-9_-]{20,}$/;

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, 'utf8');
  const values = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    values[key] = val;
  }
  return values;
}

function parsePort(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : fallback;
}

function checkPortOpen(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const done = (open) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function httpGetText(urlStr, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      resolve({ ok: false, error: err.message });
      return;
    }
    const lib = parsed.protocol === 'http:' ? http : https;
    const req = lib.get(parsed, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (body.length < 16384) body += chunk;
      });
      res.on('end', () => resolve({ ok: true, status: res.statusCode, body }));
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: 'timeout' });
    });
    req.on('error', (err) => resolve({ ok: false, error: err.message }));
  });
}

function addCheck(checks, status, id, message) {
  checks.push({ status, id, message });
}

async function runPreflight(options = {}) {
  const rootDir = options.rootDir || path.resolve(__dirname, '..');
  const mode = options.mode || 'all'; // 'all' | 'backend' | 'sim'
  const envFile = options.envFile || path.join(rootDir, '.env');
  const noNetwork = Boolean(options.noNetwork);
  const requireLocalBackend = Boolean(options.requireLocalBackend);
  const baseEnv = options.env || process.env;
  const host = options.host || '127.0.0.1';

  const checks = [];

  // 1. Node.js runtime check
  const majorNode = Number(String(process.versions.node || '0').split('.')[0]);
  if (majorNode >= 22) {
    addCheck(checks, 'PASS', 'node', `Node.js v${process.versions.node} (>= 22 supported)`);
  } else {
    addCheck(checks, 'WARN', 'node', `Node.js v${process.versions.node} detected; Node 22+ is recommended for --env-file-if-exists`);
  }

  // 2. Load configuration (.env + environment overrides, never exposing secret values)
  const fileEnv = parseEnvFile(envFile);
  const hasEnvFile = fileEnv !== null;
  const effectiveEnv = { ...(fileEnv || {}), ...baseEnv };

  const accessToken = String(effectiveEnv.BACKEND_ACCESS_TOKEN || '').trim();
  const telegramToken = String(effectiveEnv.TELEGRAM_BOT_TOKEN || '').trim();
  const groqKey = String(effectiveEnv.GROQ_API_KEY || '').trim();
  const backendPort = parsePort(
    options.backendPort ?? effectiveEnv.BACKEND_PORT ?? effectiveEnv.PORT,
    3000,
  );
  const vitePort = parsePort(options.vitePort, 5173);
  const simPort = parsePort(options.simPort, 9898);

  const requireEnv = mode === 'backend' || mode === 'all' || requireLocalBackend || hasEnvFile;

  if (!hasEnvFile && !accessToken && !telegramToken) {
    if (mode === 'sim' && !requireLocalBackend) {
      addCheck(
        checks,
        'WARN',
        'env_file',
        '.env not found (optional if connecting to remote HTTPS backend; required for local npm run backend)',
      );
    } else {
      addCheck(checks, 'FAIL', 'env_file', 'Missing .env file and required environment variables (copy .env.example to .env)');
    }
  } else {
    addCheck(
      checks,
      'PASS',
      'env_file',
      hasEnvFile ? '.env file present' : 'Configuration provided via process environment',
    );
  }

  if (requireEnv) {
    if (!accessToken) {
      addCheck(checks, 'FAIL', 'backend_access_token', 'BACKEND_ACCESS_TOKEN is missing');
    } else if (accessToken.length < 16) {
      addCheck(checks, 'FAIL', 'backend_access_token', 'BACKEND_ACCESS_TOKEN must be at least 16 characters');
    } else {
      addCheck(checks, 'PASS', 'backend_access_token', `BACKEND_ACCESS_TOKEN configured (length ${accessToken.length})`);
    }

    if (!telegramToken) {
      addCheck(checks, 'FAIL', 'telegram_bot_token', 'TELEGRAM_BOT_TOKEN is missing');
    } else if (!TELEGRAM_TOKEN_RE.test(telegramToken)) {
      addCheck(checks, 'FAIL', 'telegram_bot_token', 'TELEGRAM_BOT_TOKEN does not match expected Telegram BotFather format');
    } else if (accessToken && telegramToken === accessToken) {
      addCheck(
        checks,
        'FAIL',
        'token_separation',
        'BACKEND_ACCESS_TOKEN must NOT be identical to TELEGRAM_BOT_TOKEN',
      );
    } else {
      addCheck(checks, 'PASS', 'telegram_bot_token', 'TELEGRAM_BOT_TOKEN configured and distinct from BACKEND_ACCESS_TOKEN');
    }

    if (groqKey) {
      addCheck(checks, 'PASS', 'groq_api_key', 'GROQ_API_KEY configured (voice STT enabled)');
    } else {
      addCheck(checks, 'INFO', 'groq_api_key', 'GROQ_API_KEY empty (optional; text and quick replies work without Groq)');
    }
  }

  // 3. Project dependencies (for sim/all)
  if (mode === 'sim' || mode === 'all') {
    const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
    const simPkg = path.join(rootDir, 'node_modules', '@evenrealities', 'evenhub-simulator', 'package.json');
    if (fs.existsSync(viteBin)) {
      addCheck(checks, 'PASS', 'dep_vite', 'Project-local Vite installed');
    } else {
      addCheck(checks, 'FAIL', 'dep_vite', 'Missing node_modules/vite (run npm ci)');
    }
    if (fs.existsSync(simPkg)) {
      addCheck(checks, 'PASS', 'dep_simulator', 'Project-local EvenHub Simulator installed');
    } else {
      addCheck(checks, 'FAIL', 'dep_simulator', 'Missing @evenrealities/evenhub-simulator (run npm ci)');
    }
  }

  // 4. Ports & services
  const backendPortOpen = await checkPortOpen(host, backendPort);
  if (backendPortOpen) {
    const health = await httpGetText(`http://${host}:${backendPort}/api/health`, 2500);
    const isHealthyG2 = health.ok && health.status === 200 && /"ok"\s*:\s*true/.test(health.body);
    if (mode === 'backend') {
      addCheck(
        checks,
        'FAIL',
        'port_backend',
        isHealthyG2
          ? `Port ${backendPort} is already serving a healthy Telegram G2 backend (stop existing instance before starting another)`
          : `Port ${backendPort} is already occupied by another process`,
      );
    } else if (isHealthyG2) {
      addCheck(checks, 'PASS', 'service_backend', `Local backend healthy on http://${host}:${backendPort}/api/health`);
    } else {
      addCheck(
        checks,
        'WARN',
        'service_backend',
        `Port ${backendPort} is open but /api/health did not return {"ok":true}`,
      );
    }
  } else if (mode === 'backend') {
    addCheck(checks, 'PASS', 'port_backend', `Backend port ${backendPort} is free`);
  } else if (requireLocalBackend) {
    addCheck(checks, 'FAIL', 'service_backend', `Local backend is not listening on port ${backendPort} (start npm run backend)`);
  } else {
    addCheck(
      checks,
      'WARN',
      'service_backend',
      `Local backend is not listening on port ${backendPort} (run npm run backend for local mode, or use Render HTTPS URL)`,
    );
  }

  if (mode === 'sim' || mode === 'all') {
    const vitePortOpen = await checkPortOpen(host, vitePort);
    if (vitePortOpen) {
      const page = await httpGetText(`http://${host}:${vitePort}/`, 2500);
      const isG2 = page.ok && page.status === 200 && /Telegram G2/.test(page.body);
      if (mode === 'sim') {
        addCheck(
          checks,
          'FAIL',
          'port_vite',
          isG2
            ? `Port ${vitePort} already has a running Telegram G2 Vite server (close it before relaunching)`
            : `Port ${vitePort} is occupied or unresponsive (close conflicting/frozen console window first)`,
        );
      } else if (isG2) {
        addCheck(checks, 'PASS', 'service_vite', `Vite serving Telegram G2 on http://${host}:${vitePort}`);
      } else {
        addCheck(
          checks,
          'WARN',
          'service_vite',
          `Port ${vitePort} is open but not responding with Telegram G2 HTML (${page.error || `HTTP ${page.status}`})`,
        );
      }
    } else if (mode === 'sim') {
      addCheck(checks, 'PASS', 'port_vite', `Vite port ${vitePort} is free`);
    } else {
      addCheck(checks, 'INFO', 'service_vite', `Vite port ${vitePort} is free (not currently running)`);
    }

    const simPortOpen = await checkPortOpen(host, simPort);
    if (simPortOpen) {
      const ping = await httpGetText(`http://${host}:${simPort}/api/ping`, 2000);
      const isSim = ping.ok && ping.status === 200 && ping.body.trim() === 'pong';
      if (mode === 'sim') {
        addCheck(
          checks,
          'FAIL',
          'port_simulator',
          isSim
            ? `EvenHub Simulator is already running on automation port ${simPort} (close it to avoid dual Telegram polling)`
            : `Automation port ${simPort} is occupied by another process`,
        );
      } else if (isSim) {
        addCheck(checks, 'PASS', 'service_simulator', `EvenHub Simulator automation API active on http://${host}:${simPort}`);
      } else {
        addCheck(checks, 'WARN', 'service_simulator', `Port ${simPort} is open but did not answer pong`);
      }
    } else if (mode === 'sim') {
      addCheck(checks, 'PASS', 'port_simulator', `Simulator automation port ${simPort} is free`);
    } else {
      addCheck(checks, 'INFO', 'service_simulator', `Simulator automation port ${simPort} is free (not currently running)`);
    }
  }

  // 5. Optional read-only Telegram Bot API check (getMe + getWebhookInfo only; NEVER getUpdates)
  if (!noNetwork && telegramToken && TELEGRAM_TOKEN_RE.test(telegramToken)) {
    const apiBase = options.telegramApiBase || 'https://api.telegram.org';
    const me = await httpGetText(`${apiBase}/bot${encodeURIComponent(telegramToken)}/getMe`, 6000);
    if (!me.ok) {
      addCheck(checks, 'WARN', 'telegram_getme', `Could not reach Telegram getMe (${me.error})`);
    } else {
      try {
        const parsed = JSON.parse(me.body);
        if (parsed && parsed.ok && parsed.result) {
          addCheck(
            checks,
            'PASS',
            'telegram_getme',
            `Telegram bot valid: @${parsed.result.username || 'unknown'} (id ${parsed.result.id})`,
          );
        } else {
          addCheck(
            checks,
            'FAIL',
            'telegram_getme',
            `Telegram getMe rejected token (HTTP ${me.status}: ${parsed?.description || 'invalid token'})`,
          );
        }
      } catch {
        addCheck(checks, 'WARN', 'telegram_getme', `Unexpected Telegram getMe response (HTTP ${me.status})`);
      }
    }

    const wh = await httpGetText(`${apiBase}/bot${encodeURIComponent(telegramToken)}/getWebhookInfo`, 6000);
    if (wh.ok) {
      try {
        const parsed = JSON.parse(wh.body);
        if (parsed && parsed.ok && parsed.result) {
          if (parsed.result.url) {
            addCheck(
              checks,
              'FAIL',
              'telegram_webhook',
              'Telegram bot has an active webhook configured; deleteWebhook is required for getUpdates polling',
            );
          } else {
            addCheck(
              checks,
              'PASS',
              'telegram_webhook',
              `No active Telegram webhook (polling compatible; pending_update_count=${parsed.result.pending_update_count ?? 0})`,
            );
          }
        }
      } catch {
        addCheck(checks, 'WARN', 'telegram_webhook', 'Could not parse getWebhookInfo response');
      }
    }
  }

  const failed = checks.filter((c) => c.status === 'FAIL');
  const warnings = checks.filter((c) => c.status === 'WARN');

  return {
    ok: failed.length === 0,
    mode,
    checks,
    summary: {
      pass: checks.filter((c) => c.status === 'PASS').length,
      warn: warnings.length,
      fail: failed.length,
    },
  };
}

function parseArgs(argv) {
  const opts = {};
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) opts.mode = arg.slice('--mode='.length);
    else if (arg === '--no-network') opts.noNetwork = true;
    else if (arg === '--require-local-backend') opts.requireLocalBackend = true;
    else if (arg.startsWith('--env-file=')) opts.envFile = arg.slice('--env-file='.length);
  }
  return opts;
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  runPreflight(opts)
    .then((result) => {
      console.log(`=== Telegram G2 Preflight (${result.mode}) ===`);
      for (const item of result.checks) {
        console.log(`[${item.status}] ${item.id}: ${item.message}`);
      }
      console.log(
        `Summary: ${result.summary.pass} PASS, ${result.summary.warn} WARN, ${result.summary.fail} FAIL`,
      );
      process.exit(result.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(`Preflight crashed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}

module.exports = {
  runPreflight,
  parseEnvFile,
  TELEGRAM_TOKEN_RE,
};
