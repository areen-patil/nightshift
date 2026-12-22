import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineWorkflow, inputStep, outputStep, tool, toolStep } from '@future-agi/omega-core';

const RETRY = { maxAttempts: 2, backoffMs: 2000 };
const keyArg = { key: '{{input.key}}' };

export const summarizerSpec = (model) => ({
  id: 'pr-summarizer',
  name: 'PR summarizer',
  instructions: 'Write two plain sentences describing a code fix for a pull request, from the facts given. Use every identifier exactly. No markdown.',
  model: model.id,
  tools: [],
});

export function issueWorkflow(model) {
  return defineWorkflow({
    id: 'nightshift-issue',
    name: 'Fix one Sonar issue',
    steps: [
      inputStep(),
      toolStep('fix', 'ns_fix', { arguments: keyArg, retry: RETRY }),
      toolStep('review', 'ns_review', { arguments: keyArg }),
      toolStep('pace', 'ns_throttle', { arguments: keyArg }),
      agentStep('summarize', summarizerSpec(model), { input: 'Summarize this fix: {{nodes.review.content.facts}}' }),
      toolStep('open_pr', 'ns_open_pr', { arguments: { key: '{{input.key}}', summary: '{{nodes.summarize.content}}' }, retry: RETRY }),
      toolStep('gate', 'ns_gate', { arguments: keyArg }),
      toolStep('merge', 'ns_merge', { arguments: keyArg }),
      toolStep('verify', 'ns_verify', { arguments: keyArg }),
      outputStep('final', { inputFrom: 'nodes.verify.content' }),
    ],
  }).workflow;
}

const checkpointPath = (dir, key) => join(dir, `${key.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);

/** Save each checkpoint to disk (temp + rename) before the next superstep starts. */
export function checkpointSaver(dir, key) {
  return (event) => {
    if (event.kind !== 'workflow.checkpointed') return;
    mkdirSync(dir, { recursive: true });
    const path = checkpointPath(dir, key);
    writeFileSync(`${path}.tmp`, JSON.stringify({ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint }));
    renameSync(`${path}.tmp`, path);
  };
}

export const loadCheckpoint = (dir, key) => (existsSync(checkpointPath(dir, key)) ? JSON.parse(readFileSync(checkpointPath(dir, key), 'utf8')).checkpoint : undefined);

function registerTools(pipeline) {
  const tools = new ToolRegistry();
  const def = (name, description, schema, execute) => tools.register(tool({ name, description, inputSchema: schema, execute }));
  const stage = (fn) => async ({ key }) => ({ stage: await fn(key) });
  def('ns_fix', 'Branch, run the fix and commit.', { key: 'string' }, stage(pipeline.fix));
  def('ns_review', 'Independently verify the fix.', { key: 'string' }, ({ key }) => pipeline.review(key));
  def('ns_throttle', 'Pace model calls.', { key: 'string' }, ({ key }) => pipeline.throttle(key));
  def('ns_open_pr', 'Push and open the PR.', { key: 'string', summary: 'string' }, ({ key, summary }) => pipeline.openPr(key, summary).then((s) => ({ stage: s })));
  def('ns_gate', 'Wait for the quality gate.', { key: 'string' }, stage(pipeline.gate));
  def('ns_merge', 'Merge when allowed.', { key: 'string' }, stage(pipeline.merge));
  def('ns_verify', 'Check the default-branch gate.', { key: 'string' }, stage(pipeline.verify));
  return tools;
}

/** Runs (or resumes from a saved checkpoint) the workflow for one issue. */
export function createIssueRunner({ pipeline, model, checkpointDir, log }) {
  return {
    async run(key) {
      const runner = new AgentWorkflowRunner({
        runtime: new OmegaRuntime({ tools: registerTools(pipeline), providers: new ProviderRegistry().register(model) }),
        agents: [summarizerSpec(model)],
        onEvent: checkpointSaver(checkpointDir, key),
      });
      const checkpoint = loadCheckpoint(checkpointDir, key);
      const workflow = issueWorkflow(model);
      log.event(checkpoint ? 'workflow-resume' : 'workflow-start', { issue: key, ...(checkpoint && { superstep: checkpoint.superstep }) });
      const result = checkpoint ? await runner.resume(workflow, { input: { key } }, { checkpoint }) : await runner.run(workflow, { input: { key } });
      const error = result.status === 'succeeded' ? undefined : String(result.output?.error ?? result.error ?? '').replace(/\s+/g, ' ').slice(0, 240);
      log.event('workflow-end', { issue: key, status: result.status, ...(error && { error }) });
      return { ...result, error: result.error ?? error };
    },
  };
}
