import { mountView } from "/shim/gpui-kit.mjs";
import { getThemeMode, isDarkTheme, setThemeMode, theme } from "/shim/herdr.mjs";
import Routing from "/mod/main.js";

function syncNativeTheme(t) {
  try {
    window.webkit?.messageHandlers?.magpieTheme?.postMessage({
      mode: getThemeMode(),
      dark: isDarkTheme(),
      surface: t.surface,
    });
  } catch (_) { /* ignore when outside native WKWebView */ }
}

function syncRootBackdrop() {
  const t = theme();
  document.documentElement.style.background = t.surface;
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

function connectHotReload() {
  if (typeof EventSource !== "function") return;
  const knownBootId = globalThis.__ALMA_MAGPIE_BOOT__?.bootId || "";
  const es = new EventSource("/api/events");
  es.addEventListener("init", (ev) => {
    try {
      const payload = JSON.parse(ev.data || "{}");
      if (knownBootId && payload.bootId && payload.bootId !== knownBootId) {
        window.location.reload();
      }
    } catch (_) { /* ignore malformed init */ }
  });
  es.addEventListener("reload", () => {
    window.location.reload();
  });
}

async function main() {
  const appEl = document.getElementById("app");
  if (!appEl) return;

  const view = new Routing();
  const timers = [];
  let scheduled = false;

  const renderNow = () => {
    scheduled = false;
    try {
      mounted.renderOnce();
    } catch (err) {
      console.error("[alma-magpie] render failed:", err);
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

  const cx = {
    notify: scheduleRender,
    stop_propagation: () => {},
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
    spawn: (fn) => {
      Promise.resolve().then(() => fn(cx)).catch((err) => {
        console.error("[alma-magpie] spawned task error:", err);
      });
    },
    timer: {
      every(ms, fn) {
        const id = setInterval(() => fn(cx), Math.max(16, Number(ms) || 33));
        timers.push(id);
        return id;
      },
      after(ms, fn) {
        return setTimeout(() => fn(cx), Math.max(0, Number(ms) || 0));
      },
    },
  };

  const mounted = mountView(appEl, () => view.render(cx), cx, document);
  mounted.setScheduler(scheduleRender);

  syncRootBackdrop();
  wireThemePill(scheduleRender);
  view.init({}, cx);
  renderNow();
  connectHotReload();

  const onVisibilityChange = () => scheduleRender();
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  window.addEventListener("beforeunload", () => {
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    for (const id of timers) clearInterval(id);
  });
}

main().catch((err) => {
  window.__ALMA_MAGPIE_BOOT_ERR__ = String(err?.stack || err);
  console.error("[alma-magpie] fatal boot error:", err);
  const el = document.getElementById("app");
  if (el) el.textContent = `Bridge boot error: ${err?.message || err}`;
});
