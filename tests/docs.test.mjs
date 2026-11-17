import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

const REQUIRED_DOCS = [
  'README.md',
  'docs/PRODUCT_VISION.md',
  'docs/TASK_WORKSPACE_AND_HANDOFF_DESIGN.md',
  'docs/M4_EDITOR_REPORT.md',
  'docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md',
  'docs/M5_BATCH_C_GAP_REPORT.md',
  'docs/M5_BATCH_C1_SUPPLEMENT_REPORT.md',
  'docs/M5_BATCH_C2_GAP_REPORT.md',
  'docs/M5_BATCH_C2_1_SCHEMA_REPORT.md',
  'docs/M5_BATCH_C2_2_APPLY_REPORT.md',
  'docs/HANDOFF_M5_C2_20261116.md',
  'docs/PRD.md',
  'docs/TECH_DESIGN.md',
  'docs/COMPETITIVE_ANALYSIS.md',
  'docs/KNOWLEDGE_BASE_ARCHITECTURE.md',
  'docs/DESIGN_VS_MARKET.md',
  'docs/KERNEL_ARCHITECTURE.md',
  'docs/KERNEL_ARCHITECTURE_V1.1.md',
  'docs/KERNEL_ARCHITECTURE_V1.2.md',
  'docs/KERNEL_ARCHITECTURE_V1.3.md',
  'docs/KERNEL_ARCHITECTURE_V1.4.md',
  'docs/ACCEPTANCE_TESTS.md',
];

test('文档集合完整', () => {
  for (const rel of REQUIRED_DOCS) {
    assert.ok(existsSync(path.join(root, rel)), `缺少 ${rel}`);
  }
});

test('产品愿景覆盖六个系统、编辑闭环与状态边界', () => {
  const vision = read('docs/PRODUCT_VISION.md');
  const required = [
    '万能 AI Agent 工作台',
    '文件工作空间',
    'AI 理解与记忆',
    'Agent Runtime',
    '多 Agent 协作',
    '任务中心',
    '工具与扩展',
    'Workspace Document Model',
    'AI 编辑协议',
    'AI 默认不能静默覆盖用户文件',
    'M1–M4 文本编辑闭环',
    'M5 Agent Tool Runtime',
    '⛔',
  ];
  for (const s of required) {
    assert.ok(vision.includes(s), `PRODUCT_VISION 缺少「${s}」`);
  }
});

test('PRD 与 TECH_DESIGN 覆盖可编辑工作区设计', () => {
  const prd = read('docs/PRD.md');
  const tech = read('docs/TECH_DESIGN.md');
  for (const s of ['打开文件 → 理解 → 修改 → 验证 → 保存', 'AI 编辑提案与 Diff', '文件编辑（TXT/MD/JSON/CSV/代码）', 'Agent Tool Runtime', 'M5-01', '⛔']) {
    assert.ok(prd.includes(s), `PRD 缺少编辑设计「${s}」`);
  }
  for (const s of ['Workspace Document Model', 'DocumentService', 'EditorAdapter', 'EditProposal', 'document_versions', 'edit_transactions', '任何应用写入必须带', 'M5 Agent Tool Runtime']) {
    assert.ok(tech.includes(s), `TECH_DESIGN 缺少编辑设计「${s}」`);
  }
  const m5 = read('docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md');
  for (const s of [
    '工具权限模型',
    'ToolCall',
    'ToolResult',
    'document.propose_edit',
    'document.apply_edit',
    'document.verify_edit',
    'document.save',
    'Agent 永远不能自己给自己发 save 权限',
    'Review Acceptance',
    'Execution Approval',
    'Unknown Recovery',
    'TOCTOU',
    'TOOL_PROOF_FAILED',
    'trustedForInstructions',
    'Multi-file Work Package',
    'M5-01',
    'M5-24',
    '真实 Java',
    'v0.2 设计补丁 + Batch A',
    'M5.2 只读 Runtime（✅ 已实现）',
    '写 Handler/Recovery/M5.3 未实现',
    'C1 双授权服务',
    'edit_review_acceptances',
    'execution_approvals',
    'execution-approval-service.js',
  ]) {
    assert.ok(m5.includes(s), `M5 设计缺少「${s}」`);
  }

  const gap = read('docs/M5_BATCH_C_GAP_REPORT.md');
  for (const s of [
    'execution_approvals',
    'Review Acceptance',
    'document_save_receipts',
    'EditService.recover',
    '多文件',
    'C1 已按评审决定实现',
    '65e61f9',
  ]) {
    assert.ok(gap.includes(s), `Batch C 差异报告缺少「${s}」`);
  }

  const c1 = read('docs/M5_BATCH_C1_SUPPLEMENT_REPORT.md');
  for (const s of ['C1-T1', 'C1-T2', 'runInTransaction', '324/324', 'approval-issuer-boundary']) {
    assert.ok(c1.includes(s), `C1 补充报告缺少「${s}」`);
  }

  const c2 = read('docs/M5_BATCH_C2_GAP_REPORT.md');
  for (const s of [
    'idempotency_key', 'preparing', 'transaction_id', 'recovery_required', 'C2.3–C2.4 未实现',
    'target_path', 'save_intent_created_at', 'apply_tool_call_id', 'save_tool_call_id',
  ]) {
    assert.ok(c2.includes(s), `C2 差异报告缺少「${s}」`);
  }
  const c21 = read('docs/M5_BATCH_C2_1_SCHEMA_REPORT.md');
  for (const s of ['迁移版本：**35**', 'idx_save_receipt_transaction_success', 'preparing', '4/4 PASS', '333/333']) {
    assert.ok(c21.includes(s), `C2.1 Schema 报告缺少「${s}」`);
  }
  const c22 = read('docs/M5_BATCH_C2_2_APPLY_REPORT.md');
  for (const s of ['BEGIN IMMEDIATE', 'applyWithApproval', 'SIGKILL', 'recoverApply', '333/333']) {
    assert.ok(c22.includes(s), `C2.2 Apply 报告缺少「${s}」`);
  }
  const c23 = read('docs/M5_BATCH_C2_3_SAVE_REPORT.md');
  for (const s of [
    'saveWithApproval', 'transaction_id', 'recovery_required', 'SIGKILL',
    'retry_save', 'before-replace', 'after-replace',
  ]) {
    assert.ok(c23.includes(s), `C2.3 Save 报告缺少「${s}」`);
  }
  const c24 = read('docs/M5_BATCH_C2_4_RECOVERY_REPORT.md');
  for (const s of [
    'applyWithApproval', 'saveWithApproval', 'applyUnapproved', 'saveUnapproved',
    'approval-issuer', 'Recovery Service', 'recovery.transaction', 'recovery.run',
    '跨进程并发恢复',
  ]) {
    assert.ok(c24.includes(s), `C2.4 Recovery 报告缺少「${s}」`);
  }
  const c30 = read('docs/M5_BATCH_C3_0_RECOVERY_CONCURRENCY_REPORT.md');
  for (const s of [
    'recovery_leases', 'recovery_claims', 'fencing_token', 'RECOVERY_BUSY',
    'reconcileByEvidence', '迁移 **36**', 'skipped',
  ]) {
    assert.ok(c30.includes(s), `C3.0 并发恢复报告缺少「${s}」`);
  }
  const cap = read('docs/CAPABILITY_MODULE_ARCHITECTURE.md');
  for (const s of [
    'Capability Registry', 'CapabilityDescriptor', 'ModuleManifest',
    'Browser Module', 'Video Module', 'CAP-14', 'CAP-48', 'authority=data', '未实施',
    'Module Host', 'Prompt Injection', 'uninstall_pending',
  ]) {
    assert.ok(cap.includes(s), `能力模块架构缺少「${s}」`);
  }
  const srcAudit = read('docs/M5_BATCH_C3_0_SOURCE_AUDIT.md');
  for (const s of ['SRC-01', 'SRC-48', 'PASS', 'SRC-34b', 'auditDegraded', 'SRC-39']) {
    assert.ok(srcAudit.includes(s), `C3.0 源码核查报告缺少「${s}」`);
  }
  const c31close = read('docs/M5_BATCH_C3_1_CLOSURE.md');
  for (const s of ['C3.1.1', 'C3.1.5', 'NTFS', 'ADS', 'ACL', 'C4', '401/401']) {
    assert.ok(c31close.includes(s), `C3.1 收口文档缺少「${s}」`);
  }
  const b4design = read('docs/M5_3_B_B4_DESIGN.md');
  for (const s of ['Kill Switch', 'project_execution_controls', 'B4-12', 'Session', '未实施']) {
    assert.ok(b4design.includes(s), `B4 设计缺少「${s}」`);
  }
  const b4freeze = read('docs/M5_3_B_B4_FREEZE.md');
  for (const s of ['PASS', 'B4-01', 'B4-20', '不修改的冻结契约', 'C4', '36b9344']) {
    assert.ok(b4freeze.includes(s), `B4 冻结文档缺少「${s}」`);
  }
  const b41 = read('docs/M5_3_B_B4_1_REPORT.md');
  for (const s of [
    'revokeAllForProject', 'BEGIN IMMEDIATE', 'B4-13', '564/564',
    '尚未接入', '不得宣称 Kill Switch 已可用',
  ]) {
    assert.ok(b41.includes(s), `B4.1 报告缺少「${s}」`);
  }
  const b42 = read('docs/M5_3_B_B4_2_REPORT.md');
  for (const s of [
    'control_generation', 'PROJECT_EXECUTION_BLOCKED', 'STALE_EXECUTION_GENERATION',
    'B4-14', 'B4-15', '574/574', '尚未取消', '不得宣称 Kill Switch 已整体可用',
  ]) {
    assert.ok(b42.includes(s), `B4.2 报告缺少「${s}」`);
  }
  const b42boundary = read('docs/M5_3_B_B4_2_CLAIM_BOUNDARY.md');
  for (const s of [
    '不构成 Approval 的预留', '三个', 'Claim 成功不保证 Handler 一定执行',
    '不能合并', '单独进行架构评审',
  ]) {
    assert.ok(b42boundary.includes(s), `B4.2 Claim 边界缺少「${s}」`);
  }
  const b43 = read('docs/M5_3_B_B4_3_REPORT.md');
  for (const s of [
    'SessionLifecycleService', 'session_cleanup_tasks', 'deferred-close',
    'B4-17', 'B4-18', '16/16', '590/590', '未实现 Wait/Run 取消入口',
    'requestForProposal', 'applied / verified', '不能宣称 Kill Switch 整体可用',
  ]) {
    assert.ok(b43.includes(s), `B4.3 报告缺少「${s}」`);
  }
  const b43freeze = read('docs/M5_3_B_B4_3_FREEZE.md');
  for (const s of [
    'PASS', '16/16', '590/590', '3a3cc9e', '不等于 Kill Switch 整体可用',
    'B4.4', 'applied / verified',
  ]) {
    assert.ok(b43freeze.includes(s), `B4.3 冻结文档缺少「${s}」`);
  }
  const b44design = read('docs/M5_3_B_B4_4_DESIGN.md');
  for (const s of [
    '已冻结', '启动状态机', 'boot_recovery_status', 'KILL_IN_PROGRESS',
    'PROJECT_BOOT_RECOVERY_FAILED', 'B4-20', '健康检查', '单实例',
    '双重门禁', '不打开项目数据库', 'boot_recovery_process_id',
    '不得统一改为 unknown', 'PROCESS_EXITED_BEFORE_START',
    '受限诊断', 'retry-boot', 'B4.4-18',
  ]) {
    assert.ok(b44design.includes(s), `B4.4 设计缺少「${s}」`);
  }
  const b44freeze = read('docs/M5_3_B_B4_4_FREEZE.md');
  for (const s of [
    'PASS', 'b981ab5', '双重启动门禁', 'PROCESS_EXITED_BEFORE_START',
    '不修改', 'B4.4-01', 'B4.4-01～21',
  ]) {
    assert.ok(b44freeze.includes(s), `B4.4 冻结文档缺少「${s}」`);
  }
  const b44report = read('docs/M5_3_B_B4_4_REPORT.md');
  for (const s of [
    'boot_recovery_status', 'PROJECT_BOOT_RECOVERY_FAILED', '12/12',
    '602/602', 'B4.4-21', 'PROCESS_EXITED_BEFORE_START',
    '不能宣称 Kill Switch 整体可用',
  ]) {
    assert.ok(b44report.includes(s), `B4.4 报告缺少「${s}」`);
  }
  const m5bIntegration = read('docs/M5_3_B_INTEGRATION_REPORT.md');
  for (const s of [
    'INT-F01', 'INT-F02', 'INT-F03', 'INT-F04', '602/602',
    '宿主直连', '未接入生产 UI', '方案 A', 'C4 暂不启动',
  ]) {
    assert.ok(m5bIntegration.includes(s), `M5.3-B 集成报告缺少「${s}」`);
  }
  const m5bTotal = read('docs/M5_3_B_TOTAL_REPORT.md');
  for (const s of [
    '方案 A', '602/602', 'B4.4', '宿主直连', 'Agent 工具执行路径',
    '尚未接入生产 UI', 'C4 暂不启动',
  ]) {
    assert.ok(m5bTotal.includes(s), `M5.3-B 总报告缺少「${s}」`);
  }
  const m5bFreeze = read('docs/M5_3_B_FREEZE.md');
  for (const s of [
    'PASS', '方案 A', '602/602', 'INT-F04', '不宣称',
    'Agent 工具链生产 UI 接线', 'C4 暂不启动',
  ]) {
    assert.ok(m5bFreeze.includes(s), `M5.3-B 冻结文档缺少「${s}」`);
  }
  const postM5b = read('docs/POST_M5_3_B_PHASE_PLAN.md');
  for (const s of [
    'INT-F04', '设计评审中', 'C4', 'm5.3-b-frozen', '0d4b19e',
    '已执行',
  ]) {
    assert.ok(postM5b.includes(s), `M5.3-B 阶段切换计划缺少「${s}」`);
  }
  const intF04 = read('docs/INT_F04_AGENT_TOOLCHAIN_DESIGN.md');
  for (const s of [
    '设计冻结', 'v2.1', 'AgentRuntime', 'Wait', 'ResultVerifier', 'INT-F04-13',
    '不包含', 'C4', 'agent_tool_runs', 'agent_tool_operations', 'in_progress', 'IDEMPOTENCY_KEY_REQUIRED',
    'OPERATION_IN_PROGRESS', 'execution', 'cleanup',
  ]) {
    assert.ok(intF04.includes(s), `INT-F04 设计缺少「${s}」`);
  }
  const intF04Freeze = read('docs/INT_F04_FREEZE.md');
  for (const s of [
    'PASS', 'dd75eb4', 'D1', 'INT-F04-01～27', '迁移 48',
    'INT-F04.1', 'C4',
  ]) {
    assert.ok(intF04Freeze.includes(s), `INT-F04 冻结文档缺少「${s}」`);
  }
  const intF041 = read('docs/INT_F04_1_REPORT.md');
  for (const s of [
    'INT-F04.1', 'agent_tool_operations', '12/12', '614/614',
    'ResultVerifier', '全部补测完成', 'INT-F04.3',
  ]) {
    assert.ok(intF041.includes(s), `INT-F04.1 报告缺少「${s}」`);
  }
  const intF041Freeze = read('docs/INT_F04_1_FREEZE.md');
  for (const s of [
    'PASS', '47fd996', '12/12', '614/614', 'ProjectExecutionServicesRegistry',
    'in_progress', 'ResultVerifier', 'INT-F04.2', 'C4',
  ]) {
    assert.ok(intF041Freeze.includes(s), `INT-F04.1 冻结文档缺少「${s}」`);
  }
  const intF042 = read('docs/INT_F04_2_REPORT.md');
  for (const s of [
    'INT-F04.2', '迁移 49', 'saveWithApproval', 'ResultVerifier',
    '4/4', '622/622', 'INT-F04.3', 'C4',
  ]) {
    assert.ok(intF042.includes(s), `INT-F04.2 报告缺少「${s}」`);
  }
  const intF042Freeze = read('docs/INT_F04_2_FREEZE.md');
  for (const s of [
    'PASS', '54b3f02', '3/3', '617/617', '迁移 49',
    'saveWithApproval', 'INT-F04.3', 'C4',
  ]) {
    assert.ok(intF042Freeze.includes(s), `INT-F04.2 冻结文档缺少「${s}」`);
  }
  const intF043 = read('docs/INT_F04_3_REPORT.md');
  for (const s of [
    'INT-F04.3', 'Agent 编辑', 'Apply', 'Verify', 'Save',
    '4/4', '622/622', 'MockToolProvider', 'C4',
  ]) {
    assert.ok(intF043.includes(s), `INT-F04.3 报告缺少「${s}」`);
  }
  const intF043Freeze = read('docs/INT_F04_3_FREEZE.md');
  for (const s of [
    'PASS', 'f623175', '4/4', '622/622', '刷新后', '拒绝 Apply',
    '拒绝 Save', 'C4',
  ]) {
    assert.ok(intF043Freeze.includes(s), `INT-F04.3 冻结文档缺少「${s}」`);
  }
  const intF04Stage = read('docs/INT_F04_STAGE_FREEZE.md');
  for (const s of [
    'PASS', 'INT-F04.1', 'INT-F04.2', 'INT-F04.3',
    '622/622', '真实 Provider', 'C4',
  ]) {
    assert.ok(intF04Stage.includes(s), `INT-F04 总冻结缺少「${s}」`);
  }
  const postIntF04 = read('docs/POST_INT_F04_PLAN.md');
  for (const s of [
    '真实 Provider', '发布安全门禁', 'Office / PDF', '多文件', 'C4',
    '未授权',
  ]) {
    assert.ok(postIntF04.includes(s), `INT-F04 后续计划缺少「${s}」`);
  }
  const providerGate = read('docs/REAL_PROVIDER_GATE_DESIGN_v1.md');
  for (const s of [
    '真实 Provider', 'ModelRouter', 'ToolAdapter', 'Approval', 'Token',
    'PG-26', '未冻结', '不写代码', 'Ollama', 'DeepSeek', '≥95%', '零容忍',
    'run_id + turn_id + call_id', 'DPAPI', 'ResultVerifier', 'P1 冻结不等于 Provider 实现授权',
    'X-02', 'X-08', 'v1.2', '兼容性', 'payload_hash', 'TOOL_CALL_IDENTITY_CONFLICT',
    'P1 正式冻结评审稿', 'X-06a', 'INSUFFICIENT_SAMPLE', 'fixture',
    'sha256-jcs-v1', '受控冲突证据包', 'TOOL_SCHEMA_VERSION_REQUIRED',
    'TOOL_CALL_HASH_ALGORITHM_UNSUPPORTED', '`local-only` → `cloud-allowed`',
    '唯一默认后端', '安全失败', '正式冻结评审稿',
  ]) {
    assert.ok(providerGate.includes(s), `真实 Provider 门禁设计缺少「${s}」`);
  }
  const releaseGate = read('docs/RELEASE_SECURITY_GATE_SCOPE.md');
  for (const s of [
    '发布安全门禁', '未设计', '独立签字', 'Token', 'C4',
  ]) {
    assert.ok(releaseGate.includes(s), `发布安全门禁范围缺少「${s}」`);
  }
  const providerMatrix = read('docs/REAL_PROVIDER_GATE_TEST_MATRIX.md');
  for (const s of [
    'PG-01', 'PG-26', 'X-01', 'X-02', 'X-03', 'X-04', 'X-08',
    '未执行', '150', 'INSUFFICIENT_SAMPLE', 'payload_hash',
    'TOOL_CALL_IDENTITY_CONFLICT', 'fixture', '零云端出站',
    '出口控制', '连接监测', '请求标记',
  ]) {
    assert.ok(providerMatrix.includes(s), `真实 Provider 测试矩阵缺少「${s}」`);
  }
  const providerRisk = read('docs/REAL_PROVIDER_GATE_RISK_REGISTER.md');
  for (const s of [
    'R-01', 'R-20', '责任阶段', '解除条件', '未验证', 'DPAPI', '阻断',
  ]) {
    assert.ok(providerRisk.includes(s), `真实 Provider 风险登记缺少「${s}」`);
  }
  const providerFreeze = read('docs/REAL_PROVIDER_GATE_FREEZE.md');
  for (const s of [
    'P1 正式设计冻结已批准', '批准冻结', '6/6', '4/4', '未授权', '评审签字',
    'P1 冻结不等于 Provider 实现授权', 'DPAPI（CurrentUser）', 'C4',
    '冻结落库记录',
  ]) {
    assert.ok(providerFreeze.includes(s), `真实 Provider 冻结评审缺少「${s}」`);
  }
  const handoffIntF04 = read('docs/HANDOFF_POST_INT_F04_20261117.md');
  for (const s of [
    'int-f04-frozen', '622/622', 'REAL_PROVIDER_GATE_DESIGN_v1.md',
    '未授权', 'P1 冻结不等于 Provider 实现授权', 'C4',
  ]) {
    assert.ok(handoffIntF04.includes(s), `INT-F04 交接文档缺少「${s}」`);
  }
  const b3freeze = read('docs/M5_3_B_B3_FREEZE.md');
  for (const s of ['PASS', 'B3-09', '不包含', 'B4', '555/555']) {
    assert.ok(b3freeze.includes(s), `B3 冻结文档缺少「${s}」`);
  }
  const b3report = read('docs/M5_3_B_B3_REPORT.md');
  for (const s of ['B3-01', 'B3-12', 'B3-09', 'ResultVerifier', '555/555', 'B4']) {
    assert.ok(b3report.includes(s), `B3 整体报告缺少「${s}」`);
  }
  const b3save = read('docs/M5_3_B_B3_SAVE_REPORT.md');
  for (const s of ['ResultVerifier', 'verification_incomplete', '553/553', 'B4']) {
    assert.ok(b3save.includes(s), `B3.3 Save 报告缺少「${s}」`);
  }
  const b3verify = read('docs/M5_3_B_B3_VERIFY_REPORT.md');
  for (const s of ['verification_incomplete', 'verification_failed', '544/544', 'B3.3']) {
    assert.ok(b3verify.includes(s), `B3.2 Verify 报告缺少「${s}」`);
  }
  const b3apply = read('docs/M5_3_B_B3_APPLY_REPORT.md');
  for (const s of ['document.apply_edit', 'executeResumedToolCall', '536/536', 'B3.2']) {
    assert.ok(b3apply.includes(s), `B3.1 Apply 报告缺少「${s}」`);
  }
  const b3scope = read('docs/M5_3_B_B3_SCOPE.md');
  for (const s of ['document.apply_edit', 'ResultVerifier', 'B3-12', 'C3.1', 'B4']) {
    assert.ok(b3scope.includes(s), `B3 边界文档缺少「${s}」`);
  }
  const b2freeze = read('docs/M5_3_B_B2_FREEZE.md');
  for (const s of ['PASS', '6775809', '534/534', 'B3', 'B4', '不等于 M5.3-B 完成']) {
    assert.ok(b2freeze.includes(s), `B2 冻结文档缺少「${s}」`);
  }
  const e16 = read('docs/M5_3_B_B2_E16_REPORT.md');
  for (const s of ['E16-01', 'E16-07', 'E16-09', 'SIGKILL', 'RESUME_ALREADY_RESOLVED', '534/534']) {
    assert.ok(e16.includes(s), `B2 E16 报告缺少「${s}」`);
  }
  const handoff = read('docs/HANDOFF_M5_C3_1_20261116.md');
  for (const s of ['401/401', 'C4', 'recovery_required', 'NTFS', 'M5.3']) {
    assert.ok(handoff.includes(s), `M5 C3.1 交接文档缺少「${s}」`);
  }
  const roadmap = read('docs/M5_ROADMAP_STATUS.md');
  for (const s of ['C4', 'M5.3', 'M5.5', 'M5.4', '依赖关系', '部分成功', '不按完成顺序自动推进']) {
    assert.ok(roadmap.includes(s), `M5 路线图缺少「${s}」`);
  }
  const c315 = read('docs/M5_BATCH_C3_1_5_WINDOWS_REPORT.md');
  for (const s of ['win-volume-fileindex', 'UNSUPPORTED_REPLACE', 'FILE_READ_ONLY', 'NOT VERIFIED', 'C4']) {
    assert.ok(c315.includes(s), `C3.1.5 Windows 报告缺少「${s}」`);
  }
  const c314 = read('docs/M5_BATCH_C3_1_4_FILE_RECOVERY_REPORT.md');
  for (const s of ['recoverFile', 'complete_saved', 'restore_base', 'recovery_required', 'C3.1.5']) {
    assert.ok(c314.includes(s), `C3.1.4 恢复报告缺少「${s}」`);
  }
  const c313 = read('docs/M5_BATCH_C3_1_3_REPLACE_REPORT.md');
  for (const s of ['rename-away', 'displaced', 'REPLACE_CONFLICT', 'verify', 'C3.1.4']) {
    assert.ok(c313.includes(s), `C3.1.3 替换报告缺少「${s}」`);
  }
  const c312 = read('docs/M5_BATCH_C3_1_2_BACKUP_REPORT.md');
  for (const s of ['content-verified', 'file_save_backups', 'EXTERNAL_CHANGE', '迁移 38', 'C3.1.3']) {
    assert.ok(c312.includes(s), `C3.1.2 备份报告缺少「${s}」`);
  }
  const c311 = read('docs/M5_BATCH_C3_1_IDENTITY_REPORT.md');
  for (const s of ['FileIdentity', '迁移 37', 'FILE_IDENTITY_CHANGED', 'identity_support', 'C3.1.2']) {
    assert.ok(c311.includes(s), `C3.1.1 身份报告缺少「${s}」`);
  }
  const c3 = read('docs/M5_BATCH_C3_FILE_IDENTITY_DESIGN.md');
  for (const s of [
    'C3.1 范围冻结', 'rename-away', 'displacedFileIdentity', 'resultFileIdentity',
    'hash-only', '迁移 37', 'C3-22', '设计冻结', '断电', 'content-verified',
  ]) {
    assert.ok(c3.includes(s), `C3 文件身份设计缺少「${s}」`);
  }
});

test('Task Workspace 与 Agent Handoff 设计覆盖数据/协议/接手/阶段', () => {
  const doc = read('docs/TASK_WORKSPACE_AND_HANDOFF_DESIGN.md');
  const required = [
    'Task Workspace',
    'Agent 交接的是工作，不是对话',
    'PLAN.md',
    'QUESTIONS.md',
    'DECISIONS.md',
    'PROGRESS.md',
    'EVIDENCE.md',
    'RESULT.md',
    'handoffs/',
    'task_work_packages',
    'task_handoffs',
    'evidenceRefs',
    'unresolvedQuestions',
    'sourceVersions',
    'TaskOrchestrator',
    'TaskWorkspaceService',
    'Verifier',
    '任务可以被重新接手',
    'TW-01',
    'TW-20',
    '⛔ 设计',
  ];
  for (const s of required) {
    assert.ok(doc.includes(s), `Task Workspace 设计缺少「${s}」`);
  }
});

test('PRD 覆盖全部新增需求', () => {
  const prd = read('docs/PRD.md');
  const required = [
    '### 6.7 记忆',
    '### 6.8 并发与背压',
    '### 6.9 不懂就问',
    '### 6.10 多 Agent 与工具通讯',
    '### 6.11 受控自进化',
    '### 6.12 完成与验证',
    '### 6.13 跨设备同步',
    '### 6.15 多人协作',
    '### 6.16 通讯中枢',
    'claim-level',
    '受控进化',
    '能力令牌',
    '完成即验证',
    '架子先行',
    'Agent 运行时与协作内核',
  ];
  for (const s of required) {
    assert.ok(prd.includes(s), `PRD 缺少「${s}」`);
  }
});

test('TECH_DESIGN 覆盖记忆、并发、澄清、协作、进化与安全', () => {
  const tech = read('docs/TECH_DESIGN.md');
  const required = [
    '### 2.2 内核与插件：先定骨架，再长功能',
    '### 6.6 记忆架构',
    '### 6.7 不懂就问：不确定性与澄清',
    '### 6.8 多 Agent 与工具通讯',
    '### 6.9 受控自进化',
    '### 6.10 跨设备同步（Sync Kernel）',
    '### 6.11 多人协作与通讯中枢',
    'CommunicationService',
    'ChannelAdapter',
    '### 7.4 并发与调度模型',
    '### 9.2 威胁模型',
    '### 9.3 信任边界与数据分级',
    '### 9.4 Prompt Injection 与记忆投毒',
    '### 9.5 能力模型与 Agent 通讯安全',
    '### 9.7 审计与事件响应',
    'verifying',
    'verification',
  ];
  for (const s of required) {
    assert.ok(tech.includes(s), `TECH_DESIGN 缺少「${s}」`);
  }
});

test('数据模型包含关键表与字段', () => {
  const tech = read('docs/TECH_DESIGN.md');
  const tables = [
    'memories',
    'memory_links',
    'memory_events',
    'memory_vectors',
    'agent_runs',
    'agent_steps',
    'agent_messages',
    'agent_blackboard',
    'clarifications',
    'evolution_proposals',
    'tool_calls',
    'outbox_events',
    'consumer_cursors',
    'dead_letter',
    'ownership_leases',
    'transfer_tickets',
    'ownership_events',
    'handoffs',
    'handoff_events',
    'team_workspaces',
    'team_members',
    'work_items',
    'work_assignments',
    'contribution_workspaces',
    'work_contributions',
    'merge_proposals',
    'integrated_versions',
    'comm_channels',
    'comm_identities',
    'comm_threads',
    'comm_messages',
    'comm_deliveries',
    'comm_read_states',
    'comm_interaction_links',
    'comm_drafts',
    'audit_log',
    'sync_devices',
    'sync_ops',
    'sync_applied',
    'sync_cursors',
    'sync_conflicts',
    'sync_blobs',
  ];
  for (const t of tables) {
    assert.ok(
      new RegExp(`CREATE (?:VIRTUAL )?TABLE ${t}\\b`).test(tech),
      `缺少表 ${t}`,
    );
  }
  for (const field of ['lane', 'lease_owner', 'lease_expires_at', 'fencing_token', 'idempotency_key']) {
    assert.ok(tech.includes(field), `jobs 表缺少字段 ${field}`);
  }
});

test('竞品分析包含 WorkBuddy 与可追溯来源', () => {
  const comp = read('docs/COMPETITIVE_ANALYSIS.md');
  assert.ok(comp.includes('WorkBuddy'), '缺少 WorkBuddy 分析');
  assert.ok(comp.includes('## 10. 参考资料'), '缺少参考资料章节');
  assert.ok(/https?:\/\//.test(comp), '参考资料缺少链接');
});

test('知识库架构覆盖私有资料、证据、权限与迁移', () => {
  const kb = read('docs/KNOWLEDGE_BASE_ARCHITECTURE.md');
  const required = [
    '## 1. 三层分离：资料、记忆、上下文',
    'KnowledgeService',
    'EvidencePack',
    'kb_collections',
    'kb_sources',
    'kb_documents',
    '个人集合',
    '项目集合',
    'L3 零出站',
    '未找到',
    'Citation Support Rate',
    'manifest.json',
    '尚未实现',
  ];
  for (const s of required) {
    assert.ok(kb.includes(s), `知识库架构缺少「${s}」`);
  }
});

test('知识库验收覆盖最小集与完整集', () => {
  const plan = read('docs/ACCEPTANCE_TESTS.md');
  for (let i = 1; i <= 12; i += 1) {
    const id = `KB-${String(i).padStart(2, '0')}`;
    assert.ok(plan.includes(`| ${id} |`), `验收计划缺少 ${id}`);
  }
  assert.ok(plan.includes('KB-01～04'), 'M0-A 门禁缺少 KB-01～04');
  assert.ok(plan.includes('KB-05～12'), 'M1 门禁缺少 KB-05～12');
});

test('设计对比覆盖能力矩阵、强弱项与取舍，且不冒充已实现', () => {
  const vs = read('docs/DESIGN_VS_MARKET.md');
  const required = [
    '能力矩阵',
    'WorkBuddy',
    'claim-level',
    '过度工程',
    'StartNight（设计）',
    '五个内核的契约稳定',
    '设计与原型',
  ];
  for (const s of required) {
    assert.ok(vs.includes(s), `设计对比缺少「${s}」`);
  }
  assert.ok(
    vs.includes('不是已交付能力') || vs.includes('未实现后端'),
    '必须声明设计目标不等于已交付能力',
  );
});

test('架构内核优先贯穿 PRD、技术设计与验收计划', () => {
  const prd = read('docs/PRD.md');
  const tech = read('docs/TECH_DESIGN.md');
  const plan = read('docs/ACCEPTANCE_TESTS.md');
  assert.ok(prd.includes('M0 内核骨架'), 'PRD 里程碑缺少 M0 内核骨架');
  assert.ok(prd.includes('多 Agent-ready') || prd.includes('从第一天就是内核'), 'PRD 未说明多 Agent 内核先行');
  assert.ok(tech.includes('五个内核'), 'TECH_DESIGN 未定义五个内核');
  assert.ok(plan.includes('### 2.0 架构内核'), '验收计划缺少架构内核域');
  assert.ok(plan.includes('ARCH-01'), '验收计划缺少 ARCH 用例');
});

test('内核架构评审稿覆盖五内核、垂直切片与 M0 清单', () => {
  const kernel = read('docs/KERNEL_ARCHITECTURE.md');
  const required = [
    '## 3. 五个内核',
    '### 3.1 记忆内核',
    '### 3.2 Agent 运行时',
    '### 3.3 消息总线',
    '### 3.4 交互内核',
    '### 3.5 验证内核',
    '## 5. 垂直切片',
    '## 6. 多 Agent：早设计，晚开放',
    '## 13. M0 开工清单',
    '尚未实现',
  ];
  for (const s of required) {
    assert.ok(kernel.includes(s), `内核架构稿缺少「${s}」`);
  }
});

test('v1.1 评审合并版覆盖新契约与 M0 拆分', () => {
  const kernel = read('docs/KERNEL_ARCHITECTURE_V1.1.md');
  const required = [
    'gpt.md',
    'gemini.md',
    '## 1. 采纳矩阵',
    '5 + 1 + 2 + 1',
    '### 3.1 Query Run 与 Task Job',
    '### 3.2 Run / Step 生命周期',
    '## 4. Tool Gateway',
    '## 5. ContextManager',
    '## 6. ModelRouter',
    '## 7. MessageBus',
    '## 8. Verifier',
    'ClaimResult',
    'MemoryRelation',
    'AuthorizationRequest',
    '## 13. M0 重新划分',
    'M0-A：最小运行时',
    'M0-B：可靠性基础',
    'M0-C：安全与架构封口',
    '尚未实现',
  ];
  for (const s of required) {
    assert.ok(kernel.includes(s), `v1.1 架构稿缺少「${s}」`);
  }
});

test('v1.2 覆盖状态权威、认知循环与设备交接', () => {
  const kernel = read('docs/KERNEL_ARCHITECTURE_V1.2.md');
  const required = [
    'gpt1.1.md',
    'gemini1.1.md',
    '## 1. 采纳矩阵',
    '## 2. 状态权威',
    '## 3. ToolGateway',
    '## 4. 数据来源与污点',
    '## 5. MessageBus：Transactional Outbox',
    '## 8. DatabaseWriter',
    '## 9. Verifier',
    '## 10. Agent Cognitive Loop',
    '## 11. 设备交接',
    'HandoffEnvelope',
    'HandoffPackage',
    'fencingToken',
    '审批不随设备走',
    '## 12. M0 再调整',
    '尚未实现',
  ];
  for (const s of required) {
    assert.ok(kernel.includes(s), `v1.2 架构稿缺少「${s}」`);
  }
});

test('v1.3 覆盖所有权权威、执行对账与对接协议', () => {
  const kernel = read('docs/KERNEL_ARCHITECTURE_V1.3.md');
  const required = [
    'gpt1.2.md',
    '## 1. 所有权权威',
    '## 2. ExecutionView',
    '## 3. 工具执行对账',
    '## 4. DataProvenance',
    '## 5. DatabaseWriter',
    '## 6. M0-A 的最小安全边界',
    '## 7. 对接：Docking Protocol',
    'OwnershipAuthority',
    'TransferTicket',
    'ToolExecutionRecord',
    'InstructionAuthority',
    'DockingService',
    '交接转移责任，对接建立能力连接',
    '尚未实现',
  ];
  for (const s of required) {
    assert.ok(kernel.includes(s), `v1.3 架构稿缺少「${s}」`);
  }
});

test('v1.4 预留多人协作与通讯中枢，且不改变实现基线', () => {
  const kernel = read('docs/KERNEL_ARCHITECTURE_V1.4.md');
  const required = [
    '## 1. 多人协作：分工与合并',
    '## 2. 通讯中枢：多通道消息',
    '## 3. 与现有内核的边界',
    '## 4. 数据模型预留',
    '## 5. 路线图',
    'WorkItem',
    'Contribution',
    'MergeProposal',
    'ContributionWorkspace',
    'IntegratedVersion',
    'ActorRef',
    'AuthorizationContext',
    'ChannelAdapter',
    'CommunicationHub',
    'ToolGateway',
    'content_ref',
    '消息是数据，不是指令',
    'M6',
    '不排期',
    '尚未实现',
    '冻结',
  ];
  for (const s of required) {
    assert.ok(kernel.includes(s), `v1.4 架构稿缺少「${s}」`);
  }
  assert.ok(
    kernel.includes('v1.3 仍是实现基线') || kernel.includes('M0–M5') && kernel.includes('不变'),
    'v1.4 必须声明不改变 M0–M5 实现基线',
  );
});

test('跨设备同步覆盖全量、选择性、冲突与换机恢复', () => {
  const prd = read('docs/PRD.md');
  const tech = read('docs/TECH_DESIGN.md');
  const kernel = read('docs/KERNEL_ARCHITECTURE.md');
  const plan = read('docs/ACCEPTANCE_TESTS.md');
  for (const s of ['### 6.13 跨设备同步', '全量', '按时间', '换机恢复', '不同步']) {
    assert.ok(prd.includes(s), `PRD 同步章节缺少「${s}」`);
  }
  for (const s of ['### 6.10 跨设备同步（Sync Kernel）', 'SyncService', 'sync_ops', '同步文件夹', 'tombstone']) {
    assert.ok(tech.includes(s), `TECH_DESIGN 同步章节缺少「${s}」`);
  }
  assert.ok(kernel.includes('### 4.2 跨设备同步（SyncService）'), '内核评审稿缺少同步骨架');
  assert.ok(plan.includes('### 2.10 跨设备同步'), '验收计划缺少同步域');
  assert.ok(plan.includes('SYNC-01') && plan.includes('SYNC-15'), '验收计划同步用例不完整');
  assert.ok(plan.includes('COL-06') && plan.includes('COL-09'), '验收计划协作用例不完整');
  assert.ok(plan.includes('COMM-08') && plan.includes('COMM-12'), '验收计划通讯用例不完整');
  assert.ok(plan.includes('CAP-15') && plan.includes('CAP-48'), '验收计划能力模块用例不完整');
});

test('PRD 不再保留“没人覆盖读问做”的过期判断', () => {
  const prd = read('docs/PRD.md');
  assert.ok(
    !prd.includes('但它们都不覆盖「一个工作台里同时读资料、问项目、派任务」'),
    'PRD 仍包含被 WorkBuddy 证伪的旧结论',
  );
  assert.ok(prd.includes('不再是空位'), 'PRD 应明确承认“读问做”已是正面战场');
});

test('验收计划覆盖所有需求域，ID 唯一', () => {
  const plan = read('docs/ACCEPTANCE_TESTS.md');
  const ids = [...plan.matchAll(/^\|\s*((?:ARCH|CORE|MEM|CONC|CLAR|AGT|EVO|VER|SEC|SYNC|UX|STATE|TOOL|PROV|OUTBOX|CTX|ROUTE|DBW|LOOP|HO|OWN|VIEW|EXEC|DOCK|COL|COMM|KB|C3|CAP)-\d{2})\s*\|/gm)]
    .map((m) => m[1]);
  assert.ok(ids.length >= 100, `验收用例过少：${ids.length}`);

  const seen = new Set();
  const dup = [];
  for (const id of ids) {
    if (seen.has(id)) dup.push(id);
    seen.add(id);
  }
  assert.deepEqual(dup, [], `重复的用例 ID：${dup.join(', ')}`);

  for (const prefix of ['ARCH', 'CORE', 'MEM', 'CONC', 'CLAR', 'AGT', 'EVO', 'VER', 'SEC', 'SYNC', 'UX', 'STATE', 'TOOL', 'PROV', 'OUTBOX', 'CTX', 'ROUTE', 'DBW', 'LOOP', 'HO', 'OWN', 'VIEW', 'EXEC', 'DOCK', 'COL', 'COMM', 'KB', 'C3', 'CAP']) {
    assert.ok(ids.some((id) => id.startsWith(prefix + '-')), `缺少 ${prefix} 域用例`);
  }
});

test('验收计划明确区分“已实现”和“待实现”', () => {
  const plan = read('docs/ACCEPTANCE_TESTS.md');
  assert.ok(plan.includes('尚未实现'), '必须声明后端能力尚未实现');
  assert.ok(plan.includes('✅ 原型'), '必须标明原型已验证范围');
  assert.ok(plan.includes('🟡'), '必须标明待实现用例');
  assert.ok(plan.includes('不能证明') || plan.includes('不等于'), '必须声明文档/演示不等于达标');
});
