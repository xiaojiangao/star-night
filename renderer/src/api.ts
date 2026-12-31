export interface ProjectFile {
  rel_path: string;
  display_path?: string | null;
  collection_id?: string | null;
  collection_name?: string | null;
  ext: string;
  size: number;
  mtime: number;
  index_status: string;
  index_error: string | null;
  index_warnings?: string | null;
  indexWarnings?: string[];
  partial?: boolean;
  chunk_count: number;
}

export interface RunRow {
  id: string;
  question: string;
  model: string;
  status: string;
  started_at: number;
  finished_at: number | null;
}

export interface JobVerification {
  kind?: string;
  passed?: boolean;
  outcome?: string;
  checks?: { name: string; passed: boolean; detail?: string }[];
  evidence?: Record<string, unknown>;
  verifiedAt?: number;
}

export interface IndexJob {
  state: string;
  verification?: JobVerification | null;
  progress?: { index?: number; total?: number; file?: string | null };
  stats?: {
    files: number;
    chunks: number;
    errors: number;
    indexed: number;
    skipped: number;
    removed: number;
  } | null;
  error?: string | null;
  startedAt?: number;
  finishedAt?: number | null;
}

export interface ProjectSummary {
  root: string;
  name: string;
  dbPath?: string;
  rules?: boolean;
  counts: {
    files: number;
    ready: number;
    chunks: number;
    personalFiles?: number;
    personalChunks?: number;
  };
  indexJob: IndexJob | null;
  latestJob: IndexJob | null;
  files: ProjectFile[];
  personalFiles?: ProjectFile[];
  runs: RunRow[];
}

export interface Evidence {
  evidenceId: string;
  chunkId: string;
  file: string;
  locator: string;
  page?: number | null;
  startLine?: number | null;
  endLine?: number | null;
  heading?: string | null;
  quote: string;
  rank?: number;
  injection?: { suspicious: boolean; matches: { id: string; excerpt: string }[] } | null;
  provenance?: { trust?: string } | null;
  sources?: { file: string; locator: string; chunkId: string }[];
  dedupedCount?: number;
  conflictsWith?: string[];
  version?: string | null;
  staleVersion?: boolean;
  sourceKind?: 'production' | 'test' | 'design' | null;
  evidenceType?: string | null;
  relationSummary?: string;
  relations?: unknown[];
  impact?: { role: string; key: string } | null;
}

export interface Citation {
  evidenceId: string;
  chunkId: string;
  file: string;
  locator: string;
  quote: string;
  supported: boolean;
  reason?: string | null;
}

export interface Claim {
  text: string;
  status: 'confirmed' | 'inferred' | 'unknown';
  support: 'supported' | 'contradicted' | 'not_found';
  citations: { evidenceId?: string | null; file: string; locator: string; quote: string; supported: boolean }[];
}

export interface ClarificationOption {
  id: string;
  label: string;
  value: string;
  recommended?: boolean;
  default?: boolean;
  confirmHighRisk?: boolean;
}

export interface ClarificationCard {
  id: string;
  kind: 'ambiguous' | 'high-risk' | 'limit';
  originalQuestion?: string;
  question: string;
  options: ClarificationOption[];
  blocking?: boolean;
  allowsDefault?: boolean;
  assumption?: string;
  preview?: { status: string; evidenceCount: number; files: string[] };
}

export interface ImpactItem {
  level: 'direct' | 'indirect';
  kind: string;
  file: string;
  line: number;
  caller: string;
  callerOwner?: string | null;
  callee: string;
  receiver?: string | null;
  sourceKind: 'production' | 'test' | 'design';
  certainty: 'confirmed' | 'possible';
  reason?: string;
  depth?: number;
  via?: string;
}

export interface ImpactResult {
  target: {
    kind: string;
    file: string;
    name: string;
    sourceKind: string;
    symbols?: Array<{ name: string; kind: string; owner?: string | null; line: number; params?: string; returns?: string }>;
  };
  counts: {
    directProduction: number;
    directTest: number;
    indirectProduction: number;
    features: number;
    risks: number;
    blindSpots: number;
  };
  direct: ImpactItem[];
  indirect: ImpactItem[];
  dependencies: {
    imports: Array<{ file: string; line: number; importedName: string; localName: string; sourceKind: string }>;
    factories: string[];
    classes: string[];
  };
  features: Array<{
    name: string;
    file: string;
    line: number;
    depth: number;
    certainty: string;
    routes: Array<{ path: string; line: number; file: string }>;
  }>;
  risks: Array<{ kind: string; level: string; title: string; detail: string }>;
  blindSpots: string[];
  designReferences?: Array<{ file: string; line: number; marker: string }>;
}

export interface AskResult {
  runId: string;
  chat?: boolean;
  clarify?: ClarificationCard | null;
  answer: string;
  citations: Citation[];
  claims?: Claim[];
  claimSummary?: { confirmed: number; inferred: number; unknown: number };
  assumption?: string | null;
  verification: {
    status: string;
    reasons?: string[];
    kind?: string;
    dimensions?: {
      targetBinding?: { status: string; target?: string | null };
      sourceValidity?: { status: string };
      citationIntegrity?: { status: string };
      answerSupport?: { status: string };
    };
  };
  intent?: string;
  target?: string | null;
  candidates?: string[];
  action?: { type: string; path: string; format?: string } | null;
  scope?: {
    root: string;
    excludes?: string[];
    excludeNames?: string[];
    includeDefaultExcludes?: boolean;
    defaultExcludeNames?: string[];
  } | null;
  evidence: Evidence[];
  model?: string;
  impact?: ImpactResult | null;
  memories?: { id: string; type: string; content: string }[];
  pending?: boolean;
  message?: string;
  pendingDisambiguation?: {
    id: string;
    status: string;
    target: string;
    candidates: Array<{ index: number; path: string; status: string }>;
    expiresAt: number;
  } | null;
  searched?: {
    scope: string;
    keywords: string[];
    scopeExtended?: boolean;
    pendingResolution?: { pendingId: string; index: number; path: string };
  };
}

export interface TodoItem {
  id: string;
  title: string;
  notes?: string | null;
  status: 'open' | 'done';
  priority: number;
  dueAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ReminderItem {
  id: string;
  todoId?: string | null;
  title: string;
  dueAt: number;
  status: string;
  notifiedAt?: number | null;
}

export interface EvolutionProposal {
  id: string;
  kind: string;
  risk: 'low' | 'medium' | 'high';
  status: string;
  title: string;
  sourceSamples: { ref?: string; quote?: string; [key: string]: unknown }[];
  diff: unknown;
  evaluation: { regressionSet?: string; score?: number } | null;
  metrics: { baseline?: number; candidate?: number } | null;
  artifact: { kind?: string; target?: string } | null;
  error?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DockCapability {
  name: string;
  version?: string;
  description?: string;
  risk: 'low' | 'medium' | 'high' | 'critical';
  dataClassification: 'L0' | 'L1' | 'L2' | 'L3';
  approval?: 'none' | 'per_call' | 'session';
  idempotency?: 'none' | 'key' | 'query';
  reconciliation?: string;
  compensation?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
}

export interface DockSession {
  id: string;
  kind: 'tool' | 'agent' | 'workspace' | 'service';
  name: string;
  endpoint?: string | null;
  identity?: string | null;
  trust: string;
  status: string;
  contract?: Record<string, unknown>;
  capabilities: DockCapability[];
  scopes: string[];
  lastError?: string | null;
  authorizedAt?: number | null;
  expiresAt?: number | null;
}

export interface RegistryEntryView {
  id: string;
  kind: 'tool' | 'peer-agent' | 'worker-node';
  name: string;
  group?: string;
  version?: string;
  protocol: 'mcp-stdio' | 'mcp-http' | 'a2a' | 'local-worker' | string;
  endpoint?: string | null;
  tags: string[];
  dataKeys: string[];
  trust: 'unverified' | 'verified' | 'trusted' | 'blocked' | string;
  status: 'online' | 'degraded' | 'offline';
  latencyMs?: number | null;
  activeTaskCount?: number;
  lastHeartbeatAt?: number | null;
  lastError?: string | null;
}

export interface DiagnosticIssueView {
  code: string;
  owner: 'local' | 'peer';
  endpoint?: string | null;
  schemaPath?: string | null;
  expected?: string | null;
  actual?: string | null;
}

export interface ContractSessionView {
  id: string;
  localSystem: string;
  peerAgentId: string;
  contractDigest: string;
  state:
    | 'draft'
    | 'negotiating'
    | 'testing'
    | 'fixing_local'
    | 'retesting'
    | 'passed'
    | 'conflict_escalated';
  round: number;
  maxRounds: number;
  frozen: boolean;
  pendingIssues: DiagnosticIssueView[];
  escalationReason?: string | null;
  updatedAt: number;
}

export interface ProviderProfile {
  id: string;
  name: string;
  provider: 'mock' | 'ollama' | 'anthropic' | 'openai' | 'deepseek';
  model: string;
  baseUrl?: string;
  configured: boolean;
  builtin?: boolean;
  hasKey?: boolean;
  hasAuthToken?: boolean;
  keyMasked?: string | null;
  keyError?: boolean;
}

export interface ProviderProfiles {
  initialized: boolean;
  defaultProfileId: string | null;
  profiles: ProviderProfile[];
  providers?: { name: string; label: string; configured: boolean; defaultModel?: string }[];
}

export interface KnowledgeCollection {
  id: string;
  name: string;
  kind: 'project' | 'personal' | 'topic' | 'session';
  sensitivity: string;
  documentCount?: number;
  chunkCount?: number;
}

export interface FileContent {
  type: 'text' | 'pdf' | 'docx' | 'table';
  content?: string;
  pages?: { page: number; text: string }[];
  blocks?: import('./pure').DocxBlock[];
  worksheets?: import('./pure').XlsxSheet[];
  slides?: import('./pure').PptxSlide[];
  slideCount?: number;
  sheets?: string[];
  sheet?: string | null;
  rows?: number;
  status?: string;
  warnings?: string[];
  error?: string;
  size?: number;
  mtime?: number;
  hash?: string;
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((data as { error?: string }).error || `请求失败（HTTP ${response.status}）`);
  }
  return data as T;
}

export async function requestAskStream(
  payload: Record<string, unknown>,
  onToken: (delta: string) => void,
  onPending: (message: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<AskResult> {
  const response = await fetch('/api/ask/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  const type = response.headers.get('content-type') || '';
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `请求失败（HTTP ${response.status}）`);
  }
  if (!type.includes('text/event-stream')) {
    const data = await response.json().catch(() => ({}));
    if ((data as { pending?: boolean }).pending) {
      await onPending((data as { message?: string }).message || '正在建立索引…');
      return requestAskStream(payload, onToken, onPending, signal);
    }
    return data as AskResult;
  }

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: AskResult | null = null;
  let failure: string | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let separator = buffer.indexOf('\n\n');
    while (separator >= 0) {
      const block = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      separator = buffer.indexOf('\n\n');
      let event = 'message';
      const dataLines: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(dataLines.join('\n'));
      } catch {
        continue;
      }
      if (event === 'token') onToken(String(parsed.delta || ''));
      else if (event === 'done') result = parsed as unknown as AskResult;
      else if (event === 'error') failure = String(parsed.error || '生成失败');
    }
  }
  if (failure) throw new Error(failure);
  if (!result) throw new Error('流式回答未正常结束。');
  return result;
}


/** Ordinary conversation never waits for or reads a project index. */
export async function requestChatStream(payload: Record<string, unknown>, onToken: (delta: string) => void, signal?: AbortSignal): Promise<AskResult> {
  const response = await fetch('/api/chat/stream', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload), signal,
  });
  const type = response.headers.get('content-type') || '';
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `请求失败（HTTP ${response.status}）`);
  }
  if (!type.includes('text/event-stream')) return await response.json() as AskResult;
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '', result: AskResult | null = null, failure: string | null = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let separator = buffer.indexOf('\\n\\n');
    while (separator >= 0) {
      const block = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      separator = buffer.indexOf('\\n\\n');
      let event = 'message';
      const dataLines: string[] = [];
      for (const line of block.split('\\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(dataLines.join('\\n')); } catch { continue; }
      if (event === 'token') onToken(String(parsed.delta || ''));
      else if (event === 'done') result = parsed as unknown as AskResult;
      else if (event === 'error') failure = String(parsed.error || '生成失败');
    }
  }
  if (failure) throw new Error(failure);
  if (!result) throw new Error('聊天流式响应未正常结束。');
  return result;
}
