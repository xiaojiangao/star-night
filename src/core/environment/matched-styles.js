// matched-styles.js — 把 CDP 匹配到的 CSS 规则压缩成模型/界面可用的事实。
// 只保留定位所需：选择器、源文件、属性；避免把整份 CSS 塞进 Prompt。

export function summarizeMatchedStyles(value, { rules = 6, properties = 10 } = {}) {
  if (!value || !Array.isArray(value.rules)) return null;
  return {
    found: Boolean(value.found),
    ...(value.error ? { error: String(value.error).slice(0, 200) } : {}),
    rules: value.rules.slice(0, rules).map((rule) => ({
      selector: rule.selector || null,
      sourceURL: rule.sourceURL || null,
      properties: (rule.properties || []).slice(0, properties).map((item) => ({
        name: item.name,
        value: item.value,
        important: Boolean(item.important),
        disabled: Boolean(item.disabled),
      })),
    })),
  };
}
