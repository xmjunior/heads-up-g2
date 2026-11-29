'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'app.json'), 'utf8'));
const sdkPackage = JSON.parse(
  fs.readFileSync(
    path.join(projectRoot, 'node_modules', '@evenrealities', 'even_hub_sdk', 'package.json'),
    'utf8',
  ),
);

test('min_sdk_version matches the installed Even Hub SDK', () => {
  assert.equal(manifest.min_sdk_version, sdkPackage.version);
});

test('network whitelist is declared inside the network permission', () => {
  assert.equal(manifest.network, undefined);

  const networkPermission = manifest.permissions.find((permission) => permission.name === 'network');
  assert.ok(networkPermission, 'network permission is required');
  assert.ok(Array.isArray(networkPermission.whitelist));
  assert.ok(networkPermission.whitelist.length > 0);
});

test('network whitelist entries are full origins, not bare hosts or wildcards', () => {
  const networkPermission = manifest.permissions.find((permission) => permission.name === 'network');

  for (const origin of networkPermission.whitelist) {
    assert.match(origin, /^https?:\/\/[^/]+$/, `${origin} must be a full origin`);
    assert.notEqual(origin, '*');
  }
});

test('the app whitelists only the backend proxy, not upstream APIs', () => {
  const networkPermission = manifest.permissions.find((permission) => permission.name === 'network');
  const joined = networkPermission.whitelist.join(',');

  assert.equal(joined.includes('api.telegram.org'), false);
  assert.equal(joined.includes('api.groq.com'), false);
});
