import { buildUrl, HttpError, requestJson } from '../http.js';

const ORIGIN = 'https://sonarcloud.io';
const GATE_STATUSES = new Set(['OK', 'WARN', 'ERROR', 'NONE']);

/** Strict allow-list for a quality gate status from the API: anything else is 'UNKNOWN'. */
export function safeGateStatus(raw) {
  return typeof raw === 'string' && GATE_STATUSES.has(raw) ? raw : 'UNKNOWN';
}

export function createSonarClient({ token, org, project, fetchFn = fetch }) {
  const headers = { authorization: `Bearer ${token}` };
  const get = (segments, params) => requestJson(fetchFn, buildUrl(ORIGIN, ['api', ...segments], params), { headers });
  const gate = async (scope) => {
    try {
      const data = await get(['qualitygates', 'project_status'], { projectKey: project, ...scope });
      return { status: safeGateStatus(data.projectStatus?.status ?? 'NONE'), conditions: data.projectStatus?.conditions ?? [] };
    } catch (err) {
      // Sonar answers 404 until the analysis of a new PR or branch exists: that means "not ready yet", not a failure.
      if (err instanceof HttpError && err.status === 404) return { status: 'NONE', conditions: [] };
      throw err;
    }
  };
  return {
    async openIssues({ page = 1, pageSize = 100, pullRequest, branch } = {}) {
      const params = { organization: org, componentKeys: project, resolved: 'false', statuses: 'OPEN,CONFIRMED,REOPENED', ps: pageSize, p: page, pullRequest, branch };
      const data = await get(['issues', 'search'], params);
      return data.issues.map(toIssue);
    },
    prGate: (pullRequest) => gate({ pullRequest }),
    branchGate: (branch) => gate({ branch }),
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
