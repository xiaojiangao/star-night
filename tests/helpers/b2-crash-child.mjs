/**
 * E16: perform one B2 stage in a real child process, print the durable IDs,
 * then SIGKILL the child without graceful shutdown. The parent reopens the
 * project through openProject() and verifies recovery/classification.
 */
import { AgentRuntime } from '../../src/core/agent-runtime.js';
import { createAgentRunApprovalService } from '../../src/core/agent-run-approval-service.js';
import { createAgentRunExecutionService } from '../../src/core/agent-run-execution-service.js';
import { createAgentRunResumeService } from '../../src/core/agent-run-resume-service.js';
import { createAgentRunWaitService } from '../../src/core/agent-run-wait-service.js';
import { createApprovalIssuer } from '../../src/core/approval-issuer.js';
import { closeProject, openProject } from '../../src/core/db.js';
import { createDocumentToolRuntime } from '../../src/core/document-tool-runtime.js';
import { MockToolProvider } from '../../src/core/provider.js';
import { DOCUMENT_TOOL_DEFINITIONS } from '../../src/core/tool-catalog-document.js';
import { createToolRegistry } from '../../src/core/tool-registry.js';
import { ToolRuntime } from '../../src/core/tool-runtime.js';

const env = process.env;
const root = env.B2_ROOT;
const mode = env.B2_MODE;
const project = openProject(root);
const kill = () => process.kill(process.pid, 'SIGKILL');

function output(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function applyRuntime(handlerCalls) {
  const registry = createToolRegistry();
  registry.register(DOCUMENT_TOOL_DEFINITIONS['document.apply_edit'], {
    handler: async () => {
      handlerCalls.value += 1;
      return { content: {} };
    },
  });
  registry.assertComplete();
  return new ToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    registry,
    allowedTools: ['document.apply_edit'],
    allowWrite: true,
    approvalGate: async ({ args }) => ({ kind: 'apply', proposalId: args.proposalId }),
    identity: 'local-user',
    deviceId: 'dev-1',
    contextDefaults: {
      capabilities: ['document.apply'],
      scopes: [{ type: 'project', id: project.projectId }],
    },
  });
}

function services() {
  const built = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  const waits = createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
  });
  const issuer = createApprovalIssuer({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: built.reviewAcceptanceService,
  });
  const approvals = createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer: issuer,
  });
  const resume = createAgentRunResumeService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvals,
  });
  const execution = createAgentRunExecutionService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: issuer.service,
  });
  return { built, waits, issuer, approvals, resume, execution };
}

try {
  if (mode === 'kill') {
    output({ ok: true, mode });
    kill();
  }
  const handlerCalls = { value: 0 };
  const stack = services();
  const toolRuntime = applyRuntime(handlerCalls);
  const agent = new AgentRuntime({
    db: project.db,
    projectId: project.projectId,
    toolRuntime,
    waitService: stack.waits,
    processInstanceId: env.B2_PROCESS_INSTANCE_ID || 'proc-e16',
  });
  const provider = new MockToolProvider({
    script: [
      {
        toolCalls: [{
          callId: env.B2_CALL_ID || 'call-e16',
          name: 'document.apply_edit',
          arguments: {
            proposalId: env.B2_PROPOSAL_ID,
            proposalHash: env.B2_PROPOSAL_HASH,
            acceptedOperationIds: [env.B2_OPERATION_ID],
          },
        }],
      },
      { text: '不应到达。' },
    ],
  });
  const run = await agent.run({
    question: 'E16 crash stage',
    provider,
    useTools: true,
    toolBudget: { maxSteps: 2, maxToolCalls: 2 },
  });
  if (run.agentStatus !== 'waiting_approval') {
    output({ ok: false, error: `unexpected status ${run.agentStatus}` });
    process.exit(2);
  }
  const wait = stack.waits.get(run.waitId);
  const base = { waitId: wait.id, runId: wait.runId, modelCallId: wait.modelCallId, tool: wait.tool, argsHash: wait.argsHash, processInstanceId: wait.processInstanceId };
  if (mode === 'stage-wait') {
    output({ ok: true, ...base, handlerCalls: handlerCalls.value });
    kill();
  }

  const issued = stack.approvals.issueApply({
    waitId: wait.id,
    acceptanceId: env.B2_ACCEPTANCE_ID,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: wait.processInstanceId,
  });
  if (mode === 'stage-approval') {
    output({
      ok: true,
      ...base,
      approvalId: issued.approval.id,
      handlerCalls: handlerCalls.value,
    });
    kill();
  }

  const ticket = stack.resume.resumeApproved({
    waitId: wait.id,
    runId: wait.runId,
    approvalId: issued.approval.id,
    token: issued.approval.token,
    modelCallId: wait.modelCallId,
    tool: wait.tool,
    argsHash: wait.argsHash,
    kind: 'apply',
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: wait.processInstanceId,
  });
  if (mode === 'stage-resume') {
    output({
      ok: true,
      ...base,
      approvalId: issued.approval.id,
      token: issued.approval.token,
      handlerCalls: handlerCalls.value,
    });
    kill();
  }

  const claimed = stack.execution.prepareExecution({
    waitId: wait.id,
    runId: wait.runId,
    modelCallId: wait.modelCallId,
    tool: wait.tool,
    argsHash: wait.argsHash,
    approvalId: issued.approval.id,
    processInstanceId: wait.processInstanceId,
  });
  output({
    ok: true,
    ...base,
    approvalId: issued.approval.id,
    executionId: claimed.execution?.id ?? null,
    action: claimed.action,
    handlerCalls: handlerCalls.value,
    ticket,
  });
  kill();
} catch (error) {
  output({ ok: false, code: error?.code ?? 'UNKNOWN', message: error?.message ?? String(error) });
  closeProject(project);
  process.exit(2);
}
