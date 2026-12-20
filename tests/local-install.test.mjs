// Runs the local SideTone Addons host simulation against the local test index
// (install from index, toggle on/off, sound.play, test button, per-sound
// settings and error paths for the real camera-fx package).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const manifest = JSON.parse(fs.readFileSync('sidetone-extension.json', 'utf8'));
const zipName = `${manifest.id}-${manifest.version}.zip`;
const zip = path.resolve('release', zipName);

test('local test index: install, toggle, sound.play, test button, per-sound settings, error paths', { timeout: 60000 }, (t) => {
  if (!fs.existsSync(zip)) {
    t.skip(`release/${zipName} is missing; run npm run package:release first`);
    return;
  }
  const result = spawnSync(process.execPath, ['scripts/local-install-test.mjs'], {
    encoding: 'utf8',
    timeout: 55000,
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const summary = /Summary: (\d+) passed, (\d+) failed/.exec(output);
  assert.ok(summary, `local install test printed no summary:\n${output.slice(-1500)}`);
  assert.equal(result.status, 0, `local install test failed:\n${output.slice(-2500)}`);
  assert.equal(summary[2], '0', 'no failed checks');
});
