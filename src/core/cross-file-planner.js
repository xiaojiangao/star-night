const CODE_EXT = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.go', '.rs',
  '.java', '.kt', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.rb',
]);

const THEME_DEFS = [
  {
    key: 'budget',
    label: '预算',
    patterns: ['预算', '金额', '成本', '费用', '报价'],
    queries: ['预算 金额 备注 汇报口径 差异 冲突'],
    requiredSources: ['xlsx', 'pptx-notes'],
    answerAny: ['预算', '金额', '成本', '费用'],
  },
  {
    key: 'scope',
    label: '交付范围',
    patterns: ['交付范围', '范围', '交付', '包含', '不包含'],
    queries: ['交付范围 本期 包含 不包含 移动端'],
    requiredSources: ['docx'],
    answerAny: ['交付范围', '范围', '移动端', '报表导出'],
  },
  {
    key: 'auth',
    label: '登录鉴权',
    patterns: ['登录', '鉴权', '认证', 'token', 'login', 'auth'],
    queries: ['登录 鉴权 login refreshToken verifyCallback token'],
    requiredSources: ['code', 'markdown'],
    answerAny: ['登录', '鉴权', 'token', 'refresh', 'verifyCallback', '验签'],
  },
  {
    key: 'risk',
    label: '风险',
    patterns: ['风险', '阻塞', '未完成', '问题', '阻塞项'],
    queries: ['风险 未完成 阻塞 验签'],
    requiredSources: ['pptx'],
    answerAny: ['风险', '未完成', '阻塞', '验签'],
  },
];

function extOf(file) {
  const match = /\.([A-Za-z0-9]+)$/.exec(String(file ?? ''));
  return match ? `.${match[1].toLowerCase()}` : '';
}

export function evidenceSourceKind(item) {
  const ext = extOf(item.file);
  if (ext === '.xlsx') return 'xlsx';
  if (ext === '.pptx') {
    return String(item.anchor ?? item.locator ?? '').endsWith(':notes') ? 'pptx-notes' : 'pptx';
  }
  if (ext === '.docx') return 'docx';
  if (ext === '.md' || ext === '.markdown') return 'markdown';
  if (CODE_EXT.has(ext)) return 'code';
  return ext.replace(/^\./, '') || 'other';
}

export function detectTaskPlan(question) {
  const text = String(question ?? '');
  const themes = THEME_DEFS
    .filter((theme) => theme.patterns.some((pattern) => text.includes(pattern)))
    .map((theme) => ({
      key: theme.key,
      label: theme.label,
      queries: theme.queries.slice(),
      requiredSources: theme.requiredSources.slice(),
      answerAny: theme.answerAny.slice(),
    }));
  if (themes.length < 2) return null;
  return { themes };
}

export function planCoverage(theme, evidence) {
  const sources = new Set(evidence.map(evidenceSourceKind));
  const missingSources = theme.requiredSources.filter((source) => !sources.has(source));
  return {
    status: missingSources.length ? 'partial' : 'complete',
    sources: [...sources].sort(),
    missingSources,
    reason: missingSources.length
      ? `缺少任务要求来源：${missingSources.join('、')}`
      : '任务要求来源已覆盖。',
  };
}

function evidenceKey(item) {
  return String(item.chunkId ?? `${item.file}|${item.locator ?? item.anchor ?? ''}`);
}

export async function applyCrossFilePlan({ question, evidence, search }) {
  const plan = detectTaskPlan(question);
  if (!plan || typeof search !== 'function') {
    return { evidence, plan: null, records: [] };
  }
  const anchors = new Set(evidence.map(evidenceKey));
  const records = [];
  let nextId = evidence.reduce((max, item) => {
    const match = /^E(\d+)$/.exec(String(item.evidenceId ?? ''));
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0) + 1;

  for (const theme of plan.themes) {
    const before = planCoverage(theme, evidence);
    if (before.status === 'complete') continue;
    const record = {
      theme: theme.key,
      label: theme.label,
      missingSourcesBefore: before.missingSources,
      queries: [],
      addedEvidenceIds: [],
      addedLocators: [],
      warnings: [],
    };
    for (const query of theme.queries) {
      const hits = await search(query, 6);
      record.queries.push(query);
      for (const hit of hits) {
        const key = evidenceKey(hit);
        if (anchors.has(key)) continue;
        anchors.add(key);
        const added = { ...hit, evidenceId: `E${nextId}` };
        nextId += 1;
        evidence.push(added);
        record.addedEvidenceIds.push(added.evidenceId);
        record.addedLocators.push(added.locator ?? added.anchor ?? null);
      }
    }
    const after = planCoverage(theme, evidence);
    record.missingSourcesAfter = after.missingSources;
    if (after.status !== 'complete') {
      record.warnings.push(`主题「${theme.label}」仍缺少来源：${after.missingSources.join('、')}`);
    }
    records.push(record);
  }

  return {
    evidence,
    plan,
    records,
  };
}
