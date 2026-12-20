/**
 * Browser tool adapter designed for Electron `WebContentsView` + CDP (`playwright-core`).
 * Includes DOM actions, visual screenshot capture, and coordinate clicks.
 */

import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';

function missingController(capability) {
  return errResult({
    capability,
    code: ERROR_CODES.E_MISSING_DEPENDENCY,
    message: '未注入内嵌浏览器控制器（请在桌面端挂载 WebContentsView + playwright-core CDP 适配器）',
  });
}

export function registerBrowserTools(registry) {
  registry.register({
    capability: 'browser.open_url',
    riskLevel: RISK_LEVELS.L0,
    description: '在内嵌浏览器标签中打开 URL（复用当前会话与登录态）',
    async run(input, ctx) {
      const capability = 'browser.open_url';
      if (!ctx.browserController?.openUrl) return missingController(capability);
      const res = await ctx.browserController.openUrl({
        url: input.url,
        tabId: input.tabId,
        reuseSession: input.reuseSession !== false,
      });
      return okResult({ capability, data: res });
    },
  });

  registry.register({
    capability: 'browser.extract_page',
    riskLevel: RISK_LEVELS.L0,
    description: '提取当前内嵌浏览器页面的文本、表格或链接',
    async run(input, ctx) {
      const capability = 'browser.extract_page';
      if (!ctx.browserController?.extractPage) return missingController(capability);
      const res = await ctx.browserController.extractPage({
        tabId: input.tabId,
        mode: input.mode || 'text',
        selector: input.selector,
      });
      return okResult({ capability, data: res });
    },
  });

  registry.register({
    capability: 'browser.screenshot',
    riskLevel: RISK_LEVELS.L0,
    description: '截取当前内嵌浏览器标签页面图片（base64 PNG），用于多模态视觉定位与自检',
    async run(input, ctx) {
      const capability = 'browser.screenshot';
      if (!ctx.browserController?.captureScreenshot) return missingController(capability);
      const res = await ctx.browserController.captureScreenshot({ tabId: input.tabId });
      return okResult({ capability, data: res });
    },
  });

  registry.register({
    capability: 'browser.click_at',
    riskLevel: RISK_LEVELS.L1,
    description: '按页面坐标 (x, y) 点击（适用于无稳定 CSS 选择器的动态按钮或 Canvas）',
    async run(input, ctx) {
      const capability = 'browser.click_at';
      if (!ctx.browserController?.clickAt) return missingController(capability);
      const res = await ctx.browserController.clickAt({
        tabId: input.tabId,
        x: input.x,
        y: input.y,
      });
      if (res?.requiresUserTakeover) {
        return errResult({
          capability,
          code: ERROR_CODES.E_USER_TAKEOVER,
          message: '检测到登录页或验证码，请在内嵌浏览器标签中手动接管完成验证后继续',
          verifyHints: [res.url ? `当前页面：${res.url}` : '等待手动接管'].filter(Boolean),
        });
      }
      return okResult({ capability, data: res });
    },
  });

  registry.register({
    capability: 'browser.click',
    riskLevel: RISK_LEVELS.L1,
    description: '点击页面元素；遇登录/验证码自动请求用户手动接管',
    async run(input, ctx) {
      const capability = 'browser.click';
      if (!ctx.browserController?.click) return missingController(capability);
      const res = await ctx.browserController.click({
        tabId: input.tabId,
        selector: input.selector,
        text: input.text,
        expectNavigation: Boolean(input.expectNavigation),
      });
      if (res?.requiresUserTakeover) {
        return errResult({
          capability,
          code: ERROR_CODES.E_USER_TAKEOVER,
          message: '检测到登录页或验证码，请在内嵌浏览器标签中手动接管完成验证后继续',
          verifyHints: [res.url ? `当前页面：${res.url}` : '等待手动接管'].filter(Boolean),
        });
      }
      return okResult({ capability, data: res });
    },
  });

  registry.register({
    capability: 'browser.fill_and_submit',
    riskLevel: RISK_LEVELS.L2,
    description: '填写并提交网页表单；遇登录/验证码自动请求用户手动接管',
    async run(input, ctx) {
      const capability = 'browser.fill_and_submit';
      if (!ctx.browserController?.fillAndSubmit) return missingController(capability);
      const res = await ctx.browserController.fillAndSubmit({
        tabId: input.tabId,
        fields: Array.isArray(input.fields) ? input.fields : [],
        submitSelector: input.submitSelector,
      });
      if (res?.requiresUserTakeover) {
        return errResult({
          capability,
          code: ERROR_CODES.E_USER_TAKEOVER,
          message: '检测到登录页或验证码，请在内嵌浏览器标签中手动接管完成验证后继续',
        });
      }
      return okResult({ capability, data: res });
    },
  });
}
