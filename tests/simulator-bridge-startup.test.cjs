const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('EvenHub startup defines valid display geometry and exactly one event-capture container', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
  const startup = source.slice(source.indexOf('const textObjects = ['), source.indexOf('const startup ='));
  assert.equal((startup.match(/isEventCapture:\s*1/g) || []).length, 1);
  assert.equal((startup.match(/isEventCapture:\s*0/g) || []).length, 1);
  for (const prop of ['xPosition: 0', 'yPosition: 0', 'width: 576', 'height: 144', 'yPosition: 144']) {
    assert.ok(startup.includes(prop), `missing startup geometry property: ${prop}`);
  }
});

test('EvenHub startup recovers a pre-existing page after hot reload and surfaces failures', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
  assert.match(source, /result === StartUpPageCreateResult\.invalid/);
  assert.match(source, /rebuildPageContainer\(/);
  assert.match(source, /EvenHub SDK bridge initialization failed/);
  assert.match(source, /EvenHub bridge unavailable:/);
});
