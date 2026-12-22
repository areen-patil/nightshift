import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const emptyState = () => ({ version: 1, issues: {}, prsOpened: {}, probe: null });

/** Atomic JSON write: temp file then rename, so a kill never leaves a half file. */
export function writeJsonAtomic(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, path);
}

export function readJson(path, fallback) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
}

/** Crew-level state (issue stages, branch and PR ids). Saved after every change. */
export function createStore(path) {
  let state = readJson(path, emptyState());
  const save = () => writeJsonAtomic(path, state);
  return {
    path,
    get state() { return state; },
    get: (key) => state.issues[key],
    put(issue) {
      state = { ...state, issues: { ...state.issues, [issue.key]: issue } };
      save();
      return issue;
    },
    countPr(night) {
      state = { ...state, prsOpened: { ...state.prsOpened, [night]: (state.prsOpened[night] ?? 0) + 1 } };
      save();
    },
    setProbe(probe) {
      state = { ...state, probe };
      save();
    },
  };
}
