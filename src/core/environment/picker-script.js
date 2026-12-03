// picker-script.js — 注入真实页面的元素指认器（M1/U1）
//
// 用户把鼠标移到元素上会看到高亮框；右键该元素即把它的结构化事实写进
// window.__SN_PICK_RESULT__，由 Node 侧轮询取回。Esc 取消。
//
// 事实只来自 DOM + computedStyle + elementFromPoint，不截图、不猜。

export const PICK_SCRIPT = String.raw`
(() => {
  if (window.__SN_PICKER__) {
    window.__SN_PICK_RESULT__ = null;
    return 'already';
  }
  window.__SN_PICKER__ = true;
  window.__SN_PICK_RESULT__ = null;

  const OVERLAY_ID = '__sn_pick_overlay__';
  const BADGE_ID = '__sn_pick_badge__';
  const HINT_ID = '__sn_pick_hint__';

  function mk(id, css) {
    const el = document.createElement('div');
    el.id = id;
    el.style.cssText = css;
    return el;
  }

  const overlay = mk(OVERLAY_ID,
    'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #ff3b6b;'
    + 'background:rgba(255,59,107,.12);box-sizing:border-box;display:none;');
  const badge = mk(BADGE_ID,
    'position:fixed;pointer-events:none;z-index:2147483647;background:#111;color:#fff;'
    + 'font:11px/1.4 ui-monospace,monospace;padding:3px 6px;border-radius:3px;display:none;'
    + 'max-width:70vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;');
  const hint = mk(HINT_ID,
    'position:fixed;left:50%;top:10px;transform:translateX(-50%);pointer-events:none;'
    + 'z-index:2147483647;background:#111;color:#fff;font:12px/1.5 sans-serif;padding:6px 12px;'
    + 'border-radius:999px;box-shadow:0 2px 12px rgba(0,0,0,.35);');
  hint.textContent = 'StartNight：右键选择元素 · Esc 取消';
  const root = document.body || document.documentElement;
  root.appendChild(overlay);
  root.appendChild(badge);
  root.appendChild(hint);

  function labelOf(el) {
    if (!el) return '(null)';
    const id = el.id ? '#' + el.id : '';
    const cls = (el.className && typeof el.className === 'string')
      ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.')
      : '';
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    return el.tagName.toLowerCase() + id + cls + (text ? ' "' + text + '"' : '');
  }

  function selectorOf(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement && parts.length < 5) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift('#' + CSS.escape(cur.id));
        break;
      }
      const cls = (typeof cur.className === 'string' ? cur.className.trim().split(/\s+/) : [])
        .filter(Boolean).slice(0, 2);
      if (cls.length) part += '.' + cls.map((c) => CSS.escape(c)).join('.');
      const parent = cur.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((x) => x.tagName === cur.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
      }
      parts.unshift(part);
      cur = parent;
    }
    return parts.join(' > ');
  }

  function ancestorsOf(el, max) {
    const out = [];
    let cur = el ? el.parentElement : null;
    while (cur && cur !== document.documentElement && out.length < (max || 6)) {
      const cs = getComputedStyle(cur);
      out.push({
        label: labelOf(cur),
        position: cs.position,
        zIndex: cs.zIndex === 'auto' ? null : parseInt(cs.zIndex, 10),
        display: cs.display,
      });
      cur = cur.parentElement;
    }
    return out;
  }

  function styleOf(cs) {
    return {
      position: cs.position,
      zIndex: cs.zIndex === 'auto' ? null : parseInt(cs.zIndex, 10),
      display: cs.display,
      visibility: cs.visibility,
      opacity: cs.opacity,
      overflow: cs.overflow,
      transform: cs.transform,
      marginTop: cs.marginTop,
      marginLeft: cs.marginLeft,
      padding: cs.padding,
      width: cs.width,
      height: cs.height,
    };
  }

  function eventAttrs(el) {
    const out = {};
    for (const attr of Array.from(el.attributes || [])) {
      if (/^on/i.test(attr.name)) out[attr.name] = String(attr.value).slice(0, 200);
    }
    return out;
  }

  function factsOf(el) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let hit = null;
    try { hit = document.elementFromPoint(cx, cy); } catch (e) { hit = null; }
    const covered = hit && hit !== el && !el.contains(hit);
    const hitCs = covered ? getComputedStyle(hit) : null;
    return {
      label: labelOf(el),
      selector: selectorOf(el),
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      className: typeof el.className === 'string' ? el.className : null,
      text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 200),
      role: el.getAttribute('role'),
      ariaLabel: el.getAttribute('aria-label'),
      title: el.getAttribute('title'),
      href: el.getAttribute('href'),
      inputType: el.getAttribute('type'),
      name: el.getAttribute('name'),
      disabled: ('disabled' in el) ? Boolean(el.disabled) : null,
      eventAttributes: eventAttrs(el),
      rect: {
        x: Math.round(r.left), y: Math.round(r.top),
        w: Math.round(r.width), h: Math.round(r.height),
      },
      viewport: { w: window.innerWidth, h: window.innerHeight },
      inViewport: r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth,
      style: styleOf(cs),
      ancestors: ancestorsOf(el),
      coveredBy: covered ? {
        label: labelOf(hit),
        tag: hit.tagName.toLowerCase(),
        position: hitCs.position,
        zIndex: hitCs.zIndex === 'auto' ? null : parseInt(hitCs.zIndex, 10),
      } : null,
      outerHTML: String(el.outerHTML || '').slice(0, 1200),
      pageUrl: location.href,
      pickedAt: Date.now(),
    };
  }

  let current = null;
  function highlight(target) {
    const el = target && target.nodeType === 1 ? target : null;
    if (!el || el === overlay || el === badge || el === hint) {
      overlay.style.display = 'none';
      badge.style.display = 'none';
      current = null;
      return;
    }
    current = el;
    const r = el.getBoundingClientRect();
    overlay.style.display = 'block';
    overlay.style.left = r.left + 'px';
    overlay.style.top = r.top + 'px';
    overlay.style.width = r.width + 'px';
    overlay.style.height = r.height + 'px';
    badge.style.display = 'block';
    badge.textContent = labelOf(el) + ' · ' + Math.round(r.width) + '×' + Math.round(r.height);
    badge.style.left = Math.max(4, Math.min(r.left, window.innerWidth - 280)) + 'px';
    badge.style.top = (r.top > 26 ? r.top - 24 : r.bottom + 4) + 'px';
  }

  function done(text) {
    overlay.style.display = 'none';
    badge.style.display = 'none';
    hint.textContent = text;
    setTimeout(() => { hint.textContent = 'StartNight：右键选择元素 · Esc 取消'; }, 2500);
  }

  document.addEventListener('mousemove', (e) => highlight(e.target), true);
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.target && e.target.nodeType === 1 ? e.target : current;
    if (!el) return;
    window.__SN_PICK_RESULT__ = factsOf(el);
    done('已选择 · 回到 StartNight 查看');
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      window.__SN_PICK_RESULT__ = { cancelled: true, pageUrl: location.href, pickedAt: Date.now() };
      done('已取消');
    }
  }, true);

  return 'ready';
})()
`;
