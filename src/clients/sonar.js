import { requestJson } from '../http.js';

const BASE = 'https://sonarcloud.io/api';

export function createSonarClient({ token, org, project, fetchFn = fetch }) {
  const headers = { authorization: `Bearer ${token}` };
  const get = (path, params) => requestJson(fetchFn, `${BASE}${path}?${new URLSearchParams(params)}`, { headers });
  const gateParams = (scope) => ({ projectKey: project, ...scope });
  return {
    async openIssues({ page = 1, pageSize = 100, pullRequest, branch } = {}) {
      const params = { organization: org, componentKeys: project, resolved: 'false', statuses: 'OPEN,CONFIRMED,REOPENED', ps: pageSize, p: page, ...(pullRequest && { pullRequest }), ...(branch && { branch }) };
      const data = await get('/issues/search', params);
      return data.issues.map(toIssue);
    },
    async prGate(pullRequest) {
      const data = await get('/qualitygates/project_status', gateParams({ pullRequest }));
      return { status: data.projectStatus?.status ?? 'NONE', conditions: data.projectStatus?.conditions ?? [] };
    },
    async branchGate(branch) {
      const data = await get('/qualitygates/project_status', gateParams({ branch }));
      return { status: data.projectStatus?.status ?? 'NONE', conditions: data.projectStatus?.conditions ?? [] };
    },
  };
}

export function toIssue(raw) {
  return {
    key: raw.key,
    rule: raw.rule,
    severity: raw.severity,
    type: raw.type,
    message: raw.message,
    file: (raw.component ?? '').split(':').slice(1).join(':'),
    line: raw.line ?? raw.textRange?.startLine ?? 0,
    endLine: raw.textRange?.endLine ?? raw.line ?? 0,
    effort: raw.effort ?? raw.debt ?? '',
  };
}
