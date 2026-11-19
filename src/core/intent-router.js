const MODEL_PATTERN = /(?:你(?:是|用的|使用)?(?:什么|哪个)模型|当前(?:使用|运行)?(?:的)?模型|模型(?:是|叫)什么|which model|what model)/i;
const PROVIDER_PATTERN = /(?:(?:当前|现在|正在)(?:使用|运行|用)(?:的)?\s*(?:哪个|哪一个|哪家|什么)\s*(?:provider|服务商|提供方)|(?:当前|现在|正在)(?:的)?\s*(?:provider|服务商|提供方)\s*(?:是|叫|为)?\s*(?:什么|哪个|哪一个|哪家|是什么)|(?:provider|服务商|提供方)\s*(?:是|叫|为)?\s*(?:什么|哪个|哪一个|哪家))/i;

// A filename may be followed immediately by Chinese text ("t.md写了什么").
// Only block the match when the next character would extend the extension.
const FILE_TOKEN = /(?:^|[^\w一-鿿./\\-])([\w一-鿿./\\-]+\.[a-z0-9]{1,12})(?![a-z0-9])/i;

const ENUMERATE_PATTERN = /(?:有(?:哪些|什么|多少|几个)|列出|列一下|列个|清单|列表|全部|所有|一共|总共)/;
const COUNT_PATTERN = /(?:多少|几个|数量|一共|总共)/;
const METADATA_PATTERN = /(?:是否存在|存在吗|在不在|在哪里|在哪|路径|位置|是否(?:已经)?索引|索引状态|索引了吗|多少(?:个)?\s*(?:chunk|片段)|几个\s*(?:chunk|片段))/i;
const CONTENT_PATTERN = /(?:写了什么|写了啥|写的什么|内容是什么|是什么内容|有什么内容|包含什么|有哪些字段|主要讲什么|讲了什么|说了什么|正文|第[一二三四五六七八九十百0-9]+(?:段|部分)|第二部分|介绍一下)/i;
const ACTION_PATTERN = /^(?:(?:请|帮我|麻烦)\s*)?(?:打开|查看|预览|定位|显示|看一下|看看)\s*/i;
const FILE_SEARCH_PATTERN = /^(?:哪个|哪些|哪一个|哪几个)\s*(?:文件|文档|doc|md|pdf|word)?\s*(?:是|属于|算)(.+)$/i;
const FILE_SEARCH_WHERE_PATTERN = /^(.+?)(?:文档|文件)\s*(?:在哪|在哪里|在什么地方|是什么|是哪个)$/i;
const BARE_OPEN_TARGET = /^(?:它|这个|该文件|那个文件|刚才那个|刚找到的|这个文件)$/;
const SESSION_LAST_OPEN_PATTERN = /(?:我)?(?:上次|上一次|刚才|最近)\s*(?:打开|打开过|看的|查看)(?:的)?\s*(?:文件)?\s*(?:是)?\s*(?:哪个|哪一个|什么|哪个文件)?/i;
const SESSION_UNFINISHED_PATTERN = /(?:打开|继续|恢复).*(?:上次|上一次).*(?:未完成|没完成|没做完)/i;

const DOCUMENT_EXTENSIONS = ['.md', '.markdown', '.mdx', '.txt', '.doc', '.docx', '.pdf'];

function explicitExtensions(question) {
  const lower = question.toLowerCase();
  if (/\bword\b|word\s*文档|docx?\s*(?:文件|文档)?/.test(lower)) return ['.doc', '.docx'];
  if (/\bmd\b|markdown\s*(?:文件|文档)?/.test(lower)) return ['.md', '.markdown', '.mdx'];
  if (/\bpdf\b/.test(lower)) return ['.pdf'];
  if (/\btxt\b|文本文件/.test(lower)) return ['.txt', '.log'];
  if (/\bjson\b/.test(lower)) return ['.json', '.jsonc'];
  if (/\bxlsx?\b|excel|表格文件/.test(lower)) return ['.xls', '.xlsx'];
  return null;
}

function isEnumeration(question) {
  if (!ENUMERATE_PATTERN.test(question)) return false;
  if (/(?:文件|文档)/.test(question)) return true;
  if (/(?:^|\s)(?:md|markdown|docx?|pdf|txt|json|xlsx?)(?:\s|$)/i.test(question)) return true;
  if (/(?:md|markdown|docx?|pdf|txt|json|xlsx?)\s*(?:有哪些|有多少|有多少个|几个)/i.test(question)) return true;
  if (/(?:有哪些|多少|几个)\s*(?:md|docx?|pdf|txt|json)/i.test(question)) return true;
  return false;
}

/**
 * P0: narrow, deterministic intent routing. Only explicit file/discovery
 * phrasings are diverted; open knowledge questions still go to retrieval.
 */
export function classifyQuestion(question, { fileName: defaultFileName = null } = {}) {
  const text = String(question ?? '').trim();
  if (!text) return { kind: 'knowledge' };

  if (SESSION_UNFINISHED_PATTERN.test(text)) {
    return {
      kind: 'session-recall',
      field: 'unfinished',
      target: 'session',
      sourceKind: 'session_memory',
      confidence: 'medium',
    };
  }
  if (SESSION_LAST_OPEN_PATTERN.test(text)) {
    return {
      kind: 'session-recall',
      field: 'last-open',
      target: 'session',
      sourceKind: 'session_memory',
      confidence: 'high',
    };
  }

  if (MODEL_PATTERN.test(text)) {
    return {
      kind: 'runtime-metadata', field: 'model', target: 'runtime', sourceKind: 'runtime_metadata', confidence: 'high',
    };
  }
  if (PROVIDER_PATTERN.test(text)) {
    return {
      kind: 'runtime-metadata', field: 'provider', target: 'runtime', sourceKind: 'runtime_metadata', confidence: 'high',
    };
  }

  const fileMatch = text.match(FILE_TOKEN);
  const fileName = fileMatch?.[1] ?? defaultFileName ?? null;

  if (fileName && METADATA_PATTERN.test(text)) {
    return {
      kind: 'file-metadata', fileName, target: fileName, sourceKind: 'filesystem', confidence: 'high',
    };
  }

  if (fileName && CONTENT_PATTERN.test(text)) {
    return {
      kind: 'file-content', fileName, target: fileName, sourceKind: 'filesystem', confidence: 'high',
    };
  }

  const fileSearch = text.match(FILE_SEARCH_PATTERN);
  if (fileSearch) {
    const descriptor = fileSearch[1].trim();
    return {
      kind: 'file-search',
      extensions: explicitExtensions(text)
        ?? (/(?:文档|文件)/.test(text) ? DOCUMENT_EXTENSIONS : null),
      descriptor,
      target: 'workspace-files',
      sourceKind: 'filesystem',
      confidence: 'medium',
    };
  }

  const whereSearch = text.match(FILE_SEARCH_WHERE_PATTERN);
  if (whereSearch) {
    return {
      kind: 'file-search',
      extensions: explicitExtensions(text)
        ?? (/(?:文档|文件)/.test(text) ? DOCUMENT_EXTENSIONS : null),
      descriptor: whereSearch[1].trim(),
      target: 'workspace-files',
      sourceKind: 'filesystem',
      confidence: 'medium',
    };
  }

  const actionMatch = text.match(ACTION_PATTERN);
  if (actionMatch) {
    const actionTarget = text.slice(actionMatch[0].length).trim()
      .replace(/^["'“”‘’]|["'“”‘’]$/g, '');
    const actionFile = actionTarget.match(FILE_TOKEN)?.[1] ?? null;
    if (actionFile) {
      const exactTarget = /[\s]/.test(text)
        ? null
        : text.replace(/^(?:请|帮我|麻烦)\s*/, '').trim();
      return {
        kind: 'file-open',
        fileName: actionFile,
        actionTarget,
        exactTarget,
        target: actionFile,
        sourceKind: 'filesystem',
        confidence: 'high',
      };
    }
    if (!actionTarget || BARE_OPEN_TARGET.test(actionTarget)) {
      return {
        kind: 'file-open',
        bare: true,
        fileName: null,
        actionTarget: null,
        exactTarget: null,
        target: 'last-search',
        sourceKind: 'session_memory',
        confidence: 'medium',
      };
    }
  }

  if (isEnumeration(text)) {
    return {
      kind: 'file-enumeration',
      extensions: explicitExtensions(text),
      countOnly: COUNT_PATTERN.test(text) && !/(?:列出|列一下|清单|列表|全部|所有)/.test(text),
      target: 'workspace-files',
      sourceKind: 'filesystem',
      confidence: 'high',
    };
  }

  return {
    kind: 'knowledge',
    target: fileName,
    sourceKind: 'rag',
    confidence: fileName ? 'medium' : 'low',
  };
}
