import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const design = readFileSync(path.join(repoRoot, 'docs/P2_PROVIDER_CONTRACT_DESIGN.md'), 'utf8');
const caseTable = design.split('## 10.')[1].split('## 11.')[0];
const rows = caseTable
  .split(/\r?\n/)
  .filter((line) => /^\|\s*P2-C-\d{2}\s*\|/.test(line))
  .map((line) => {
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    return { id: cells[0], point: cells[1], expected: cells[2] };
  });

const staticIds = new Set([
  'P2-C-01', 'P2-C-09', 'P2-C-11', 'P2-C-15', 'P2-C-18',
  'P2-C-20', 'P2-C-22', 'P2-C-23', 'P2-C-24', 'P2-C-25',
  'P2-C-29', 'P2-C-31', 'P2-C-32', 'P2-C-39',
]);

const circuitBreakerIds = new Set([
  'P2-C-38', 'P2-C-44', 'P2-C-45', 'P2-C-51', 'P2-C-52',
]);

const turnStateIds = new Set([
  'P2-C-46', 'P2-C-53', 'P2-C-54', 'P2-C-55', 'P2-C-56',
]);

// These overrides describe what the existing test actually asserts, not the
// design goal that the test has not yet verified.
const expectedOverrides = {
  'P2-C-01': '设计文本声明 Provider surface 仅含 generate/generateStream/generateToolTurn，并禁止执行/审批/Claim 方法；当前只做文本匹配。',
  'P2-C-10': '自定义 parse 对完整 JSON 返回 true、对截断 JSON 返回 false；该用例没有调用 harness 或契约行为。',
  'P2-C-20': 'tests/p2-contract 下的 .mjs 文件不包含 node:http/https/net/dns/tls 导入或 fetch 调用；这是静态源码扫描。',
  'P2-C-22': '设计文本包含 Adapter 只报告重复候选、Kernel 裁决；duplicateReport 结果不含 payloadHash。',
  'P2-C-32': '设计文本包含 ModelRouter、EndpointResolver、ProviderTransport、Kernel、审计等责任主体；不验证运行时职责。',
  'P2-C-39': '设计文本包含 Run/Wait/Checkpoint 和恢复复用规则；不验证恢复实现。',
  'P2-C-44': '一次 recordFailure 后 failures 长度为 1；不验证重试/并发下逻辑请求只结算一次。',
  'P2-C-45': '两个独立 CircuitBreaker 实例状态互不影响；不验证生产隔离键 provider+endpoint+protocol。',
  'P2-C-52': '同一时刻只有一个 probe 租约；错误 token 不生效；显式 expireProbe 后回到 open；不覆盖过期未清理的迟到成功。',
  'P2-C-53': '同一 TurnState 上第二个 acquireSend 失败；不模拟恢复者接管 prepared 记录。',
  'P2-C-56': 'persistToolCalls 回调抛异常后内存状态仍为 response_persisted；不证明数据库事务回滚。',
};

const limitationOverrides = {
  'P2-C-06': '已用 G2 test-only JCS 固定向量与独立差分验证规范化路径；本用例只覆盖给定输入，不验证生产 Provider 实现。',
  'P2-C-07': '已用 G2 test-only JCS 固定向量与独立差分验证规范化路径；本用例只覆盖给定输入，不验证生产 Provider 实现。',
  'P2-C-10': '自证式测试，不证明流式 ToolCall 契约。',
  'P2-C-20': '仅确认测试源码未出现网络 API 引用；不证明运行时绝对无网络。',
  'P2-C-21': '已用 G2 test-only JCS 固定向量与独立差分验证规范化路径；本用例只覆盖给定输入，不验证生产 Provider 实现。',
  'P2-C-26': '只检查 DeepSeek 证据字段结构，没有真实 DeepSeek 证据。',
  'P2-C-32': '仅确认设计文本包含责任主体；不证明 Locality 运行时职责已验证。',
  'P2-C-37': '已用 G2 test-only JCS 固定向量与独立差分验证规范化路径；本用例只覆盖给定输入，不验证生产 Provider 实现。',
  'P2-C-39': '仅确认设计文本包含持久化位置关键词；不证明恢复机制已完整验证。',
  'P2-C-40': '已用 G2 test-only JCS 固定向量与独立差分验证规范化路径；本用例只覆盖给定输入，不验证生产 Provider 实现。',
  'P2-C-42': '仅证明 Mock Endpoint 分类；不证明真实代理、DNS 或 Socket Peer 安全。',
  'P2-C-43': '仅证明 Mock Endpoint 分类；不证明真实 DNS、Socket Peer 或 redirect 安全。',
  'P2-C-44': '已用 test-only 逻辑请求终态结算验证重试只计一次；不证明真实 Provider 重试、真实并发或生产并发安全。',
  'P2-C-45': '已用 test-only Registry 验证 provider+endpoint+protocol 键隔离；不证明真实 Provider/Endpoint 进程级隔离。',
  'P2-C-46': '仅证明 TurnState 内存状态转换；不证明真实 SIGKILL 或重启恢复。',
  'P2-C-47': '已用 G2 test-only JCS 固定向量与独立差分验证规范化路径；本用例只覆盖给定输入，不验证生产 Provider 实现。',
  'P2-C-52': '未覆盖过期但未清理的 Probe 迟到成功；该反例待 G3。',
  'P2-C-53': '当前只验证同一内存对象先到先得；恢复者接管待 G3。',
  'P2-C-54': '仅证明 TurnState 内存状态转换；不证明真实进程恢复。',
  'P2-C-55': '仅证明 TurnState 内存状态转换；不证明真实持久化恢复。',
  'P2-C-56': '仅验证内存回调失败；Mock 事务 all-or-nothing 待 G3，真实 DB 未验证。',
};

function metaFor(row) {
  const isStatic = staticIds.has(row.id);
  const stateModel = turnStateIds.has(row.id)
    ? 'TurnState in-memory reference'
    : circuitBreakerIds.has(row.id)
      ? 'CircuitBreaker in-memory reference'
      : 'none';
  const transactionModel = row.id === 'P2-C-56'
    ? 'none (Mock transaction model pending G3)'
    : 'none';

  return {
    preconditions: isStatic
      ? '设计文档和测试源码处于冻结基线；无外部 I/O'
      : '测试初始化后的内存/Mock 状态；无外部 I/O',
    steps: `执行 ${row.id} 的测试函数并运行其现有断言`,
    expected: expectedOverrides[row.id] ?? row.expected,
    limitations: limitationOverrides[row.id]
      ?? (isStatic
        ? '仅检查设计文本或源码字符串，不证明运行时行为。'
        : '仅证明 test-only 参考 harness 在给定输入下的行为；不证明生产实现、真实网络、真实进程崩溃或真实数据库事务。'),
    mock_state_model: stateModel,
    mock_transaction_model: transactionModel,
  };
}

export const caseMetadata = Object.fromEntries(rows.map((row) => [row.id, metaFor(row)]));

if (rows.length !== 56 || Object.keys(caseMetadata).length !== 56) {
  throw new Error(`expected 56 P2 case metadata entries, got ${rows.length}`);
}
