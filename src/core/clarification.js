import { randomUUID } from 'node:crypto';

const HIGH_RISK = /删除|删掉|覆盖|清空|移除|发送到|外发|上传|执行命令|运行脚本|转账|付款|提交订单/;
const AMBIGUOUS = /^(?:请)?(?:帮我)?(?:整理|优化|总结|处理|看看|改改|分析|梳理)(?:一下|下|这个|它)?[。.!！?？]*$/;
const VAGUE = /^(?:这个|那个|它|上面|这段|那份)(?:怎么|如何|处理|看看|整理|优化)?[。.!！?？]*$/;
const KNOWN_HINT = /(输出|格式|模板|默认|结构|口径|步骤)/;

export const CLARIFICATION_MAX_STREAK = 2;

function option(id, label, value, extra = {}) {
  return { id, label, value, ...extra };
}

/**
 * CLAR-01/02/06: ask only when the request is genuinely ambiguous or a
 * high-risk action lacks confirmation. Project rules that already state the
 * expected format suppress the question (不问已知).
 */
export function detectClarification({
  question,
  rules = '',
  filePath = null,
  quote = null,
  confirmedHighRisk = false,
  clarifyAnswer = null,
  askedCount = 0,
  fatigue = 0,
} = {}) {
  const text = String(question ?? '').trim();
  if (!text || clarifyAnswer) return null;
  if (askedCount >= CLARIFICATION_MAX_STREAK) {
    return {
      id: `clarify-${randomUUID()}`,
      kind: 'limit',
      originalQuestion: text,
      question: '已经连续澄清 2 次，先按默认继续；结果会标注假设。',
      options: [
        option('default', '按默认继续', text, { recommended: true, default: true }),
      ],
      assumption: '按项目默认方式继续',
      allowsDefault: true,
    };
  }

  if (HIGH_RISK.test(text) && !confirmedHighRisk) {
    return {
      id: `clarify-${randomUUID()}`,
      kind: 'high-risk',
      originalQuestion: text,
      question: '这是不可逆或高风险的写操作，确认后才继续。',
      options: [
        option('cancel', '取消', '取消这次操作', { recommended: true, default: true }),
        option('confirm', '仍要执行', text, { confirmHighRisk: true }),
      ],
      allowsDefault: false,
      blocking: true,
    };
  }

  const ambiguous = AMBIGUOUS.test(text) || (VAGUE.test(text) && !filePath && !quote);
  if (!ambiguous) return null;

  // CLAR-08: after the user repeatedly accepts defaults for this class of
  // question, stop interrupting and state the assumption instead.
  if (fatigue >= 2) {
    return {
      id: `clarify-${randomUUID()}`,
      kind: 'fatigued',
      autoDefault: true,
      originalQuestion: text,
      question: '同类问题已多次采用默认，不再重复提问。',
      options: [],
      assumption: '按默认：按文档结构整理',
      allowsDefault: true,
    };
  }

  // CLAR-02: if the rules already pin the format, don't ask.
  if (rules && KNOWN_HINT.test(rules) && /整理|总结|优化|处理/.test(text) && /整理|总结|优化|处理/.test(rules)) {
    return null;
  }

  return {
    id: `clarify-${randomUUID()}`,
    kind: 'ambiguous',
    originalQuestion: text,
    question: '你希望我按哪种方式处理？',
    options: [
      option('structure', '按文档结构整理', '按文档结构整理', { recommended: true, default: true }),
      option('actions', '按行动项整理', '按行动项整理'),
      option('summary', '先给一段摘要', '先给一段摘要'),
      option('auto', '你决定（默认：文档结构）', '你决定，按文档结构整理', { default: true }),
    ],
    allowsDefault: true,
    blocking: false,
  };
}

/**
 * Convert a clarification selection into the payload sent on the next turn.
 * The original question is preserved so context is not lost.
 */
export function applyClarification({ question, card, choiceId } = {}) {
  if (!card) return { question, confirmedHighRisk: false, clarifyAnswer: null };
  const choice = card.options.find((item) => item.id === choiceId) ?? card.options[0];
  if (!choice) return { question, confirmedHighRisk: false, clarifyAnswer: null };
  if (card.kind === 'high-risk') {
    return {
      question,
      confirmedHighRisk: choice.id === 'confirm',
      clarifyAnswer: choice.id,
      assumption: choice.id === 'confirm' ? null : '用户取消了高风险操作',
    };
  }
  return {
    question: choice.value,
    confirmedHighRisk: false,
    clarifyAnswer: choice.id,
    assumption: choice.default ? `按默认：${choice.label}` : null,
  };
}
