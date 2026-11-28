// Thin GPUI-to-DOM + SVG shim implementing the exact builder surface used by
// herdr-magpie's mods/routing/main.js with zero modifications to the mod.

export class View {
  init() {}
  render() { return null; }
}

const fmtNum = (n) => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0);

export class PathBuilder {
  constructor(strokeWidth = 1) {
    this.width = Number.isFinite(strokeWidth) ? strokeWidth : 1;
    this.cmds = [];
  }

  static stroke(width = 1) {
    return new PathBuilder(width);
  }

  move_to(x, y) {
    this.cmds.push(`M ${fmtNum(x)} ${fmtNum(y)}`);
    return this;
  }

  line_to(x, y) {
    this.cmds.push(`L ${fmtNum(x)} ${fmtNum(y)}`);
    return this;
  }

  // GPUI PathBuilder::cubic_bezier_to(to, ctrl1, ctrl2) passes destination BEFORE control points!
  cubic_bezier_to(toX, toY, c1x, c1y, c2x, c2y) {
    this.cmds.push(`C ${fmtNum(c1x)} ${fmtNum(c1y)}, ${fmtNum(c2x)} ${fmtNum(c2y)}, ${fmtNum(toX)} ${fmtNum(toY)}`);
    return this;
  }

  close() {
    this.cmds.push("Z");
    return this;
  }

  build() {
    return {
      width: this.width,
      d: this.cmds.join(" "),
    };
  }
}

const STYLE_KEYS_NOOP = new Set();
const noopWarned = new Set();

function makeHoverCollector() {
  const s = {};
  const api = {
    bg(v) { s.backgroundColor = v; return api; },
    text_color(v) { s.color = v; return api; },
    border_color(v) { s.borderColor = v; return api; },
    opacity(v) { s.opacity = String(v); return api; },
  };
  const proxy = new Proxy(api, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === "symbol") return undefined;
      return () => proxy;
    },
  });
  return { proxy, styles: s };
}

function makeBuilder(kind, opts = {}) {
  const node = {
    __vnode: true,
    kind, // "div" | "svg" | "image" | "paint_path"
    id: null,
    className: "",
    style: Object.assign({}, opts.baseStyle || {}),
    hoverStyle: null,
    anim: null, // { type: "loop"|"spin", ... }
    tooltip: null,
    asset: opts.asset || null,
    pathData: opts.pathData || null,
    events: Object.create(null),
    children: [],
  };

  if (opts.leadingText !== undefined) {
    node.children.push(opts.leadingText);
  }

  const px = (n) => (typeof n === "number" ? `${n}px` : String(n ?? 0));

  const api = {
    get __vnodeData() { return node; },
    id(v) { node.id = String(v); return proxy; },

    // Flex & Layout
    flex() { node.style.display = "flex"; return proxy; },
    flex_1() { node.style.flex = "1 1 0%"; return proxy; },
    flex_none() { node.style.flex = "none"; return proxy; },
    flex_shrink(n = 0) { node.style.flexShrink = String(n); return proxy; },
    flex_wrap() { node.style.flexWrap = "wrap"; return proxy; },
    items_center() { node.style.alignItems = "center"; return proxy; },
    items_start() { node.style.alignItems = "flex-start"; return proxy; },
    items_end() { node.style.alignItems = "flex-end"; return proxy; },
    justify_center() { node.style.justifyContent = "center"; return proxy; },
    justify_between() { node.style.justifyContent = "space-between"; return proxy; },
    justify_end() { node.style.justifyContent = "flex-end"; return proxy; },
    gap(n) { node.style.gap = px(n); return proxy; },

    // Position & Dimensions
    relative() { node.style.position = "relative"; return proxy; },
    absolute() { node.style.position = "absolute"; return proxy; },
    inset_0() { node.style.top = "0px"; node.style.right = "0px"; node.style.bottom = "0px"; node.style.left = "0px"; return proxy; },
    left(n) { node.style.left = px(n); return proxy; },
    right(n) { node.style.right = px(n); return proxy; },
    top(n) { node.style.top = px(n); return proxy; },
    bottom(n) { node.style.bottom = px(n); return proxy; },
    w(n) { node.style.width = px(n); return proxy; },
    h(n) { node.style.height = px(n); return proxy; },
    w_full() { node.style.width = "100%"; return proxy; },
    h_full() { node.style.height = "100%"; return proxy; },
    size(n) { node.style.width = px(n); node.style.height = px(n); return proxy; },
    size_full() { node.style.width = "100%"; node.style.height = "100%"; return proxy; },
    min_w(n) { node.style.minWidth = px(n); return proxy; },
    min_h(n) { node.style.minHeight = px(n); return proxy; },
    max_w(n) { node.style.maxWidth = px(n); return proxy; },
    max_h(n) { node.style.maxHeight = px(n); return proxy; },

    // Padding & Margin
    p(n) { node.style.padding = px(n); return proxy; },
    px(n) { node.style.paddingLeft = px(n); node.style.paddingRight = px(n); return proxy; },
    py(n) { node.style.paddingTop = px(n); node.style.paddingBottom = px(n); return proxy; },
    pl(n) { node.style.paddingLeft = px(n); return proxy; },
    pr(n) { node.style.paddingRight = px(n); return proxy; },
    pt(n) { node.style.paddingTop = px(n); return proxy; },
    pb(n) { node.style.paddingBottom = px(n); return proxy; },
    m(n) { node.style.margin = px(n); return proxy; },
    mx(n) { node.style.marginLeft = px(n); node.style.marginRight = px(n); return proxy; },
    my(n) { node.style.marginTop = px(n); node.style.marginBottom = px(n); return proxy; },
    ml(n) { node.style.marginLeft = px(n); return proxy; },
    mr(n) { node.style.marginRight = px(n); return proxy; },
    mt(n) { node.style.marginTop = px(n); return proxy; },
    mb(n) { node.style.marginBottom = px(n); return proxy; },

    // Typography & Surface
    bg(c) { node.style.backgroundColor = String(c); return proxy; },
    text_color(c) { node.style.color = String(c); return proxy; },
    text_size(n) { node.style.fontSize = px(typeof n === "number" ? Math.max(n, 11) : n); node.style.lineHeight = "1.28"; return proxy; },
    font_medium() { node.style.fontWeight = "500"; return proxy; },
    font_semibold() { node.style.fontWeight = "600"; return proxy; },
    font_bold() { node.style.fontWeight = "700"; return proxy; },
    whitespace_nowrap() { node.style.whiteSpace = "nowrap"; return proxy; },
    truncate() {
      node.style.overflow = "hidden";
      node.style.textOverflow = "ellipsis";
      node.style.whiteSpace = "nowrap";
      return proxy;
    },

    // Border & Clip
    border(w = 1) {
      node.style.borderStyle = "solid";
      node.style.borderWidth = px(w);
      if (!node.style.borderColor) node.style.borderColor = "transparent";
      return proxy;
    },
    border_t(w = 1) {
      node.style.borderTopStyle = "solid";
      node.style.borderTopWidth = px(w);
      return proxy;
    },
    border_b(w = 1) {
      node.style.borderBottomStyle = "solid";
      node.style.borderBottomWidth = px(w);
      return proxy;
    },
    border_l(w = 1) {
      node.style.borderLeftStyle = "solid";
      node.style.borderLeftWidth = px(w);
      return proxy;
    },
    border_r(w = 1) {
      node.style.borderRightStyle = "solid";
      node.style.borderRightWidth = px(w);
      return proxy;
    },
    border_color(c) { node.style.borderColor = String(c); return proxy; },
    rounded(r = 4) { node.style.borderRadius = px(r); return proxy; },
    rounded_full() { node.style.borderRadius = "9999px"; return proxy; },
    opacity(n) { node.style.opacity = String(n); return proxy; },
    overflow_hidden() { node.style.overflow = "hidden"; return proxy; },
    overflow_y_scroll() {
      node.style.overflowY = "auto";
      node.style.overflowX = "hidden";
      node.className = "gpui-scroll-y";
      return proxy;
    },
    overflow_y_scrollbar() {
      node.style.overflowY = "auto";
      node.style.overflowX = "hidden";
      node.className = "gpui-scroll-y";
      return proxy;
    },
    cursor_pointer() { node.style.cursor = "pointer"; return proxy; },

    // Composition & Conditionals
    child(c) {
      if (c != null && c !== false && c !== true) {
        if (Array.isArray(c)) node.children.push(...c.filter((x) => x != null && x !== false));
        else node.children.push(c);
      }
      return proxy;
    },
    children(list) {
      if (Array.isArray(list)) {
        for (const c of list) {
          if (c != null && c !== false && c !== true) node.children.push(c);
        }
      }
      return proxy;
    },
    when(cond, fn) {
      if (cond && typeof fn === "function") fn(proxy);
      return proxy;
    },
    when_some(val, fn) {
      if (val != null && typeof fn === "function") fn(proxy, val);
      return proxy;
    },

    // Interactive & Animation
    hover(fn) {
      if (typeof fn === "function") {
        const collector = makeHoverCollector();
        fn(collector.proxy);
        node.hoverStyle = Object.assign(node.hoverStyle || {}, collector.styles);
      }
      return proxy;
    },
    tooltip(text) {
      if (text != null && text !== "") node.tooltip = String(text);
      return proxy;
    },
    loop(prop, cfg = {}) {
      if (prop === "opacity") {
        const from = cfg.from ?? 0.3;
        const to = cfg.to ?? 1.0;
        const period = Math.max(200, Number(cfg.period) || 1200);
        node.style["--gpui-from"] = String(from);
        node.style["--gpui-to"] = String(to);
        node.style.animation = `gpui-pulse ${Math.round(period / 2)}ms ease-in-out infinite alternate`;
      }
      return proxy;
    },
    spin(period = 900) {
      node.style.animation = `gpui-spin ${Math.max(200, Number(period) || 900)}ms linear infinite`;
      return proxy;
    },

    // Events
    on_click(fn) { if (typeof fn === "function") node.events.click = fn; return proxy; },
    on_hover(fn) { if (typeof fn === "function") node.events.hover = fn; return proxy; },
    on_mouse_down(btn, fn) {
      if (typeof btn === "function") node.events.mouseDownLeft = btn;
      else if (btn === "right" && typeof fn === "function") node.events.mouseDownRight = fn;
      else if (typeof fn === "function") node.events.mouseDownLeft = fn;
      return proxy;
    },
    on_mouse_up(btn, fn) {
      if (typeof btn === "function") node.events.mouseUpLeft = btn;
      else if (typeof fn === "function") node.events.mouseUpLeft = fn;
      return proxy;
    },
    on_mouse_move(fn) { if (typeof fn === "function") node.events.mouseMove = fn; return proxy; },
    on_size_change(fn) { if (typeof fn === "function") node.events.sizeChange = fn; return proxy; },
  };

  const proxy = new Proxy(api, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "then") return undefined;
      if (typeof prop === "symbol") return undefined;
      if (!STYLE_KEYS_NOOP.has(prop) && !noopWarned.has(prop)) {
        noopWarned.add(prop);
        if (typeof console !== "undefined" && console.debug) {
          console.debug(`[gpui-shim] unhandled style/builder method: .${String(prop)}()`);
        }
      }
      return () => proxy;
    },
  });

  return proxy;
}

export function div(...args) {
  const b = makeBuilder("div");
  for (const a of args) {
    if (a != null && a !== false && a !== true) b.child(a);
  }
  return b;
}

export function h_flex(...args) {
  const b = makeBuilder("div", {
    baseStyle: { display: "flex", flexDirection: "row", minWidth: "0px" },
  });
  for (const a of args) b.child(a);
  return b;
}

export function v_flex(...args) {
  const b = makeBuilder("div", {
    baseStyle: { display: "flex", flexDirection: "column", minWidth: "0px" },
  });
  for (const a of args) b.child(a);
  return b;
}

export function svg(assetPath) {
  return makeBuilder("svg", {
    asset: String(assetPath || ""),
    baseStyle: { display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: "0" },
  });
}

export function image(assetPath) {
  return makeBuilder("image", {
    asset: String(assetPath || ""),
  });
}

export function paint_path(pathObj, color) {
  return makeBuilder("paint_path", {
    pathData: {
      d: String(pathObj?.d || ""),
      width: Number.isFinite(pathObj?.width) ? pathObj.width : 1,
      color: String(color || "currentColor"),
    },
    baseStyle: { position: "absolute", pointerEvents: "none" },
  });
}

if (typeof globalThis !== "undefined") {
  if (!globalThis.window) globalThis.window = globalThis;
  globalThis.window.paint_path = paint_path;
}

// --- Asset SVG cache & Keyed DOM Renderer / Patcher -------------------------

const svgCache = new Map();
const svgPending = new Map();
let activeSchedulePatch = null;

function resolveAssetUrl(assetPath) {
  const clean = String(assetPath || "").replace(/^\/+/, "");
  return `/assets/${clean}`;
}

function loadSvgMarkup(url) {
  if (svgCache.has(url)) return svgCache.get(url);
  if (typeof fetch !== "function" || svgPending.has(url)) return null;
  const p = fetch(url)
    .then((res) => (res.ok ? res.text() : ""))
    .catch(() => "")
    .then((raw) => {
      svgPending.delete(url);
      // Strip script tags defensively from SVGs
      const safe = String(raw || "").replace(/<script[\s\S]*?<\/script>/gi, "").trim();
      svgCache.set(url, safe);
      if (safe && typeof activeSchedulePatch === "function") activeSchedulePatch();
    });
  svgPending.set(url, p);
  return null;
}

function injectSvg(el, assetPath) {
  const url = resolveAssetUrl(assetPath);
  if (el.__svgAppliedUrl === url) return;
  const markup = loadSvgMarkup(url);
  if (markup === null) return;
  el.__svgAppliedUrl = url;
  if (!markup) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = markup;
  const svgEl = el.querySelector("svg");
  if (svgEl) {
    svgEl.removeAttribute("width");
    svgEl.removeAttribute("height");
    svgEl.style.width = "100%";
    svgEl.style.height = "100%";
    svgEl.style.display = "block";
    if (!svgEl.hasAttribute("fill")) {
      svgEl.setAttribute("fill", "currentColor");
    }
  }
}

function ensureTooltipController(doc) {
  const tipEl = doc.getElementById("gpui-tooltip");
  if (!tipEl) return null;
  let activeTooltipEl = null;
  let pointer = null;
  const moveTip = () => {
    if (!pointer) return;
    const pad = 12;
    const vw = doc.documentElement.clientWidth || 360;
    const vh = doc.documentElement.clientHeight || 600;
    const rect = tipEl.getBoundingClientRect();
    let x = pointer.clientX + 10;
    let y = pointer.clientY + 14;
    if (x + rect.width > vw - pad) x = Math.max(pad, vw - rect.width - pad);
    if (y + rect.height > vh - pad) y = Math.max(pad, pointer.clientY - rect.height - 10);
    tipEl.style.left = `${Math.round(x)}px`;
    tipEl.style.top = `${Math.round(y)}px`;
  };
  return {
    show(el, text, e) {
      activeTooltipEl = el;
      pointer = e;
      if (tipEl.textContent !== text) tipEl.textContent = text;
      tipEl.classList.add("visible");
      moveTip();
    },
    move(el, e) {
      if (activeTooltipEl !== el) return;
      pointer = e;
      moveTip();
    },
    refresh() {
      if (!activeTooltipEl) return;
      const text = activeTooltipEl.__gpuiVNode?.tooltip;
      if (!activeTooltipEl.isConnected || !text) this.hide(activeTooltipEl);
      else if (tipEl.textContent !== text) {
        tipEl.textContent = text;
        moveTip();
      }
    },
    hide(el) {
      if (activeTooltipEl === el) {
        activeTooltipEl = null;
        pointer = null;
        tipEl.classList.remove("visible");
      }
    },
  };
}

function applyElementStyles(el, vnode) {
  const effective = vnode.__hovered && vnode.hoverStyle
    ? Object.assign({}, vnode.style, vnode.hoverStyle)
    : vnode.style;

  const prevKeys = el.__appliedStyleKeys || [];
  for (const k of prevKeys) {
    if (!(k in effective)) {
      if (k.startsWith("--")) el.style.removeProperty(k);
      else el.style[k] = "";
    }
  }

  const nextKeys = [];
  for (const [k, v] of Object.entries(effective)) {
    nextKeys.push(k);
    if (k.startsWith("--")) {
      if (el.style.getPropertyValue(k) !== v) el.style.setProperty(k, v);
    } else if (el.style[k] !== v) {
      el.style[k] = v;
    }
  }
  el.__appliedStyleKeys = nextKeys;
}

function bindEvents(el, vnode, cx, doc, tipCtrl) {
  el.__gpuiVNode = vnode;
  el.__gpuiCx = cx;
  vnode.__hovered = Boolean(el.__gpuiIsHovered);

  if (el.__gpuiListenersAttached) {
    if (vnode.events.sizeChange && el.__gpuiLastObservedW !== undefined) {
      // Keep ResizeObserver alive on existing node
    }
  } else {
    el.__gpuiListenersAttached = true;

    const makeEvtCx = (domEvent) => ({
      notify: () => cx?.notify?.(),
      spawn: (fn) => cx?.spawn?.(fn),
      sleep: (ms) => cx?.sleep?.(ms),
      timer: cx?.timer,
      stop_propagation: () => domEvent?.stopPropagation?.(),
    });

    const makeMouseEvent = (e) => {
      const rect = el.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        clientX: e.clientX,
        clientY: e.clientY,
        button: e.button,
        click_count: e.detail || 1,
        stop_propagation: () => e.stopPropagation(),
        prevent_default: () => e.preventDefault(),
      };
    };

    el.addEventListener("click", (e) => {
      const vn = el.__gpuiVNode;
      if (vn?.events?.click && e.button === 0) {
        vn.events.click(makeMouseEvent(e), makeEvtCx(e));
      }
    });

    el.addEventListener("pointerenter", (e) => {
      el.__gpuiIsHovered = true;
      const vn = el.__gpuiVNode;
      if (vn) {
        vn.__hovered = true;
        if (vn.hoverStyle) applyElementStyles(el, vn);
        if (vn.events?.hover) vn.events.hover(true, makeEvtCx(e));
        if (vn.tooltip && tipCtrl) tipCtrl.show(el, vn.tooltip, e);
      }
    });

    el.addEventListener("pointerleave", (e) => {
      el.__gpuiIsHovered = false;
      const vn = el.__gpuiVNode;
      if (vn) {
        vn.__hovered = false;
        if (vn.hoverStyle) applyElementStyles(el, vn);
        if (vn.events?.hover) vn.events.hover(false, makeEvtCx(e));
        if (tipCtrl) tipCtrl.hide(el);
      }
    });

    el.addEventListener("pointermove", (e) => {
      const vn = el.__gpuiVNode;
      if (!vn) return;
      if (vn.tooltip && tipCtrl) tipCtrl.move(el, e);
      if (vn.events?.mouseMove) vn.events.mouseMove(makeMouseEvent(e), makeEvtCx(e));
    });

    el.addEventListener("mousedown", (e) => {
      const vn = el.__gpuiVNode;
      if (!vn) return;
      if (e.button === 0 && vn.events?.mouseDownLeft) {
        vn.events.mouseDownLeft(makeMouseEvent(e), makeEvtCx(e));
      } else if (e.button === 2 && vn.events?.mouseDownRight) {
        e.preventDefault();
        vn.events.mouseDownRight(makeMouseEvent(e), makeEvtCx(e));
      }
    });

    el.addEventListener("mouseup", (e) => {
      const vn = el.__gpuiVNode;
      if (e.button === 0 && vn?.events?.mouseUpLeft) {
        vn.events.mouseUpLeft(makeMouseEvent(e), makeEvtCx(e));
      }
    });

    el.addEventListener("contextmenu", (e) => {
      if (el.__gpuiVNode?.events?.mouseDownRight) {
        e.preventDefault();
      }
    });
  }

  if (vnode.events.sizeChange && !el.__gpuiResizeObserver && typeof ResizeObserver === "function") {
    const ro = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      el.__gpuiLastObservedW = width;
      el.__gpuiVNode?.events?.sizeChange?.({ width, height }, el.__gpuiCx);
    });
    ro.observe(el);
    el.__gpuiResizeObserver = ro;
  }
}

function vnodeTag(vn) {
  if (typeof vn === "string" || typeof vn === "number") return "#text";
  const d = vn?.__vnodeData || vn;
  if (!d) return "#empty";
  if (d.kind === "image") return "img";
  if (d.kind === "paint_path") return "svg";
  return "div";
}

function patchChildList(parentEl, rawChildren, cx, doc, tipCtrl) {
  const newChildren = (rawChildren || []).flatMap((c) => {
    if (c == null || c === false || c === true) return [];
    return [c];
  });

  // Index existing DOM nodes by GPUI id and by unkeyed tag slot
  const existingById = new Map();
  const existingPool = [];
  for (const child of [...parentEl.childNodes]) {
    if (child.nodeType === 1 && child.__gpuiId) {
      existingById.set(child.__gpuiId, child);
    }
    existingPool.push(child);
  }

  const used = new Set();
  let poolCursor = 0;

  const takeReuseCandidate = (vn) => {
    const d = vn?.__vnodeData || vn;
    if (d?.id && existingById.has(d.id)) {
      const found = existingById.get(d.id);
      if (!used.has(found)) {
        used.add(found);
        return found;
      }
    }
    const wantNodeName = typeof vn === "string" || typeof vn === "number"
      ? "#text"
      : vnodeTag(vn).toUpperCase();
    for (let i = poolCursor; i < existingPool.length; i += 1) {
      const cand = existingPool[i];
      if (used.has(cand) || (cand.nodeType === 1 && cand.__gpuiId && cand.__gpuiId !== d?.id)) continue;
      if (wantNodeName === "#text" && cand.nodeType === 3) {
        used.add(cand);
        poolCursor = i + 1;
        return cand;
      }
      if (wantNodeName !== "#text" && cand.nodeType === 1 && cand.nodeName.toUpperCase() === wantNodeName && (cand.getAttribute("data-kind") || "div") === (d?.kind || "div")) {
        used.add(cand);
        poolCursor = i + 1;
        return cand;
      }
    }
    return null;
  };

  const renderedNodes = newChildren.map((vn) => {
    const reused = takeReuseCandidate(vn);
    return patchOne(reused, vn, cx, doc, tipCtrl);
  });

  for (const oldChild of existingPool) {
    if (!used.has(oldChild)) {
      if (oldChild.nodeType === 1) oldChild.__gpuiResizeObserver?.disconnect?.();
      oldChild.remove();
    }
  }

  for (let i = 0; i < renderedNodes.length; i += 1) {
    const node = renderedNodes[i];
    const currentAt = parentEl.childNodes[i];
    if (currentAt !== node) {
      parentEl.insertBefore(node, currentAt || null);
    }
  }
  annotateSemanticRoles(parentEl, newChildren, renderedNodes);
}

const CHILD_ROLES = new Set(["quota-title", "req-agent", "req-account", "req-badge", "req-label", "req-time"]);

function annotateSemanticRoles(parentEl, newChildren, renderedNodes) {
  for (const node of renderedNodes) {
    if (node?.nodeType === 1 && CHILD_ROLES.has(node.getAttribute("data-magpie-role"))) {
      node.removeAttribute("data-magpie-role");
    }
  }
  const parentId = typeof parentEl.getAttribute === "function" ? (parentEl.getAttribute("id") || parentEl.id || "") : "";
  if (parentId.startsWith("quota-prov-hdr-") || parentId.startsWith("quota-acct-hdr-")) {
    for (let i = 0; i < newChildren.length; i += 1) {
      const d = newChildren[i]?.__vnodeData || newChildren[i];
      const node = renderedNodes[i];
      if (node?.nodeType === 1 && d?.kind === "div" && d?.style?.flex === "1 1 0%") {
        node.setAttribute("data-magpie-role", "quota-title");
        break;
      }
    }
  }
  const dotIdx = newChildren.findIndex((c) => {
    const d = c?.__vnodeData || c;
    return typeof d?.id === "string" && d.id.startsWith("req-dot-");
  });
  if (dotIdx < 0) {
    if (parentEl.getAttribute?.("data-magpie-role") === "req-header") {
      parentEl.removeAttribute("data-magpie-role");
    }
    return;
  }
  parentEl.setAttribute("data-magpie-role", "req-header");
  const timeNode = renderedNodes[dotIdx + 1];
  if (timeNode?.nodeType === 1) {
    timeNode.setAttribute("data-magpie-role", "req-time");
  }
  let spacerIdx = dotIdx;
  for (let i = dotIdx - 1; i >= 0; i -= 1) {
    const d = newChildren[i]?.__vnodeData || newChildren[i];
    if (d?.kind === "div" && d?.style?.flex === "1 1 0%") {
      spacerIdx = i;
      break;
    }
  }
  const labels = [];
  let hasBadge = false;
  for (let i = 0; i < spacerIdx; i += 1) {
    const d = newChildren[i]?.__vnodeData || newChildren[i];
    const node = renderedNodes[i];
    if (node?.nodeType !== 1 || d?.kind !== "div") continue;
    if (d.children?.length === 1 && String(d.children[0]) === "→") continue;
    if (d.style?.borderStyle === "solid" || d.style?.borderWidth || d.style?.backgroundColor) {
      node.setAttribute("data-magpie-role", "req-badge");
      hasBadge = true;
    } else {
      labels.push(node);
    }
  }
  if (hasBadge && labels.length >= 2) {
    labels[0].setAttribute("data-magpie-role", "req-agent");
    labels[1].setAttribute("data-magpie-role", "req-account");
    for (const extra of labels.slice(2)) extra.setAttribute("data-magpie-role", "req-label");
  } else {
    for (const label of labels) label.setAttribute("data-magpie-role", "req-label");
  }
}

export function patchOne(existing, vnodeInput, cx, doc = document, tipCtrl = null) {
  if (typeof vnodeInput === "string" || typeof vnodeInput === "number") {
    const txt = String(vnodeInput);
    if (existing && existing.nodeType === 3) {
      if (existing.nodeValue !== txt) existing.nodeValue = txt;
      return existing;
    }
    return doc.createTextNode(txt);
  }

  const vnode = vnodeInput?.__vnodeData || vnodeInput;
  if (!vnode || !vnode.__vnode) {
    return doc.createTextNode("");
  }

  if (vnode.kind === "paint_path") {
    const el = (existing && existing.nodeType === 1 && existing.getAttribute("data-kind") === "paint_path")
      ? existing
      : doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    el.setAttribute("data-kind", "paint_path");
    el.setAttribute("class", "gpui-paint-path");
    if (vnode.id) { el.id = vnode.id; el.__gpuiId = vnode.id; }
    applyElementStyles(el, vnode);
    let pathEl = el.firstElementChild;
    if (!pathEl) {
      pathEl = doc.createElementNS("http://www.w3.org/2000/svg", "path");
      pathEl.setAttribute("fill", "none");
      pathEl.setAttribute("stroke-linecap", "round");
      pathEl.setAttribute("stroke-linejoin", "round");
      el.appendChild(pathEl);
    }
    const pd = vnode.pathData || {};
    if (pathEl.getAttribute("d") !== (pd.d || "")) pathEl.setAttribute("d", pd.d || "");
    if (pathEl.getAttribute("stroke") !== (pd.color || "currentColor")) pathEl.setAttribute("stroke", pd.color || "currentColor");
    if (pathEl.getAttribute("stroke-width") !== String(pd.width ?? 1)) pathEl.setAttribute("stroke-width", String(pd.width ?? 1));
    return el;
  }

  if (vnode.kind === "image") {
    const el = (existing && existing.nodeType === 1 && existing.getAttribute("data-kind") === "image")
      ? existing
      : doc.createElement("img");
    el.setAttribute("data-kind", "image");
    el.setAttribute("class", "gpui-img");
    el.setAttribute("draggable", "false");
    el.alt = "";
    if (vnode.id) { el.id = vnode.id; el.__gpuiId = vnode.id; }
    else { el.removeAttribute("id"); el.__gpuiId = null; }
    const src = resolveAssetUrl(vnode.asset);
    if (el.getAttribute("src") !== src) el.setAttribute("src", src);
    bindEvents(el, vnode, cx, doc, tipCtrl);
    applyElementStyles(el, vnode);
    return el;
  }

  const el = (existing && existing.nodeType === 1 && existing.getAttribute("data-kind") === vnode.kind)
    ? existing
    : doc.createElement("div");
  el.setAttribute("data-kind", vnode.kind);
  if (vnode.kind === "svg") el.setAttribute("class", "gpui-svg");
  else if (vnode.className) el.setAttribute("class", vnode.className);
  else if (el.className) el.removeAttribute("class");

  if (vnode.id) { el.id = vnode.id; el.__gpuiId = vnode.id; }
  else { el.removeAttribute("id"); el.__gpuiId = null; }

  bindEvents(el, vnode, cx, doc, tipCtrl);
  applyElementStyles(el, vnode);

  if (vnode.kind === "svg") {
    injectSvg(el, vnode.asset);
    return el;
  }

  patchChildList(el, vnode.children, cx, doc, tipCtrl);
  return el;
}

export function mountView(container, renderFn, cx, doc = document) {
  const tipCtrl = ensureTooltipController(doc);
  let rootNode = null;
  const renderOnce = () => {
    const tree = renderFn();
    if (!tree) return;
    const next = patchOne(rootNode, tree, cx, doc, tipCtrl);
    if (next !== rootNode) {
      container.replaceChildren(next);
      rootNode = next;
    }
    tipCtrl?.refresh();
  };
  return {
    renderOnce,
    setScheduler(fn) { activeSchedulePatch = fn; },
  };
}
