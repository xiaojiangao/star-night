const MODEL_PATTERN = /(?:你(?:是|用的|使用)?(?:什么|哪个)模型|当前(?:使用|运行)?(?:的)?模型|模型(?:是|叫)什么|which model|what model)/i;

const FILE_TOKEN = /(?:^|[\s"'“”‘’（(])([\w一-龥./\\-]+\.[a-z0-9]{1,12})(?=$|[\s"'“”‘’）)，,。？?：:；;])/i;

const ENUMERATE_PATTERN = /(?:有(?:哪些|什么|多少|几个)|列出|列一下|列个|清单|列表|全部|所有|一共|总共)/;
const COUNT_PATTERN = /(?:多少|几个|数量|一共|总共)/;
const METADATA_PATTERN = /(?:是否存在|存在吗|在不在|在哪里|在哪|路径|位置|是否(?:已经)?索引|索引状态|索引了吗|多少(?:个)?\s*(?:chunk|片段)|几个\s*(?:chunk|片段))/i;
const CONTENT_PATTERN = /(?:写了什么|写了啥|写的什么|内容是什么|是什么内容|有哪些字段|主要讲什么|第二部分|介绍一下)/i;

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

  if (MODEL_PATTERN.test(text)) {
    return { kind: 'runtime-metadata', field: 'model' };
  }

  const fileMatch = text.match(FILE_TOKEN);
  const fileName = fileMatch?.[1] ?? defaultFileName ?? null;

  if (fileName && METADATA_PATTERN.test(text)) {
    return { kind: 'file-metadata', fileName };
  }

  if (fileName && CONTENT_PATTERN.test(text)) {
    return { kind: 'file-content', fileName };
  }

  if (isEnumeration(text)) {
    return {
      kind: 'file-enumeration',
      extensions: explicitExtensions(text),
      countOnly: COUNT_PATTERN.test(text) && !/(?:列出|列一下|清单|列表|全部|所有)/.test(text),
    };
  }

  return { kind: 'knowledge' };
}
