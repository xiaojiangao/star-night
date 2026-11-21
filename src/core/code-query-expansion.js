/**
 * Lightweight, explainable Chinese -> code-identifier expansion.
 *
 * The expansion is used for retrieval only. The original question remains the
 * question sent to the model and the question verified by the Verifier.
 */
const CONCEPTS = [
  {
    key: 'login',
    label: '登录',
    aliases: ['登录', '登陆'],
    codeTerms: ['login', 'passwordlogin', 'authenticate', 'authentication'],
  },
  {
    key: 'auth',
    label: '鉴权',
    aliases: ['鉴权', '认证', '授权'],
    codeTerms: ['auth', 'authorization', 'authentication', 'shiro'],
  },
  {
    key: 'failure',
    label: '失败',
    aliases: ['失败', '错误', '异常'],
    // Deliberately excludes the generic word "exception": an
    // UnknownAccountException alone does not show failure handling.
    codeTerms: [
      'fail', 'failure', 'failed', 'failcount',
      'locked', 'disabled', 'expired', 'excessive', 'incorrect', 'error',
    ],
  },
  {
    key: 'user',
    label: '用户',
    aliases: ['用户', '账号', '账户'],
    codeTerms: ['user', 'account', 'subject'],
  },
  {
    key: 'lock',
    label: '锁定',
    aliases: ['锁定', '锁住'],
    codeTerms: ['lock', 'locked', 'locktime'],
  },
  {
    key: 'expiry',
    label: '过期',
    aliases: ['过期', '失效'],
    codeTerms: ['expired', 'expire', 'expiration'],
  },
  {
    key: 'disabled',
    label: '禁用',
    aliases: ['禁用', '停用'],
    codeTerms: ['disabled', 'disable'],
  },
  {
    key: 'password',
    label: '密码',
    aliases: ['密码', '口令'],
    codeTerms: ['password', 'credential', 'credentials'],
  },
  {
    key: 'entry',
    label: '入口',
    aliases: ['入口', '接口', '控制器'],
    codeTerms: ['controller', 'mapping', 'route'],
  },
];

function lowerTerms(terms) {
  return [...new Set(terms.map((term) => String(term).toLowerCase()))];
}

/**
 * @returns {{
 *   original: string,
 *   concepts: Array<{key:string,label:string,codeTerms:string[]}>,
 *   terms: string[],
 *   expandedQuery: string,
 *   expanded: boolean
 * }}
 */
export function expandCodeQuery(question) {
  const original = String(question ?? '');
  const concepts = CONCEPTS
    .filter((concept) => concept.aliases.some((alias) => original.includes(alias)))
    .map((concept) => ({
      key: concept.key,
      label: concept.label,
      codeTerms: lowerTerms(concept.codeTerms),
    }));
  const terms = lowerTerms(concepts.flatMap((concept) => concept.codeTerms));
  return {
    original,
    concepts,
    terms,
    expandedQuery: terms.length ? `${original} ${terms.join(' ')}` : original,
    expanded: terms.length > 0,
  };
}

export function codeConceptKeys(question) {
  return expandCodeQuery(question).concepts.map((concept) => concept.key);
}
