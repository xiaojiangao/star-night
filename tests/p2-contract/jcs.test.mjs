import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  canonicalJson,
  deepSeekEvidence,
  historicalHashDecision,
  jcsDigest,
  payloadHash,
  runRecordedCase,
  schemaSnapshot,
} from './harness.mjs';
import { referenceCanonicalize } from './jcs-reference.mjs';

const ALGORITHM = 'sha256-jcs-v1';
const PREFIX = `${ALGORITHM}:`;

function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

function digest(text) {
  return `${PREFIX}${sha256Text(text)}`;
}

// Fixed vectors. Expected canonical output and SHA-256 were determined
// independently before execution (RFC 8785 examples plus hand-checked values,
// hashed outside the implementation under test).
const VECTORS = [
  {
    name: 'UTF-16 code unit key ordering with astral character',
    input: { a: 1, '\u{1F600}': 2, '\uE000': 3 },
    canonical: '{"a":1,"\u{1F600}":2,"\uE000":3}',
    sha256: '8043baa23995777ba780997c1db8282dbe99a54db473636cd9ff149f37e4853e',
  },
  {
    name: 'JCS string escaping, UTF-8 output, no normalization',
    input: { s: '\u0000\u0008\u0009\u000A\u000C\u000D\u001F"\\/€\u2028' },
    canonical: '{"s":"\\u0000\\b\\t\\n\\f\\r\\u001f\\"\\\\/€\u2028"}',
    sha256: 'f7e87030acf4ac02a67b445628a88210a4841f2d57b04e6cb9f2d9a2198b9b3c',
  },
  {
    name: 'ECMAScript number serialization boundaries',
    input: { n: [0, -0, 1, -1, 1.5, 1e21, 1e-7, 5e-324, Number.MAX_SAFE_INTEGER] },
    canonical: '{"n":[0,0,1,-1,1.5,1e+21,1e-7,5e-324,9007199254740991]}',
    sha256: '4a0ddc72c83fe5735d164a92e52d3934114f7b0571ca5786f9205be6c2366bd6',
  },
  {
    name: 'nested objects sorted and array order preserved',
    input: { z: [3, 1, 2], nested: { b: true, a: null } },
    canonical: '{"nested":{"a":null,"b":true},"z":[3,1,2]}',
    sha256: '483bc0dd80a6c2cbde839a3ae4c6fc68a7f75f0f81393607ee99e51bc73a4c1b',
  },
];

const PAYLOAD_SHA256 = '7ec8c3bdd3f311ff2a883e4e5838e780abc9bf2717334d80996b3a1335ee7f8f';
const SCHEMA_SHA256 = '0a07f79ab752dc25345856186cd510aa04fbfa95359a48f99b09f12437ad5ca5';
const PARAMETER_PROFILE_SHA256 = '2843624c8827f2f0d21f2b2e51d06106e5b6dc89362c5534ff8a17482410a957';

const META_BASE = {
  verification_level: 'mock',
  claim_scope: 'test_only_jcs_implementation',
  mock_state_model: 'none',
  mock_transaction_model: 'none',
  limitations: '仅验证 test-only JCS 实现（固定向量与独立差分）；不验证生产 Provider 实现，不构成 P2-C 通过，不验证 TurnState、持久化状态机或历史恢复。',
};

function selfTest(id, name, preconditions, steps, expected, fn) {
  test(`${id} ${name}`, async () => runRecordedCase(id, {
    ...META_BASE,
    name,
    preconditions,
    steps,
    expected,
  }, fn));
}

selfTest(
  'G2-JCS-01',
  'fixed vectors produce independent canonical output and SHA-256',
  '固定向量在测试执行前已确定；不调用被测实现生成预期值',
  '对每个固定向量执行 canonicalJson 与 jcsDigest，并与预先固定的 canonical 文本和 SHA-256 比较',
  '四组固定向量的 canonical 输出与 SHA-256 全部匹配',
  () => {
    for (const vector of VECTORS) {
      assert.equal(canonicalJson(vector.input), vector.canonical, vector.name);
      assert.equal(jcsDigest(vector.input), digest(vector.canonical), vector.name);
      assert.equal(digest(vector.canonical), `${PREFIX}${vector.sha256}`, vector.name);
    }
  },
);

selfTest(
  'G2-JCS-02',
  'payload envelope uses fixed canonical form and key order independence',
  'payloadHash 输入为已解析的 arguments 对象、tool_name 字符串与 tool_schema_version 字符串',
  '构造同一 payload 的不同键顺序、数组顺序变化与三个信封字段变化，比较 payloadHash',
  '相同语义不同键顺序 hash 相同；数组顺序与三个信封字段任一变化 hash 不同；固定向量匹配',
  () => {
    const ordered = payloadHash('file.read', { path: 'A', options: { b: 2, a: 1 } }, '1');
    const reordered = payloadHash('file.read', { options: { a: 1, b: 2 }, path: 'A' }, '1');
    const expected = `${PREFIX}${PAYLOAD_SHA256}`;

    assert.equal(ordered, expected);
    assert.equal(reordered, expected);

    assert.notEqual(
      payloadHash('file.read', { items: [1, 2] }, '1'),
      payloadHash('file.read', { items: [2, 1] }, '1'),
    );
    assert.notEqual(ordered, payloadHash('file.write', { path: 'A', options: { b: 2, a: 1 } }, '1'));
    assert.notEqual(ordered, payloadHash('file.read', { path: 'A', options: { b: 3, a: 1 } }, '1'));
    assert.notEqual(ordered, payloadHash('file.read', { path: 'A', options: { b: 2, a: 1 } }, '2'));
  },
);

selfTest(
  'G2-JCS-03',
  'payload, schema snapshot and DeepSeek parameter hash share one canonicalizer',
  '三条 hash 路径均调用同一 JCS 规范化器；输入结构互不混淆',
  '比较 payloadHash、schemaSnapshot、deepSeekEvidence 的固定摘要与 jcsDigest 直接计算值',
  '三条路径固定摘要匹配，且分别等于对各自语义输入结构的 jcsDigest',
  () => {
    const payload = { tool_name: 'file.read', arguments: { path: 'A', options: { b: 2, a: 1 } }, tool_schema_version: '1' };
    assert.equal(payloadHash('file.read', { path: 'A', options: { b: 2, a: 1 } }, '1'), jcsDigest(payload));
    assert.equal(jcsDigest(payload), `${PREFIX}${PAYLOAD_SHA256}`);

    const toolDefinition = {
      name: 'file.read',
      description: 'read',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      toolVersion: '1',
      snapshotId: 's1',
    };
    const [snapshot] = schemaSnapshot([toolDefinition]);
    const visible = {
      name: toolDefinition.name,
      description: toolDefinition.description,
      inputSchema: toolDefinition.inputSchema,
    };
    assert.equal(snapshot.contentDigest, jcsDigest(visible));
    assert.equal(snapshot.contentDigest, `${PREFIX}${SCHEMA_SHA256}`);

    assert.equal(deepSeekEvidence().parameter_profile_hash, `${PREFIX}${PARAMETER_PROFILE_SHA256}`);
    assert.equal(
      deepSeekEvidence().parameter_profile_hash,
      jcsDigest({ max_tokens: 4096, stream: false, temperature: 0, top_p: 1 }),
    );
  },
);

selfTest(
  'G2-JCS-04',
  'non-conforming JSON data model inputs are rejected, not coerced',
  '对 undefined、NaN、Infinity、孤立代理项、BigInt、函数、Symbol、非纯对象、稀疏数组与循环引用逐项调用',
  '执行 canonicalJson 与 payloadHash，并检查 ContractError code',
  '全部输入被明确拒绝，且不会静默转换为其他 JSON 值',
  () => {
    const rejected = [
      [undefined, 'JCS_UNSUPPORTED_TYPE'],
      [NaN, 'JCS_NON_FINITE'],
      [Infinity, 'JCS_NON_FINITE'],
      [-Infinity, 'JCS_NON_FINITE'],
      ['\uD800', 'JCS_LONE_SURROGATE'],
      ['\uDC00', 'JCS_LONE_SURROGATE'],
      [{ '\uD800': 1 }, 'JCS_LONE_SURROGATE'],
      [{ nested: '\uDFFF' }, 'JCS_LONE_SURROGATE'],
      [1n, 'JCS_UNSUPPORTED_TYPE'],
      [() => {}, 'JCS_UNSUPPORTED_TYPE'],
      [Symbol('s'), 'JCS_UNSUPPORTED_TYPE'],
      [new Date(0), 'JCS_UNSUPPORTED_TYPE'],
      [new Map(), 'JCS_UNSUPPORTED_TYPE'],
      [new (class Example {})(), 'JCS_UNSUPPORTED_TYPE'],
      [[1, , 3], 'JCS_UNSUPPORTED_TYPE'],
      [{ a: undefined }, 'JCS_UNSUPPORTED_TYPE'],
      [{ a: NaN }, 'JCS_NON_FINITE'],
    ];
    for (const [value, code] of rejected) {
      assert.throws(() => canonicalJson(value), (error) => error.code === code, String(code));
    }

    const cyclic = { a: 1 };
    cyclic.self = cyclic;
    assert.throws(() => canonicalJson(cyclic), (error) => error.code === 'JCS_CYCLE');

    assert.throws(
      () => payloadHash('', { path: 'A' }, '1'),
      (error) => error.code === 'TOOL_CALL_PAYLOAD_INVALID',
    );
    assert.throws(
      () => payloadHash('file.read', { path: 'A' }),
      (error) => error.code === 'TOOL_CALL_PAYLOAD_INVALID',
    );
    assert.throws(
      () => payloadHash('file.read', { path: 'A' }, ''),
      (error) => error.code === 'TOOL_CALL_PAYLOAD_INVALID',
    );
    assert.throws(
      () => payloadHash('file.read', '{"path":"A"}', '1'),
      (error) => error.code === 'TOOL_CALL_ARGUMENTS',
    );
    assert.throws(
      () => payloadHash('file.read', ['A'], '1'),
      (error) => error.code === 'TOOL_CALL_ARGUMENTS',
    );
    assert.throws(
      () => payloadHash('file.read', { n: 2 ** 53 }, '1'),
      (error) => error.code === 'TOOL_CALL_PAYLOAD_INVALID',
    );
    assert.doesNotThrow(() => payloadHash('file.read', { n: Number.MAX_SAFE_INTEGER }, '1'));
  },
);

selfTest(
  'G2-JCS-05',
  'missing, explicit null and explicit default arguments stay distinct',
  'arguments 内部可选属性在 Schema 允许前提下有缺失、null、显式默认值三种形态',
  '分别计算三种形态的 payloadHash，并比较是否相同',
  '三种形态 hash 两两不同；信封字段缺失则拒绝',
  () => {
    const missing = payloadHash('file.read', { path: 'A' }, '1');
    const explicitNull = payloadHash('file.read', { path: 'A', mode: null }, '1');
    const explicitDefault = payloadHash('file.read', { path: 'A', mode: 'default' }, '1');

    assert.notEqual(missing, explicitNull);
    assert.notEqual(missing, explicitDefault);
    assert.notEqual(explicitNull, explicitDefault);

    assert.notEqual(
      payloadHash('file.read', { options: { a: 1 } }, '1'),
      payloadHash('file.read', { options: { a: 1, b: null } }, '1'),
    );
  },
);

selfTest(
  'G2-JCS-06',
  'independent reference implementation matches on all differential fixtures',
  '独立参考实现不 import、不调用被测实现；fixture 覆盖排序、转义、数字、嵌套与 Unicode',
  '对每个 fixture 比较 canonicalJson 与 referenceCanonicalize，并比较参考输出的 SHA-256',
  '差分结果为 0',
  () => {
    const fixtures = [
      ...VECTORS.map((vector) => vector.input),
      { '€': 'euro', '\uE000': 'private', '\u{1F600}': 'emoji', a: [true, false, null] },
      { nested: { z: [1.5, -0, 2e-3], a: { b: 'x' } }, empty: {} },
      { paths: ['A', 'B', 'C'], flags: [true, false], note: 'quote " backslash \\ slash /' },
      { unicode: '中文字符', control: '\u0001\u001f', separators: '\u2028\u2029' },
      { tool_name: 'file.read', arguments: { path: 'A' }, tool_schema_version: '1' },
    ];

    for (const fixture of fixtures) {
      const actual = canonicalJson(fixture);
      const reference = referenceCanonicalize(fixture);
      assert.equal(actual, reference);
      assert.equal(jcsDigest(fixture), digest(reference));
    }
  },
);

selfTest(
  'G2-JCS-07',
  'historical algorithm fixtures are read without silent recomputation',
  '固定历史记录 fixture 携带写入时算法标识与 digest；不修改 TurnState 或持久化逻辑',
  '调用 historicalHashDecision，并比较决策前后 fixture 的 JSON 文本',
  '支持的算法返回 compare 且 recomputed=false；不支持的算法与缺失算法安全拒绝，不伪造兼容结果',
  () => {
    const record = {
      identity: 'provider:YQ',
      payload_hash_algorithm: ALGORITHM,
      payload_hash: `${PREFIX}${PAYLOAD_SHA256}`,
      tool_schema_version: '1',
    };
    const before = JSON.stringify(record);
    const decision = historicalHashDecision(record);

    assert.equal(decision.action, 'compare');
    assert.equal(decision.algorithm, ALGORITHM);
    assert.equal(decision.payload_hash, record.payload_hash);
    assert.equal(decision.recomputed, false);
    assert.equal(JSON.stringify(record), before);

    const unsupported = historicalHashDecision({ ...record, payload_hash_algorithm: 'sha256-jcs-v9' });
    assert.equal(unsupported.action, 'reject');
    assert.equal(unsupported.code, 'TOOL_CALL_HASH_ALGORITHM_UNSUPPORTED');
    assert.equal(unsupported.recomputed, false);

    const missing = historicalHashDecision({ payload_hash: record.payload_hash });
    assert.equal(missing.action, 'reject');
    assert.equal(missing.code, 'TOOL_CALL_HASH_ALGORITHM_UNSUPPORTED');
    assert.equal(missing.recomputed, false);
  },
);

selfTest(
  'G2-JCS-08',
  'schema version upgrade does not rewrite a persisted payload hash',
  '固定历史记录绑定 tool_schema_version=1 与写入时 digest；新版本参数不触碰旧记录',
  '计算 v1 与 v2 payloadHash 并比较；对旧记录执行历史决策后检查记录未变',
  'v1 与 v2 hash 不同；旧记录算法标识与 digest 保持原值；不静默重算',
  () => {
    const v1 = payloadHash('file.read', { path: 'A' }, '1');
    const v2 = payloadHash('file.read', { path: 'A' }, '2');
    assert.notEqual(v1, v2);

    const persisted = {
      payload_hash_algorithm: ALGORITHM,
      payload_hash: v1,
      tool_schema_version: '1',
    };
    const before = JSON.stringify(persisted);
    historicalHashDecision(persisted);

    assert.equal(JSON.stringify(persisted), before);
    assert.equal(persisted.payload_hash_algorithm, ALGORITHM);
    assert.equal(persisted.payload_hash, v1);
  },
);

selfTest(
  'G2-JCS-09',
  'object properties must be enumerable data properties without symbol keys',
  '构造 getter、setter、非枚举属性、Symbol 属性及嵌套 getter 对象',
  '对 canonicalJson 与 referenceCanonicalize 分别调用，并检查 getter 未被调用',
  '被测实现返回 JCS_UNSUPPORTED_TYPE，参考实现拒绝，且 getter 调用次数为 0',
  () => {
    let getterCalls = 0;

    const withGetter = {};
    Object.defineProperty(withGetter, 'dynamic', {
      enumerable: true,
      get() {
        getterCalls += 1;
        return 1;
      },
    });

    const withSetter = {};
    Object.defineProperty(withSetter, 'dynamic', {
      enumerable: true,
      set() {},
    });

    const hidden = {};
    Object.defineProperty(hidden, 'hidden', { enumerable: false, value: 1 });

    const symbolKeyed = {};
    symbolKeyed[Symbol('hidden')] = 1;

    const nestedGetter = { inner: withGetter };

    const negativeInputs = [withGetter, withSetter, hidden, symbolKeyed, nestedGetter];
    for (const input of negativeInputs) {
      assert.throws(
        () => canonicalJson(input),
        (error) => error.code === 'JCS_UNSUPPORTED_TYPE',
      );
      assert.throws(() => referenceCanonicalize(input));
    }
    assert.equal(getterCalls, 0);
  },
);

selfTest(
  'G2-JCS-10',
  'arrays only allow enumerable data properties at valid indices',
  '构造额外属性、Symbol 属性、显式 undefined、非枚举索引、accessor 索引、非规范数字字符串键与嵌套数组额外属性',
  '对 canonicalJson 与 referenceCanonicalize 分别调用，并检查 accessor 未被调用',
  '被测实现返回 JCS_UNSUPPORTED_TYPE，参考实现拒绝，且 accessor 调用次数为 0',
  () => {
    let accessorCalls = 0;

    const extra = [1, 2];
    extra.extra = 3;

    const symbolArray = [1];
    symbolArray[Symbol('hidden')] = 2;

    const explicitUndefined = [1, undefined, 3];

    const nonEnumerableIndex = [1];
    Object.defineProperty(nonEnumerableIndex, '1', { enumerable: false, value: 2 });

    const accessorIndex = [1];
    Object.defineProperty(accessorIndex, '1', {
      enumerable: true,
      get() {
        accessorCalls += 1;
        return 2;
      },
    });

    const nonCanonicalIndex = [1];
    nonCanonicalIndex['01'] = 2;

    const nested = { list: [1, 2] };
    nested.list.extra = 3;

    const negativeInputs = [
      extra,
      symbolArray,
      explicitUndefined,
      nonEnumerableIndex,
      accessorIndex,
      nonCanonicalIndex,
      nested,
    ];
    for (const input of negativeInputs) {
      assert.throws(
        () => canonicalJson(input),
        (error) => error.code === 'JCS_UNSUPPORTED_TYPE',
      );
      assert.throws(() => referenceCanonicalize(input));
    }
    assert.equal(accessorCalls, 0);
  },
);

selfTest(
  'G2-JCS-11',
  'payload, schema snapshot and parameter profile expose fixed canonical text',
  '使用与固定摘要相同的语义输入结构',
  '直接断言 canonicalJson 的 literal 输出',
  '三条路径的 canonical 文本与固定预期完全一致',
  () => {
    const payload = {
      tool_name: 'file.read',
      arguments: { path: 'A', options: { b: 2, a: 1 } },
      tool_schema_version: '1',
    };
    assert.equal(
      canonicalJson(payload),
      '{"arguments":{"options":{"a":1,"b":2},"path":"A"},"tool_name":"file.read","tool_schema_version":"1"}',
    );

    const visible = { name: 'file.read', description: 'read', inputSchema: { type: 'object' } };
    assert.equal(
      canonicalJson(visible),
      '{"description":"read","inputSchema":{"type":"object"},"name":"file.read"}',
    );

    const profile = { max_tokens: 4096, stream: false, temperature: 0, top_p: 1 };
    assert.equal(
      canonicalJson(profile),
      '{"max_tokens":4096,"stream":false,"temperature":0,"top_p":1}',
    );
  },
);

selfTest(
  'G2-JCS-12',
  'NFC and NFD forms are not normalized',
  '同一可见字符的预组合形式与基字符加组合符形式',
  '分别计算 canonical 与 jcsDigest',
  '两种形式 canonical 文本与 SHA-256 均不同，且分别匹配独立固定值',
  () => {
    const nfc = { x: 'é' };
    const nfd = { x: 'é' };
    assert.equal(canonicalJson(nfc), '{"x":"é"}');
    assert.equal(canonicalJson(nfd), '{"x":"é"}');
    assert.notEqual(canonicalJson(nfc), canonicalJson(nfd));
    assert.equal(
      jcsDigest(nfc),
      `${PREFIX}97f06f396a709c3a29824e1cc794eeb98e2d1a262d7d455439d286d42803f0fe`,
    );
    assert.equal(
      jcsDigest(nfd),
      `${PREFIX}35f78b22a07442667ba77286cd2cccc03ee4dba5431d5bf183a3d3984a99e5b2`,
    );
    assert.notEqual(jcsDigest(nfc), jcsDigest(nfd));
  },
);

selfTest(
  'G2-JCS-13',
  'object keys use JCS escaping',
  '对象键包含引号、反斜杠与控制字符',
  '计算 canonical 与 jcsDigest，并与独立固定值比较',
  '键的 canonical 转义与 SHA-256 匹配固定预期',
  () => {
    const input = { 'a"b': 1, 'c\\d': 2, 'e\u0001f': 3 };
    const expected = '{"a\\"b":1,"c\\\\d":2,"e\\u0001f":3}';
    assert.equal(canonicalJson(input), expected);
    assert.equal(
      jcsDigest(input),
      `${PREFIX}b3189cdffa1a0966347e6de398965007b40562ee77aa76deae9146911b95916b`,
    );
  },
);

selfTest(
  'G2-JCS-14',
  'null-prototype plain objects are accepted',
  'Object.create(null) 上的可枚举数据属性',
  '执行 canonicalJson 与 referenceCanonicalize',
  '两者输出一致且为固定 canonical 文本',
  () => {
    const input = Object.create(null);
    input.b = 2;
    input.a = 1;
    const expected = '{"a":1,"b":2}';
    assert.equal(canonicalJson(input), expected);
    assert.equal(referenceCanonicalize(input), expected);
  },
);
