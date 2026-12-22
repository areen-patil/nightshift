import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createStore } from '../src/state.js';
import { tmp } from './helpers.js';

test('every change is on disk and a new store reads it back', () => {
  const path = join(tmp(), 'state.json');
  const a = createStore(path);
  a.put({ key: 'K', stage: 'branched', branch: 'b' });
  a.countPr('n1');
  a.countPr('n1');
  a.setProbe({ ok: true });
  const b = createStore(path);
  assert.equal(b.get('K').branch, 'b');
  assert.equal(b.state.prsOpened.n1, 2);
  assert.deepEqual(b.state.probe, { ok: true });
  assert.ok(!existsSync(`${path}.tmp`));
});

test('a missing file starts empty', () => {
  const s = createStore(join(tmp(), 'none.json'));
  assert.deepEqual(s.state.issues, {});
});
