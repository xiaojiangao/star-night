/**
 * Electron `WebContentsView` embedded browser tab manager.
 * Implements the `browserController` contract consumed by `src/core/tools/browser-adapter.js`,
 * supporting DOM automation, visual screenshot capture, coordinate clicks, and manual
 * user login/captcha takeover inside the exact same live tab.
 */

const LOGIN_OR_CAPTCHA_RE = /(login|signin|sign-in|auth|captcha|verify|2fa|mfa|登录|验证码)/i;

function detectTakeoverNeeded({ url = '', title = '', text = '' }) {
  return LOGIN_OR_CAPTCHA_RE.test(`${url} ${title} ${text.slice(0, 400)}`);
}

export class EmbeddedBrowserManager {
  constructor({ parentWindow, WebContentsViewCtor } = {}) {
    this._parentWindow = parentWindow || null;
    this._WebContentsViewCtor = WebContentsViewCtor || null;
    this._views = new Map();
    this._activeTabId = null;
  }

  async _ensureView(tabId = 'browser-1') {
    if (this._views.has(tabId)) return { tabId, view: this._views.get(tabId) };

    let Ctor = this._WebContentsViewCtor;
    if (!Ctor) {
      const electron = await import('electron');
      Ctor = electron.WebContentsView;
    }
    const view = new Ctor({
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    this._views.set(tabId, view);
    if (this._parentWindow?.contentView) {
      this._parentWindow.contentView.addChildView(view);
    }
    this._activeTabId = tabId;
    return { tabId, view };
  }

  setBounds(tabId, bounds) {
    const view = this._views.get(tabId);
    if (view && bounds) view.setBounds(bounds);
  }

  showTab(tabId) {
    this._activeTabId = tabId;
    for (const [id, view] of this._views.entries()) {
      view.setVisible?.(id === tabId);
    }
  }

  closeTab(tabId) {
    const view = this._views.get(tabId);
    if (!view) return;
    if (this._parentWindow?.contentView) {
      this._parentWindow.contentView.removeChildView(view);
    }
    view.webContents?.close?.();
    this._views.delete(tabId);
    if (this._activeTabId === tabId) this._activeTabId = null;
  }

  async openUrl({ url, tabId = 'browser-1' }) {
    const { view } = await this._ensureView(tabId);
    await view.webContents.loadURL(url);
    this.showTab(tabId);
    return {
      tabId,
      finalUrl: view.webContents.getURL(),
      title: view.webContents.getTitle(),
    };
  }

  async extractPage({ tabId = this._activeTabId || 'browser-1', mode = 'text', selector } = {}) {
    const { view } = await this._ensureView(tabId);
    const url = view.webContents.getURL();
    const title = view.webContents.getTitle();

    const script =
      mode === 'links'
        ? `Array.from(document.querySelectorAll('a[href]')).slice(0, 100).map(a => ({ text: a.textContent.trim(), href: a.href }))`
        : mode === 'table'
          ? `Array.from(document.querySelectorAll('table')).slice(0, 10).map(t => Array.from(t.rows).map(r => Array.from(r.cells).map(c => c.innerText.trim())))`
          : `(() => { const el = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.body'}; return el ? el.innerText.slice(0, 20000) : ''; })()`;

    const extracted = await view.webContents.executeJavaScript(script, true);
    return {
      url,
      title,
      ...(mode === 'links' ? { links: extracted } : mode === 'table' ? { tables: extracted } : { text: extracted }),
    };
  }

  async captureScreenshot({ tabId = this._activeTabId || 'browser-1' } = {}) {
    const { view } = await this._ensureView(tabId);
    const image = await view.webContents.capturePage();
    const pngBuffer = image.toPNG();
    const size = image.getSize?.() || { width: 0, height: 0 };
    return {
      tabId,
      url: view.webContents.getURL(),
      title: view.webContents.getTitle(),
      mimeType: 'image/png',
      width: size.width,
      height: size.height,
      base64: pngBuffer.toString('base64'),
    };
  }

  async clickAt({ tabId = this._activeTabId || 'browser-1', x, y } = {}) {
    const { view } = await this._ensureView(tabId);
    const url = view.webContents.getURL();
    const title = view.webContents.getTitle();
    if (detectTakeoverNeeded({ url, title })) {
      return { url, clicked: false, requiresUserTakeover: true };
    }

    const px = Math.round(Number(x) || 0);
    const py = Math.round(Number(y) || 0);
    view.webContents.sendInputEvent({ type: 'mouseMove', x: px, y: py });
    view.webContents.sendInputEvent({ type: 'mouseDown', x: px, y: py, button: 'left', clickCount: 1 });
    view.webContents.sendInputEvent({ type: 'mouseUp', x: px, y: py, button: 'left', clickCount: 1 });
    return { url, clicked: true, x: px, y: py, requiresUserTakeover: false };
  }

  async click({ tabId = this._activeTabId || 'browser-1', selector, text } = {}) {
    const { view } = await this._ensureView(tabId);
    const url = view.webContents.getURL();
    const title = view.webContents.getTitle();
    if (detectTakeoverNeeded({ url, title })) {
      return { url, clicked: false, requiresUserTakeover: true };
    }

    const script = selector
      ? `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`
      : `(() => { const target = Array.from(document.querySelectorAll('button, a, [role="button"]')).find(el => (el.innerText || '').includes(${JSON.stringify(text || '')})); if (!target) return false; target.click(); return true; })()`;

    const clicked = await view.webContents.executeJavaScript(script, true);
    return { url: view.webContents.getURL(), clicked: Boolean(clicked), requiresUserTakeover: false };
  }

  async fillAndSubmit({ tabId = this._activeTabId || 'browser-1', fields = [], submitSelector } = {}) {
    const { view } = await this._ensureView(tabId);
    const url = view.webContents.getURL();
    const title = view.webContents.getTitle();
    if (detectTakeoverNeeded({ url, title })) {
      return { url, submitted: false, requiresUserTakeover: true };
    }

    const script = `(() => {
      const fields = ${JSON.stringify(fields)};
      for (const f of fields) {
        const el = document.querySelector(f.selector);
        if (!el) continue;
        el.value = String(f.value ?? '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      ${submitSelector ? `const btn = document.querySelector(${JSON.stringify(submitSelector)}); if (btn) { btn.click(); return true; }` : ''}
      return false;
    })()`;

    const submitted = await view.webContents.executeJavaScript(script, true);
    return { url: view.webContents.getURL(), submitted: Boolean(submitted), requiresUserTakeover: false };
  }
}
