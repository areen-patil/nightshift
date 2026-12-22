import { buildUrl, requestJson } from '../http.js';

const ORIGIN = 'https://api.github.com';

export function createGithubClient({ token, repo, fetchFn = fetch }) {
  const headers = { authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' };
  const [owner, name] = repo.split('/');
  const call = (segments, { query, ...opts } = {}) => requestJson(fetchFn, buildUrl(ORIGIN, ['repos', owner, name, ...segments], query), { headers, ...opts });
  const slim = (pr) => ({ number: pr.number, url: pr.html_url, state: pr.state, merged: Boolean(pr.merged), sha: pr.head?.sha, mergeSha: pr.merge_commit_sha });
  return {
    async defaultBranch() {
      return (await call([])).default_branch;
    },
    async findPr(branch) {
      const list = await call(['pulls'], { query: { state: 'all', head: `${owner}:${branch}` } });
      return list.length > 0 ? slim(list[0]) : undefined;
    },
    async createPr({ branch, base, title, body }) {
      return slim(await call(['pulls'], { method: 'POST', body: { head: branch, base, title, body } }));
    },
    async getPr(number) {
      return slim(await call(['pulls', number]));
    },
    async merge(number) {
      const data = await call(['pulls', number, 'merge'], { method: 'PUT', body: { merge_method: 'squash' } });
      return { sha: data.sha };
    },
    async close(number, comment) {
      if (comment) await call(['issues', number, 'comments'], { method: 'POST', body: { body: comment } });
      await call(['pulls', number], { method: 'PATCH', body: { state: 'closed' } });
    },
  };
}
