const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const cmd = fs.readFileSync(path.join(root, 'SIMULAR_G2_WINDOWS.cmd'), 'utf8');
const ps = fs.readFileSync(path.join(root, 'SIMULAR_G2_WINDOWS.ps1'), 'utf8');

test('Windows launcher uses an explicit working directory and avoids nested START quoting', () => {
  assert.match(cmd, /powershell\.exe[^\r\n]*SIMULAR_G2_WINDOWS\.ps1/i);
  assert.doesNotMatch(cmd, /start\s+"Telegram G2 - Vite server"\s+cmd\s+\/k/i);
  assert.match(ps, /Start-Process[\s\S]*-WorkingDirectory\s+\$root/);
  assert.match(ps, /--strictPort/);
});

test('Windows launcher refuses stale port listeners and verifies the exact G2 page before simulator', () => {
  assert.match(ps, /Get-NetTCPConnection -LocalPort 5173 -State Listen/);
  assert.match(ps, /Telegram G2/);
  assert.match(ps, /\/src\/main\.ts/);
  assert.match(ps, /evenhub-simulator\.cmd/);
  assert.match(ps, /--automation-port' '9898/);
});
