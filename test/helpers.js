import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/state.js';
import { newIssue } from '../src/machine.js';

export const tmp = () => mkdtempSync(join(tmpdir(), 'ns-test-'));
export const memLog = () => {
  const lines = [];
  return { lines, path: 'mem', event: (name, f = {}) => lines.push(`${name} ${JSON.stringify(f)}`) };
};
export const issue = (over = {}) => ({ key: 'K-1', rule: 'js:S1', severity: 'MAJOR', type: 'CODE_SMELL', message: 'm', file: 'a.js', line: 10, endLine: 10, effort: '5min', ...over });
export const storeWith = (...issues) => {
  const store = createStore(join(tmp(), 'state.json'));
  for (const i of issues) store.put(i.stage ? i : newIssue(i));
  return store;
};
export const noSleep = async () => {};
export const response = (body, status = 200, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k] }, json: async () => body });
