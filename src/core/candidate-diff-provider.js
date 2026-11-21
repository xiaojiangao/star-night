import { textHash } from './search-replace-diff.js';

export class CandidateGenerationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CandidateGenerationError';
    this.code = code;
  }
}

function normalizeRelativePath(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\/+/, '');
}

function extractJson(text) {
  const trimmed = String(text ?? '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1].trim() : trimmed;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new CandidateGenerationError('CANDIDATE_JSON_INVALID', '模型没有返回 JSON 对象。');
  }
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch (error) {
    throw new CandidateGenerationError(
      'CANDIDATE_JSON_INVALID',
      `模型返回的 JSON 无法解析：${error.message}`,
    );
  }
}

function validatePayload(payload, files, maxEditsPerFile) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.files)) {
    throw new CandidateGenerationError(
      'CANDIDATE_SCHEMA_INVALID',
      '模型返回缺少 files 数组。',
    );
  }
  if (!payload.files.length) return [];

  const byPath = new Map(files.map((file) => [file.path, file]));
  const seen = new Set();
  const out = [];
  for (const item of payload.files) {
    const relPath = normalizeRelativePath(item?.path);
    if (!relPath || !byPath.has(relPath)) {
      throw new CandidateGenerationError(
        'CANDIDATE_PATH_INVALID',
        `模型返回了提案范围外的文件：${relPath || '(空)'}`,
      );
    }
    if (seen.has(relPath)) {
      throw new CandidateGenerationError(
        'CANDIDATE_PATH_DUPLICATE',
        `模型重复返回文件：${relPath}`,
      );
    }
    seen.add(relPath);
    if (Object.prototype.hasOwnProperty.call(item, 'diff')) {
      throw new CandidateGenerationError(
        'CANDIDATE_PROTOCOL_INVALID',
        `候选协议只接受 Search/Replace edits，不接受 unified diff：${relPath}`,
      );
    }
    const file = byPath.get(relPath);
    if (String(item.fileHash ?? '') !== file.fileHash) {
      throw new CandidateGenerationError(
        'CANDIDATE_FILE_HASH_MISMATCH',
        `模型返回的 fileHash 与提供的基线不一致：${relPath}`,
      );
    }
    if (!Array.isArray(item.edits) || item.edits.length === 0) {
      throw new CandidateGenerationError(
        'CANDIDATE_EDITS_REQUIRED',
        `模型没有为文件提供 Search/Replace edits：${relPath}`,
      );
    }
    if (item.edits.length > maxEditsPerFile) {
      throw new CandidateGenerationError(
        'CANDIDATE_EDITS_TOO_MANY',
        `${relPath} 的 edits 超过上限 ${maxEditsPerFile}。`,
      );
    }
    const edits = item.edits.map((edit) => {
      const search = typeof edit?.search === 'string' ? edit.search : '';
      const replace = typeof edit?.replace === 'string' ? edit.replace : null;
      if (!search || replace === null) {
        throw new CandidateGenerationError(
          'CANDIDATE_EDIT_INVALID',
          `${relPath} 存在缺少 search/replace 的 edit。`,
        );
      }
      return {
        search,
        replace,
        reason: edit.reason ? String(edit.reason).slice(0, 500) : null,
      };
    });
    out.push({ path: relPath, fileHash: file.fileHash, edits });
  }
  return out;
}

export function buildCandidatePrompt({ proposal, files, maxEditsPerFile }) {
  const system = [
    'You generate one controlled code-change candidate.',
    'Return ONLY a JSON object. Do not return Markdown fences, unified diff syntax, or commentary.',
    'Schema:',
    '{"files":[{"path":"<relative path>","fileHash":"<sha256 from input>","edits":[{"search":"<exact unique substring>","replace":"<replacement>","reason":"<short reason>"}]}]}',
    'Rules:',
    '- Only edit files listed in allowedFiles.',
    '- Use the exact fileHash supplied for that file.',
    '- Copy search text character-for-character from the supplied content: preserve exact indentation, spacing, and newlines. Do not re-indent or reformat it.',
    '- search must be an exact substring of the supplied content, occur exactly once, and not overlap another edit.',
    '- Every edit must change behavior or remove the named defect. Do not return comment-only or no-op edits.',
    '- Do not set a tool_call status to `executing` unless it represents an actual running tool execution. Consuming an approval must move it to an explicit terminal state, never leave an in-flight tool_call.',
    '- Only use columns, fields, and APIs that are present in the supplied content or explicitly provided in the goal. Do not invent columns or schema elements.',
    '- Keep edits minimal and behavior-focused.',
    '- If no safe behavior-changing edit is possible, return {"files":[]}.',
  ].join('\n');
  const user = JSON.stringify({
    goal: proposal?.goal ?? '',
    targetFile: proposal?.targetFile ?? null,
    allowedFiles: files.map((file) => file.path),
    maxEditsPerFile,
    files: files.map((file) => ({
      path: file.path,
      fileHash: textHash(file.content),
      content: String(file.content ?? ''),
    })),
  });
  return { system, user };
}

/**
 * Adapts a ModelRouter-created provider client to the frozen candidate
 * Search/Replace protocol. The client must be created with retries disabled by
 * the caller; this adapter performs exactly one generate() call.
 */
export function createModelCandidateProvider({
  client,
  route,
  getRequestCount = () => 0,
  maxEditsPerFile = 8,
} = {}) {
  if (!client || typeof client.generate !== 'function') {
    throw new CandidateGenerationError('CLIENT_REQUIRED', '候选生成需要 Provider client。');
  }
  if (!route?.provider || !route?.model) {
    throw new CandidateGenerationError('ROUTE_REQUIRED', '候选生成需要 provider/model 路由。');
  }

  let lastGeneration = null;

  return {
    id: `model:${route.provider}:${route.model}`,
    get lastGeneration() {
      return lastGeneration;
    },
    async generate({ proposal, files }) {
      const allowed = files.map((file) => ({
        path: normalizeRelativePath(file.path),
        content: String(file.content ?? ''),
        fileHash: textHash(file.content),
      }));
      const prompt = buildCandidatePrompt({ proposal, files: allowed, maxEditsPerFile });
      const started = Date.now();
      let response;
      try {
        response = await client.generate({ prompt, model: route.model });
      } catch (error) {
        lastGeneration = {
          provider: route.provider,
          model: route.model,
          requestCount: getRequestCount(),
          durationMs: Date.now() - started,
          error: error.message,
        };
        throw new CandidateGenerationError(
          'PROVIDER_REQUEST_FAILED',
          `候选生成请求失败：${error.message}`,
        );
      }
      const durationMs = Date.now() - started;
      const text = String(response?.text ?? '');
      lastGeneration = {
        provider: route.provider,
        model: route.model,
        requestCount: getRequestCount(),
        durationMs,
        usage: response?.usage ?? null,
        responseChars: text.length,
        responseText: text,
      };
      if (!text.trim()) {
        throw new CandidateGenerationError('CANDIDATE_RESPONSE_EMPTY', '模型返回了空候选。');
      }
      const payload = extractJson(text);
      return {
        files: validatePayload(payload, allowed, maxEditsPerFile),
        generation: lastGeneration,
      };
    },
  };
}
