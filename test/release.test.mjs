import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pendingWheels } from '../scripts/wheels.mjs';

test('the Python distribution tracks the npm release version', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  const metadata = readFileSync(new URL('../runtime/turn/pyproject.toml', import.meta.url), 'utf8');
  assert.match(metadata, /^name = "agent-inside"$/m);
  assert.equal(metadata.match(/^version = "([^"]+)"$/m)?.[1], version);
});

const linux = 'agent_inside-0.2.0-cp312-cp312-manylinux2014_x86_64.manylinux_2_17_x86_64.whl';
const mac = 'agent_inside-0.2.0-cp312-cp312-macosx_11_0_arm64.whl';
const local = new Map([[linux, 'first'], [mac, 'second']]);
const uploaded = (filename, sha256) => ({ filename, digests: { sha256 } });

test('resume only missing wheels after a partial upload', () => {
  assert.deepEqual(pendingWheels('0.2.0', local, []), [linux, mac]);
  const urls = [uploaded(mac, 'second')];
  assert.deepEqual(pendingWheels('0.2.0', local, urls), [linux]);
  assert.deepEqual(pendingWheels('0.2.0', local, [...urls, uploaded(linux, 'first')]), []);
});

test('stop on wrong versions, missing platforms or conflicting registry files', () => {
  assert.throws(() => pendingWheels('0.2.1', local, []));
  assert.throws(() => pendingWheels('0.2.0', new Map([[linux, 'first']]), []));
  assert.throws(() => pendingWheels('0.2.0', local, [uploaded(mac, 'changed')]));
  assert.throws(() => pendingWheels('0.2.0', local, [uploaded('other', 'first')]));
  assert.throws(() => pendingWheels('0.2.0', local, [{...uploaded(mac, 'second'), yanked: true}]));
});
