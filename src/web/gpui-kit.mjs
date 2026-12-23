// Thin GPUI-to-DOM + SVG shim implementing the exact builder surface used by
// herdr-magpie's mods/routing/main.js with zero modifications to the mod.

export class View {
  init() {}
  render() { return null; }
}

const fmtNum = (n) => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0);

export class PathBuilder {
  constructor(strokeWidth = 1, mode = "stroke") {
    this.width = Number.isFinite(strokeWidth) ? strokeWidth : 1;
    this.mode = mode === "fill" ? "fill" : "stroke";
    this.cmds = [];
  }

  static stroke(width = 1) {
    return new PathBuilder(width, "stroke");
  }

  static fill() {
    return new PathBuilder(0, "fill");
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

  add_polygon(points, closed = true) {
    if (!Array.isArray(points) || points.length === 0) return this;
    let started = false;
    for (const pt of points) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const x = Number(pt[0]);
      const y = Number(pt[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (!started) {
        this.cmds.push(`M ${fmtNum(x)} ${fmtNum(y)}`);
        started = true;
      } else {
        this.cmds.push(`L ${fmtNum(x)} ${fmtNum(y)}`);
      }
    }
    if (started && closed !== false) {
      this.cmds.push("Z");
    }
    return this;
  }

  close() {
    this.cmds.push("Z");
    return this;
  }

  build() {
    return {
      mode: this.mode,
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
    kind, // "div" | "svg" | "image" | "paint_path" | "input"
    id: null,
    className: "",
    style: Object.assign({}, opts.baseStyle || {}),
    hoverStyle: null,
    anim: null, // { type: "loop"|"spin", ... }
    tooltip: null,
    asset: opts.asset || null,
    pathData: opts.pathData || null,
    inputState: opts.inputState || null,
    scrollHandle: null,
    focusHandle: null,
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
    text_size(n) { node.style.fontSize = px(n); node.style.lineHeight = "1.28"; return proxy; },
    line_height(v) {
      node.style.lineHeight = typeof v === "number" ? (v < 4 ? String(v) : px(v)) : String(v);
      return proxy;
    },
    font_family(v) {
      const f = String(v || "").trim();
      if (f) {
        node.style.fontFamily = (f.includes(" ") && !f.startsWith('"') && !f.startsWith("'"))
          ? `"${f}", ui-monospace, "SF Mono", Menlo, monospace`
          : f;
      }
      return proxy;
    },
    font_weight(v) { node.style.fontWeight = String(v); return proxy; },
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
    rounded_t(r = 4) {
      const v = px(r);
      node.style.borderTopLeftRadius = v;
      node.style.borderTopRightRadius = v;
      return proxy;
    },
    rounded_b(r = 4) {
      const v = px(r);
      node.style.borderBottomLeftRadius = v;
      node.style.borderBottomRightRadius = v;
      return proxy;
    },
    rounded_full() { node.style.borderRadius = "9999px"; return proxy; },
    opacity(n) { node.style.opacity = String(n); return proxy; },
    overflow_hidden() { node.style.overflow = "hidden"; return proxy; },
    overflow_x_hidden() { node.style.overflowX = "hidden"; return proxy; },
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
    cursor_text() { node.style.cursor = "text"; return proxy; },
    track_scroll(handle) { node.scrollHandle = handle || null; return proxy; },
    track_focus(handle) { node.focusHandle = handle || null; return proxy; },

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
    transition(prop, cfg = {}) {
      const cssProp = prop === "bg" ? "background-color" : String(prop || "all");
      const duration = Math.max(0, Number(cfg?.duration) || 150);
      const easing = typeof cfg?.easing === "string" && cfg.easing.trim() ? cfg.easing.trim() : "ease";
      const next = `${cssProp} ${duration}ms ${easing}`;
      node.style.transition = node.style.transition ? `${node.style.transition}, ${next}` : next;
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
    on_window_mouse_up(btn, fn) {
      if (typeof btn === "function") node.events.windowMouseUpLeft = btn;
      else if (typeof fn === "function") node.events.windowMouseUpLeft = fn;
      return proxy;
    },
    on_key_down(fn) { if (typeof fn === "function") node.events.keyDown = fn; return proxy; },
    on_mouse_move(fn) { if (typeof fn === "function") node.events.mouseMove = fn; return proxy; },
    on_size_change(fn) { if (typeof fn === "function") node.events.sizeChange = fn; return proxy; },
  };

  const proxy = new Proxy(api, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "then" || prop === "__gpuiEntity") return undefined;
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
      mode: pathObj?.mode === "fill" ? "fill" : "stroke",
      d: String(pathObj?.d || ""),
      width: Number.isFinite(pathObj?.width) ? pathObj.width : 1,
      color: String(color || "currentColor"),
    },
    baseStyle: { position: "absolute", pointerEvents: "none" },
  });
}

export function makeInputBuilder(inputState) {
  return makeBuilder("input", {
    inputState,
    baseStyle: {
      background: "transparent",
      border: "none",
      outline: "none",
      padding: "0px",
      margin: "0px",
      fontFamily: "inherit",
      width: "100%",
      color: "inherit",
      userSelect: "text",
      WebkitUserSelect: "text",
    },
  });
}

if (typeof globalThis !== "undefined") {
  if (!globalThis.window) globalThis.window = globalThis;
  globalThis.window.paint_path = paint_path;
}

// --- Asset SVG cache & Keyed DOM Renderer / Patcher -------------------------

const svgCache = new Map();
const svgTemplateCache = new Map();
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
    .then((res) => {
      if (res.status === 404) return { cache: true, text: "" };
      if (!res.ok) return { cache: false, text: null };
      return res.text().then((text) => ({ cache: true, text }));
    })
    .catch(() => ({ cache: false, text: null }))
    .then(({ cache, text }) => {
      svgPending.delete(url);
      if (!cache || text === null) return;
      // Strip script tags defensively from SVGs
      const safe = String(text).replace(/<script[\s\S]*?<\/script>/gi, "").trim();
      svgCache.set(url, safe);
      svgTemplateCache.delete(url);
      if (safe && typeof activeSchedulePatch === "function") activeSchedulePatch();
    });
  svgPending.set(url, p);
  return null;
}

function normalizeSvgElement(svgEl) {
  svgEl.removeAttribute("width");
  svgEl.removeAttribute("height");
  svgEl.style.width = "100%";
  svgEl.style.height = "100%";
  svgEl.style.display = "block";
  if (!svgEl.hasAttribute("fill")) {
    svgEl.setAttribute("fill", "currentColor");
  }
  for (const shape of svgEl.querySelectorAll("*")) {
    const f = (shape.getAttribute("fill") || "").trim().toLowerCase();
    if (f === "#000" || f === "#000000" || f === "black") shape.setAttribute("fill", "currentColor");
    const s = (shape.getAttribute("stroke") || "").trim().toLowerCase();
    if (s === "#000" || s === "#000000" || s === "black") shape.setAttribute("stroke", "currentColor");
  }
  return svgEl;
}

function injectSvg(el, assetPath) {
  const url = resolveAssetUrl(assetPath);
  if (el.__svgAppliedUrl === url) return;
  const markup = loadSvgMarkup(url);
  if (markup === null) return;
  el.__svgAppliedUrl = url;
  if (!markup) {
    if (typeof el.replaceChildren === "function") el.replaceChildren();
    else el.innerHTML = "";
    return;
  }
  const ownerDoc = el.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (typeof el.replaceChildren === "function" && typeof ownerDoc?.createElement === "function") {
    let template = svgTemplateCache.get(url);
    if (!template) {
      const box = ownerDoc.createElement("div");
      box.innerHTML = markup;
      const svgEl = box.querySelector?.("svg");
      if (svgEl && typeof svgEl.cloneNode === "function") {
        template = normalizeSvgElement(svgEl);
        svgTemplateCache.set(url, template);
      } else {
        el.innerHTML = markup;
        return;
      }
    }
    el.replaceChildren(template.cloneNode(true));
    return;
  }
  el.innerHTML = markup;
  const svgEl = el.querySelector?.("svg");
  if (svgEl) normalizeSvgElement(svgEl);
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

const windowMouseUpRegistry = new WeakMap();

function registerWindowMouseUp(doc, el) {
  if (!doc) return;
  let set = windowMouseUpRegistry.get(doc);
  if (!set) {
    set = new Set();
    windowMouseUpRegistry.set(doc, set);
    const targetWin = doc.defaultView || (typeof window !== "undefined" ? window : null);
    targetWin?.addEventListener?.("mouseup", (e) => {
      if (e.button !== 0) return;
      for (const item of [...set]) {
        if (!item.parentNode && item.isConnected === false) {
          set.delete(item);
          continue;
        }
        const vn = item.__gpuiVNode;
        const fn = vn?.events?.windowMouseUpLeft;
        if (!fn) {
          set.delete(item);
          continue;
        }
        const rect = item.getBoundingClientRect ? item.getBoundingClientRect() : { left: 0, top: 0 };
        const evtCx = makeBoundEvtCx(item.__gpuiCx, e);
        fn({
          x: (e.clientX || 0) - rect.left,
          y: (e.clientY || 0) - rect.top,
          clientX: e.clientX || 0,
          clientY: e.clientY || 0,
          button: e.button,
          click_count: e.detail || 1,
          stop_propagation: () => e.stopPropagation?.(),
          prevent_default: () => e.preventDefault?.(),
        }, evtCx);
      }
    });
  }
  set.add(el);
}

function makeBoundEvtCx(cx, domEvent) {
  const evtCx = {
    __stopped: false,
    notify: (target) => cx?.notify?.(target),
    spawn: (fn, opts) => cx?.spawn?.(fn, opts),
    sleep: (ms) => cx?.sleep?.(ms),
    timer: cx?.timer,
    open_url: (url) => cx?.open_url?.(url),
    write_to_clipboard: (txt) => cx?.write_to_clipboard?.(txt),
    read_from_clipboard: () => cx?.read_from_clipboard?.(),
    focus_handle: () => cx?.focus_handle?.(),
    new: (Cls, p) => cx?.new?.(Cls, p),
    listener: (f) => f,
    stop_propagation: () => {
      evtCx.__stopped = true;
      domEvent?.stopPropagation?.();
    },
  };
  return evtCx;
}

function bindEvents(el, vnode, cx, doc, tipCtrl) {
  el.__gpuiVNode = vnode;
  el.__gpuiCx = cx;
  vnode.__hovered = Boolean(el.__gpuiIsHovered);

  if (vnode.events.windowMouseUpLeft) {
    registerWindowMouseUp(doc, el);
  }

  if (el.__gpuiListenersAttached) {
    if (vnode.events.sizeChange && el.__gpuiLastObservedW !== undefined) {
      // Keep ResizeObserver alive on existing node
    }
  } else {
    el.__gpuiListenersAttached = true;

    const makeEvtCx = (domEvent) => makeBoundEvtCx(el.__gpuiCx, domEvent);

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

    el.addEventListener("keydown", (e) => {
      const vn = el.__gpuiVNode;
      if (!vn?.events?.keyDown) return;
      const key = String(e.key || "").toLowerCase();
      const keystroke = (e.shiftKey && key === "tab") ? "shift-tab" : key;
      const evtCx = makeEvtCx(e);
      vn.events.keyDown({
        key,
        keystroke,
        shift: Boolean(e.shiftKey),
        modifiers: {
          shift: Boolean(e.shiftKey),
          control: Boolean(e.ctrlKey),
          alt: Boolean(e.altKey),
          platform: Boolean(e.metaKey),
        },
      }, evtCx);
      if (evtCx.__stopped && (key === "tab" || key === "escape")) {
        e.preventDefault?.();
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
  if (vn?.__gpuiEntity === true) return "#entity";
  const d = vn?.__vnodeData || vn;
  if (!d) return "#empty";
  if (d.kind === "image") return "img";
  if (d.kind === "paint_path") return "svg";
  if (d.kind === "input") return "input";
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
    if (vn?.__gpuiEntity === true) {
      for (const cand of existingPool) {
        if (!used.has(cand) && cand.nodeType === 1 && cand.__gpuiEntity === vn) {
          used.add(cand);
          return cand;
        }
      }
      return null;
    }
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
      if (used.has(cand) || (cand.nodeType === 1 && cand.__gpuiId && cand.__gpuiId !== d?.id) || cand.__gpuiEntity) continue;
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
      disconnectSubtreeObservers(oldChild);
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

function disconnectSubtreeObservers(node) {
  if (!node || node.nodeType !== 1) return;
  if (node.__gpuiResizeObserver) {
    node.__gpuiResizeObserver.disconnect?.();
    delete node.__gpuiResizeObserver;
  }
  const kids = node.childNodes;
  if (kids) {
    for (let i = 0; i < kids.length; i += 1) {
      disconnectSubtreeObservers(kids[i]);
    }
  }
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

  if (vnodeInput?.__gpuiEntity === true) {
    const entity = vnodeInput;
    const entityCx = entity._cx || cx;
    const subTree = entity.view?.render?.(entityCx);
    const dom = patchOne(existing, subTree, entityCx, doc, tipCtrl);
    if (dom && dom.nodeType === 1) {
      dom.__gpuiEntity = entity;
    }
    entity._el = dom;
    entity._doc = doc;
    entity._tipCtrl = tipCtrl;
    return dom;
  }

  const vnode = vnodeInput?.__vnodeData || vnodeInput;
  if (!vnode || !vnode.__vnode) {
    return doc.createTextNode("");
  }

  if (vnode.kind === "input") {
    const el = (existing && existing.nodeType === 1 && existing.getAttribute("data-kind") === "input")
      ? existing
      : doc.createElement("input");
    el.setAttribute("data-kind", "input");
    el.setAttribute("spellcheck", "false");
    el.setAttribute("autocomplete", "off");
    if (vnode.id) { el.id = vnode.id; el.__gpuiId = vnode.id; }
    else { el.removeAttribute("id"); el.__gpuiId = null; }
    const st = vnode.inputState;
    el.__gpuiInputState = st;
    if (!el.__gpuiInputListenersAttached) {
      el.__gpuiInputListenersAttached = true;
      el.addEventListener("input", (e) => {
        el.__gpuiInputState?._setFromDom?.(el.value, makeBoundEvtCx(el.__gpuiCx, e));
      });
      el.addEventListener("focus", (e) => {
        el.__gpuiInputState?._setFocusedFromDom?.(true, makeBoundEvtCx(el.__gpuiCx, e));
      });
      el.addEventListener("blur", (e) => {
        el.__gpuiInputState?._setFocusedFromDom?.(false, makeBoundEvtCx(el.__gpuiCx, e));
      });
      el.addEventListener("keydown", (e) => {
        if (String(e.key || "") === "Enter") {
          e.preventDefault?.();
          e.stopPropagation?.();
          const curSt = el.__gpuiInputState;
          if (curSt) curSt.emit("submit", { value: curSt.value() }, makeBoundEvtCx(el.__gpuiCx, e));
        }
      });
    }
    bindEvents(el, vnode, cx, doc, tipCtrl);
    applyElementStyles(el, vnode);
    if (st) {
      st._domInput = el;
      const wantType = st._masked ? "password" : "text";
      if (el.type !== wantType) el.type = wantType;
      const wantPlaceholder = st.placeholder || "";
      if (el.placeholder !== wantPlaceholder) el.placeholder = wantPlaceholder;
      const curVal = st.value();
      if (el.value !== curVal) el.value = curVal;
      if (st._wantFocus) {
        st._wantFocus = false;
        const scheduleFocus = () => {
          try { el.focus?.({ preventScroll: true }); } catch (_) {
            try { el.focus?.(); } catch (_) {}
          }
        };
        if (typeof queueMicrotask === "function") queueMicrotask(scheduleFocus);
        else scheduleFocus();
      }
    }
    return el;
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
      el.appendChild(pathEl);
    }
    const pd = vnode.pathData || {};
    const d = pd.d || "";
    const color = pd.color || "currentColor";
    if (pathEl.getAttribute("d") !== d) pathEl.setAttribute("d", d);
    if (pd.mode === "fill") {
      if (pathEl.getAttribute("fill") !== color) pathEl.setAttribute("fill", color);
      if (pathEl.getAttribute("stroke") !== "none") pathEl.setAttribute("stroke", "none");
      if (pathEl.getAttribute("stroke-width") !== null) pathEl.removeAttribute("stroke-width");
      if (pathEl.getAttribute("stroke-linecap") !== null) pathEl.removeAttribute("stroke-linecap");
      if (pathEl.getAttribute("stroke-linejoin") !== null) pathEl.removeAttribute("stroke-linejoin");
    } else {
      if (pathEl.getAttribute("fill") !== "none") pathEl.setAttribute("fill", "none");
      if (pathEl.getAttribute("stroke") !== color) pathEl.setAttribute("stroke", color);
      const sw = String(pd.width ?? 1);
      if (pathEl.getAttribute("stroke-width") !== sw) pathEl.setAttribute("stroke-width", sw);
      if (pathEl.getAttribute("stroke-linecap") !== "round") pathEl.setAttribute("stroke-linecap", "round");
      if (pathEl.getAttribute("stroke-linejoin") !== "round") pathEl.setAttribute("stroke-linejoin", "round");
    }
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

  if (vnode.scrollHandle) {
    vnode.scrollHandle._el = el;
  }
  if (vnode.focusHandle) {
    if (el.getAttribute("tabindex") === null) el.setAttribute("tabindex", "-1");
    if (!vnode.style.outline) el.style.outline = "none";
    vnode.focusHandle._el = el;
  }

  if (vnode.kind === "svg") {
    injectSvg(el, vnode.asset);
    return el;
  }

  patchChildList(el, vnode.children, cx, doc, tipCtrl);
  return el;
}

export function patchEntity(entity) {
  if (!entity || entity._released || !entity._el || !entity._el.parentNode) return false;
  const doc = entity._doc || (typeof document !== "undefined" ? document : null);
  if (!doc) return false;
  const parent = entity._el.parentNode;
  const prev = entity._el;
  const next = patchOne(prev, entity, entity._cx, doc, entity._tipCtrl || null);
  if (next !== prev && parent) {
    parent.replaceChild(next, prev);
  }
  entity._tipCtrl?.refresh?.();
  return true;
}

let measureCanvasCtx = undefined;
const textWidthCache = new Map();
const TEXT_WIDTH_CACHE_MAX = 2048;

function getMeasureCanvasCtx() {
  if (measureCanvasCtx !== undefined) return measureCanvasCtx;
  try {
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const canvas = document.createElement("canvas");
      measureCanvasCtx = canvas?.getContext?.("2d") || null;
      return measureCanvasCtx;
    }
  } catch (_) { /* ignore canvas unavailability */ }
  measureCanvasCtx = null;
  return null;
}

function measureBrowserTextW(str, pxSize, bold, view) {
  const text = String(str ?? "");
  if (!text) return 0;
  const ctx = getMeasureCanvasCtx();
  if (!ctx) {
    return typeof view?.estTextW === "function" ? view.estTextW(text, pxSize, bold) : Math.ceil(text.length * pxSize * 0.6);
  }
  const key = `${bold ? 1 : 0}|${pxSize}|${text}`;
  const cached = textWidthCache.get(key);
  if (cached !== undefined) return cached;
  ctx.font = `${bold ? 600 : 400} ${pxSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif`;
  try {
    ctx.letterSpacing = "-0.015em";
  } catch (_) { /* older engines ignore letterSpacing */ }
  const width = Math.ceil(ctx.measureText(text).width) + 1;
  if (textWidthCache.size >= TEXT_WIDTH_CACHE_MAX) {
    textWidthCache.clear();
  }
  textWidthCache.set(key, width);
  return width;
}

export function installBrowserStageLayout(view, customMeasureFn = null) {
  if (!view || typeof view.acctPillLayout !== "function") return view;
  const origAcctPillLayout = view.acctPillLayout;
  const measure = typeof customMeasureFn === "function"
    ? customMeasureFn
    : (str, pxSize, bold) => measureBrowserTextW(str, pxSize, bold, view);

  view.acctPillLayout = function browserAcctPillLayout(W, agentW = null) {
    const base = origAcctPillLayout.call(this, W, agentW);
    if (!base || !Array.isArray(base.rows)) return base;

    const effW = W === undefined ? (this.size?.width || 336) : W;
    const { BORDER, PAD_X, DIVIDER_W, ax, agentW: effAgentW, minSky, maxAcctW, rows } = base;

    for (const spec of rows) {
      const nameW = measure(spec.name, 11, true);
      const modelW = spec.model ? measure(spec.model, 9.5, false) : 0;
      spec.nameW = nameW;
      spec.modelW = modelW;
      spec.pillNameW = nameW;
      spec.pillModelW = modelW;
      spec.fullNeed = BORDER + PAD_X * 2 + nameW + (spec.model ? DIVIDER_W + modelW : 0);
    }

    const maxFullNeed = Math.max(0, ...rows.map((r) => r.fullNeed));
    const pillW = Math.max(64, Math.min(maxAcctW, Math.round(maxFullNeed)));
    const sx = Math.max(ax + effAgentW + minSky, effW - ax - pillW);
    const acctW = Math.max(64, Math.min(pillW, effW - ax - sx));

    for (const spec of rows) {
      if (!spec.model) {
        spec.rowNameMax = Math.max(0, acctW - BORDER - PAD_X * 2);
        spec.rowModelMax = 0;
        spec.nameTxt = spec.name;
        spec.modelTxt = "";
      } else {
        const rowInnerW = Math.max(0, acctW - BORDER - PAD_X * 2 - DIVIDER_W);
        if (spec.pillNameW + spec.pillModelW <= rowInnerW) {
          spec.rowModelMax = spec.pillModelW;
          spec.rowNameMax = Math.max(spec.pillNameW, rowInnerW - spec.pillModelW);
        } else {
          const halfModel = Math.ceil(rowInnerW * 0.50);
          const halfName = Math.max(0, rowInnerW - halfModel);
          if (spec.pillNameW <= halfName) {
            spec.rowNameMax = spec.pillNameW;
            spec.rowModelMax = Math.max(0, rowInnerW - spec.rowNameMax);
          } else if (spec.pillModelW <= halfModel) {
            spec.rowModelMax = spec.pillModelW;
            spec.rowNameMax = Math.max(0, rowInnerW - spec.rowModelMax);
          } else {
            spec.rowNameMax = halfName;
            spec.rowModelMax = halfModel;
          }
        }
        spec.nameTxt = spec.name;
        spec.modelTxt = spec.model;
      }
    }

    return {
      ...base,
      pillW: acctW,
      sx,
      acctW,
      sky: sx - (ax + effAgentW),
      rows,
    };
  };

  return view;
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
