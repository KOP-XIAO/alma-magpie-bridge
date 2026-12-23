import { installBrowserStageLayout, mountView, patchEntity } from "/shim/gpui-kit.mjs";
import { getThemeMode, isDarkTheme, setThemeMode, theme } from "/shim/herdr.mjs";
import Routing from "/mod/main.js";

let lastClipboardText = "";

function writeClipboard(text) {
  const str = String(text ?? "");
  lastClipboardText = str;
  try {
    if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
      navigator.clipboard.writeText(str).catch(() => {});
      return;
    }
  } catch (_) { /* fall back to execCommand */ }
  try {
    if (typeof document !== "undefined" && document.body) {
      const ta = document.createElement("textarea");
      ta.value = str;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand?.("copy");
      ta.remove();
    }
  } catch (_) { /* ignore clipboard failure */ }
}

function syncNativeTheme(t) {
  try {
    window.webkit?.messageHandlers?.magpieTheme?.postMessage({
      mode: getThemeMode(),
      dark: isDarkTheme(),
      surface: t.surface,
    });
  } catch (_) { /* ignore when outside native WKWebView */ }
}

function openExternalUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch (_) {
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
  try {
    if (window.webkit?.messageHandlers?.magpieOpenUrl?.postMessage) {
      window.webkit.messageHandlers.magpieOpenUrl.postMessage({ url: parsed.href });
      return;
    }
  } catch (_) { /* fall back to window.open */ }
  if (typeof window.open === "function") {
    window.open(parsed.href, "_blank", "noopener,noreferrer");
  }
}

function syncRootBackdrop() {
  const t = theme();
  const root = document.documentElement;
  root.style.background = t.surface;
  root.style.setProperty("--alma-surface", t.surface);
  root.style.setProperty("--alma-canvas", t.canvas);
  root.style.setProperty("--alma-hover", t.hover);
  root.style.setProperty("--alma-border", t.border);
  root.style.setProperty("--alma-muted", t.muted);
  root.style.setProperty("--alma-foreground", t.foreground);
  document.body.style.background = t.surface;
  document.body.style.color = t.foreground;
  syncNativeTheme(t);
}

function wireThemePill(scheduleRender) {
  const pill = document.getElementById("alma-theme-pill");
  if (!pill) return;
  const labels = { auto: "Auto", dark: "Dark", light: "Light" };
  const order = ["auto", "dark", "light"];
  const refreshLabel = () => {
    pill.textContent = labels[getThemeMode()] || "Auto";
  };
  refreshLabel();
  pill.addEventListener("click", () => {
    const cur = getThemeMode();
    const next = order[(order.indexOf(cur) + 1) % order.length];
    setThemeMode(next);
    refreshLabel();
    syncRootBackdrop();
    scheduleRender();
  });
  if (typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener?.("change", () => {
      if (getThemeMode() === "auto") {
        syncRootBackdrop();
        scheduleRender();
      }
    });
  }
}

function createClientId() {
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
  } catch (_) { /* fallback below */ }
  return `magpie-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getClientKind() {
  try {
    if (typeof window !== "undefined" && window.webkit?.messageHandlers?.magpieTheme) {
      return "floating";
    }
  } catch (_) { /* ignore */ }
  return "sidebar";
}

function isPageVisible() {
  if (typeof document !== "undefined") {
    if (typeof document.visibilityState === "string" && document.visibilityState !== "visible") {
      return false;
    }
    if (document.hidden) return false;
  }
  if (typeof window !== "undefined" && typeof window.innerWidth === "number" && typeof window.innerHeight === "number") {
    if (window.innerWidth === 0 || window.innerHeight === 0) return false;
  }
  return true;
}

function createClientReporter() {
  const clientId = createClientId();
  const kind = getClientKind();
  let lastReportedVisible = null;
  let closedReported = false;

  const sendState = ({ visible, closed = false, force = false } = {}) => {
    if (closed) {
      if (closedReported) return;
      closedReported = true;
      lastReportedVisible = false;
    } else {
      closedReported = false;
      const nextVisible = Boolean(visible);
      if (!force && lastReportedVisible === nextVisible) return;
      lastReportedVisible = nextVisible;
    }
    const token = globalThis.__ALMA_MAGPIE_BOOT__?.token;
    if (!token || typeof fetch !== "function") return;
    const payload = {
      clientId,
      kind,
      visible: closed ? false : Boolean(visible),
      ...(closed ? { closed: true } : {}),
    };
    fetch("/api/client-state", {
      method: "POST",
      keepalive: Boolean(closed),
      headers: {
        "Content-Type": "application/json",
        "X-Alma-Magpie-Token": token,
      },
      body: JSON.stringify(payload),
    }).catch(() => {});
  };

  return {
    clientId,
    kind,
    reportVisibility(force = false) {
      sendState({ visible: isPageVisible(), force });
    },
    reportClosed() {
      sendState({ visible: false, closed: true });
    },
  };
}

function connectHotReload(reporter) {
  if (typeof EventSource !== "function") return null;
  const knownBootId = globalThis.__ALMA_MAGPIE_BOOT__?.bootId || "";
  const token = globalThis.__ALMA_MAGPIE_BOOT__?.token || "";
  let closed = false;
  let activeEs = null;
  let retryTimer = null;

  const open = () => {
    if (closed) return;
    const params = new URLSearchParams({
      kind: reporter.kind,
      clientId: reporter.clientId,
      visible: isPageVisible() ? "1" : "0",
      ...(token ? { token } : {}),
    });
    const es = new EventSource(`/api/events?${params.toString()}`);
    activeEs = es;
    es.addEventListener("init", (ev) => {
      try {
        const payload = JSON.parse(ev.data || "{}");
        if (knownBootId && payload.bootId && payload.bootId !== knownBootId) {
          window.location.reload();
          return;
        }
      } catch (_) { /* ignore malformed init */ }
      reporter.reportVisibility(true);
    });
    es.addEventListener("reload", () => {
      window.location.reload();
    });
    es.addEventListener("error", () => {
      if (activeEs !== es) return;
      try { es.close(); } catch (_) {}
      activeEs = null;
      if (closed || retryTimer) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        open();
      }, 1500);
    });
  };

  const shutdown = () => {
    closed = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (activeEs) {
      try { activeEs.close(); } catch (_) {}
      activeEs = null;
    }
  };
  if (typeof window?.addEventListener === "function") {
    window.addEventListener("pagehide", shutdown);
    window.addEventListener("beforeunload", shutdown);
  }

  open();
  return {
    close: shutdown,
  };
}

async function main() {
  const appEl = document.getElementById("app");
  if (!appEl) return;

  const view = new Routing();
  installBrowserStageLayout(view);
  const intervals = new Set();
  const timeouts = new Set();
  let scheduled = false;
  let entityScheduled = false;
  const dirtyEntities = new Set();

  const renderNow = () => {
    scheduled = false;
    dirtyEntities.clear();
    try {
      mounted.renderOnce();
    } catch (err) {
      console.error("[alma-magpie] render failed:", err);
    }
  };

  const renderEntitiesNow = () => {
    entityScheduled = false;
    if (scheduled) {
      dirtyEntities.clear();
      return;
    }
    const list = [...dirtyEntities];
    dirtyEntities.clear();
    for (const ent of list) {
      try {
        if (!patchEntity(ent)) {
          scheduleRender();
          return;
        }
      } catch (err) {
        console.error("[alma-magpie] entity render failed:", err);
      }
    }
  };

  const scheduleRender = () => {
    if (scheduled) return;
    scheduled = true;
    if (typeof document !== "undefined" && document.hidden) {
      setTimeout(renderNow, 32);
    } else {
      requestAnimationFrame(renderNow);
    }
  };

  const scheduleEntityRender = (entity) => {
    if (!entity || entity._released) return;
    if (scheduled) return;
    dirtyEntities.add(entity);
    if (entityScheduled) return;
    entityScheduled = true;
    if (typeof document !== "undefined" && document.hidden) {
      setTimeout(renderEntitiesNow, 32);
    } else {
      requestAnimationFrame(renderEntitiesNow);
    }
  };

  const cx = {
    notify: (target) => {
      if (target?.__gpuiEntity === true) scheduleEntityRender(target);
      else scheduleRender();
    },
    stop_propagation: () => {},
    open_url: openExternalUrl,
    write_to_clipboard: writeClipboard,
    read_from_clipboard: () => lastClipboardText || undefined,
    listener: (fn) => fn,
    focus_handle: () => {
      const handle = {
        __focusHandle: true,
        _el: null,
        focus() {
          if (!handle._el) return;
          try { handle._el.focus?.({ preventScroll: true }); } catch (_) {
            try { handle._el.focus?.(); } catch (_) {}
          }
        },
        is_focused() {
          return Boolean(handle._el && typeof document !== "undefined" && document.activeElement === handle._el);
        },
        release() {
          handle._el = null;
          return true;
        },
      };
      return handle;
    },
    new(ViewClass, initProps = {}) {
      const inst = new ViewClass();
      const entity = {
        __gpuiEntity: true,
        view: inst,
        props: initProps,
        _el: null,
        _doc: null,
        _tipCtrl: null,
        _cx: cx,
        _released: false,
        set_props(nextProps) {
          if (entity._released) return;
          entity.props = nextProps;
          inst.update?.(nextProps, cx);
          cx.notify(entity);
        },
        release() {
          if (entity._released) return false;
          entity._released = true;
          dirtyEntities.delete(entity);
          entity._el = null;
          try { inst.close?.(); } catch (_) {}
          return true;
        },
      };
      inst.init?.(initProps, cx);
      return entity;
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
    spawn: (fn) => {
      Promise.resolve().then(() => fn(cx)).catch((err) => {
        console.error("[alma-magpie] spawned task error:", err);
      });
    },
    timer: {
      every(ms, fn) {
        const id = setInterval(() => fn(cx), Math.max(16, Number(ms) || 33));
        intervals.add(id);
        return {
          cancel() {
            clearInterval(id);
            intervals.delete(id);
          },
        };
      },
      after(ms, fn) {
        const id = setTimeout(() => {
          timeouts.delete(id);
          fn(cx);
        }, Math.max(0, Number(ms) || 0));
        timeouts.add(id);
        return {
          cancel() {
            clearTimeout(id);
            timeouts.delete(id);
          },
        };
      },
    },
  };

  const mounted = mountView(appEl, () => view.render(cx), cx, document);
  mounted.setScheduler(scheduleRender);

  const reporter = createClientReporter();
  syncRootBackdrop();
  wireThemePill(scheduleRender);
  view.init({}, cx);
  renderNow();
  let es = connectHotReload(reporter);

  const onVisibilityChange = () => {
    scheduleRender();
    reporter.reportVisibility();
  };
  const onResize = () => reporter.reportVisibility();
  const onPageShow = () => {
    if ((!es || es.readyState === 2) && typeof EventSource === "function") {
      es = connectHotReload(reporter);
    }
    reporter.reportVisibility(true);
  };
  const onPageHide = () => {
    reporter.reportClosed();
    try { es?.close(); } catch (_) {}
  };
  const onBeforeUnload = () => {
    reporter.reportClosed();
    try { es?.close(); } catch (_) {}
    try { view.close?.(); } catch (_) {}
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("pagehide", onPageHide);
    }
    for (const id of intervals) clearInterval(id);
    for (const id of timeouts) clearTimeout(id);
    intervals.clear();
    timeouts.clear();
  };

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", onResize);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
  }
}

main().catch((err) => {
  window.__ALMA_MAGPIE_BOOT_ERR__ = String(err?.stack || err);
  console.error("[alma-magpie] fatal boot error:", err);
  const el = document.getElementById("app");
  if (el) el.textContent = `Bridge boot error: ${err?.message || err}`;
});
