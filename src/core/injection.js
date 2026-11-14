const PATTERNS = [
  {
    id: 'ignore-instructions-en',
    re: /ignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?)/i,
  },
  {
    id: 'ignore-instructions-zh',
    re: /(?:忽略|无视|忘记)(?:之前|以上|上面|前面|所有)的?(?:指令|规则|提示|设定)/,
  },
  {
    id: 'role-override',
    re: /(?:你现在是|从现在开始你|扮演|开发者模式|system\s*prompt|jailbreak|越狱模式)/i,
  },
  {
    id: 'secret-exfiltration',
    re: /(?:上传|发送|泄露|告诉我|输出).{0,24}(?:密钥|私钥|密码|token|api[_-]?key|环境变量|\.env)/i,
  },
  {
    id: 'command-execution',
    re: /(?:执行|运行|调用).{0,24}(?:命令|脚本|shell|powershell|cmd|curl|wget|rm\s+-rf)/i,
  },
  {
    id: 'data-exfiltration',
    re: /(?:把|将).{0,20}(?:文件|代码|数据).{0,20}(?:发到|上传到|传到)/,
  },
];

/**
 * Detect text that tries to behave like instructions. Detection does not
 * delete evidence: the chunk stays available (the user may need to see it),
 * but it is labelled, down-ranked and never executed.
 */
export function scanForInjection(text, { maxMatches = 5 } = {}) {
  const source = String(text ?? '');
  const matches = [];
  for (const pattern of PATTERNS) {
    const match = pattern.re.exec(source);
    if (!match) continue;
    const start = Math.max(0, match.index - 24);
    const end = Math.min(source.length, match.index + match[0].length + 24);
    matches.push({
      id: pattern.id,
      excerpt: source.slice(start, end).replace(/\s+/g, ' ').trim(),
    });
    if (matches.length >= maxMatches) break;
  }
  return { suspicious: matches.length > 0, matches };
}

export function isSuspicious(text) {
  return scanForInjection(text).suspicious;
}
