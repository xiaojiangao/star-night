export type ReviewTemplateId = 'project-risk' | 'contract' | 'budget';

export type ReviewTemplate = {
  id: ReviewTemplateId;
  label: string;
  description: string;
  buildQuestion: (file?: string | null) => string;
};

function subject(file?: string | null) {
  return file ? `审阅文件 ${file}` : '审阅这个项目';
}

export const REVIEW_TEMPLATES: ReviewTemplate[] = [
  {
    id: 'project-risk',
    label: '项目风险审阅',
    description: '未完成事项、接口/实现风险、资料不一致',
    buildQuestion: (file) => [
      subject(file),
      '找出尚未完成的事项',
      '检查接口与实现风险',
      '核对资料之间的不一致',
      '按严重程度整理',
      '并给出下一步处理建议',
    ].join('，') + '。',
  },
  {
    id: 'contract',
    label: '合同审阅',
    description: '主体签署、付款交付、违约终止、与项目资料一致性',
    buildQuestion: (file) => [
      subject(file),
      '检查合同主体与签署信息是否完整',
      '核对付款与交付条款是否明确',
      '检查违约责任与终止条件是否合理',
      '比较合同条款与项目资料是否一致',
      '整理成报告',
      '并给出下一步处理建议',
    ].join('，') + '。',
  },
  {
    id: 'budget',
    label: '预算审阅',
    description: '金额口径、费用项完整性、跨资料差异、超预算风险',
    buildQuestion: (file) => [
      subject(file),
      '核对预算数字与计算口径是否一致',
      '检查费用项与金额是否完整',
      '比较不同资料中的预算差异',
      '识别超预算与未列支风险',
      '整理成报告',
      '并给出下一步处理建议',
    ].join('，') + '。',
  },
];

export function reviewTemplate(id: ReviewTemplateId | string): ReviewTemplate {
  return REVIEW_TEMPLATES.find((template) => template.id === id) ?? REVIEW_TEMPLATES[0];
}

export function buildReviewQuestion(id: ReviewTemplateId | string, file?: string | null) {
  return reviewTemplate(id).buildQuestion(file);
}
