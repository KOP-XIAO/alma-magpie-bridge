// Browser-side `herdr` host module shim talking to alma-magpie-bridge.

const DARK_THEME = {
  background: "#14161a",
  surface: "#181b20",
  popover: "#181b20",
  canvas: "#111317",
  raised: "#1e2229",
  selected: "#29303d",
  hover: "#242933",
  border: "#2a2f3a",
  foreground: "#eceef2",
  muted: "#9ca3b3",
  dim: "#939dac",
  accent: "#5e95d7",
  blocked: "#d4b06a",
};

const LIGHT_THEME = {
  background: "#f6f7f9",
  surface: "#f6f7f9",
  popover: "#ffffff",
  canvas: "#ffffff",
  raised: "#eef0f4",
  selected: "#dde6f5",
  hover: "#e7ebf1",
  border: "#d8dee6",
  foreground: "#171a21",
  muted: "#586070",
  dim: "#626d7e",
  accent: "#2d6cdf",
  blocked: "#c08428",
};

const localShared = new Map();

const getBoot = () => globalThis.__ALMA_MAGPIE_BOOT__ || {};

export function getThemeMode() {
  try {
    return localStorage.getItem("almaMagpie.theme") || "auto";
  } catch (_) {
    return "auto";
  }
}

export function setThemeMode(mode) {
  try {
    localStorage.setItem("almaMagpie.theme", mode);
  } catch (_) { /* ignore */ }
}

export function isDarkTheme() {
  const mode = getThemeMode();
  if (mode === "light") return false;
  if (mode === "dark") return true;
  if (typeof globalThis.matchMedia === "function") {
    return globalThis.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return true;
}

export function theme() {
  return isDarkTheme() ? DARK_THEME : LIGHT_THEME;
}

export function settings() {
  return { zoom: 1 };
}

export function appHome() {
  return getBoot().appHome || "";
}

function hostWindow() {
  const visible = typeof document === "undefined" ? true : !document.hidden;
  const active = typeof document === "undefined" || typeof document.hasFocus !== "function"
    ? visible
    : (visible && document.hasFocus());
  return {
    platform: "macos",
    visible,
    active,
  };
}

export function checking() {
  return false;
}

export function layout() {
  return {
    type: "pane",
    content: { mod: "routing" },
    hidden: typeof document !== "undefined" && Boolean(document.hidden),
  };
}

export function props() {
  return {};
}

export function layoutOptions() {
  return {};
}

export async function hc(_args = []) {
  return { code: 0, stdout: '{"machines":[]}', stderr: "" };
}

export { hostWindow as window };

function triggerTokenReload() {
  if (typeof window === "undefined" || typeof window.location?.reload !== "function") return;
  try {
    const key = "almaMagpie.lastTokenReload";
    const now = Date.now();
    const prev = Number(globalThis.sessionStorage?.getItem(key) || 0);
    if (now - prev < 5000) return;
    globalThis.sessionStorage?.setItem(key, String(now));
  } catch (_) { /* ignore storage restrictions */ }
  window.location.reload();
}

async function apiPost(endpoint, payload, timeoutMs = 30000) {
  const boot = getBoot();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs + 2000));
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Alma-Magpie-Token": boot.token || "",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 && String(data.error || "").includes("session token")) {
        triggerTokenReload();
      }
      const err = new Error(data.error || `HTTP ${res.status}`);
      if (typeof data.code === "string" && data.code) {
        err.code = data.code;
      }
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function exec(cmd, args = [], opts = {}) {
  return apiPost("/api/exec", { cmd, args, opts }, opts?.timeout || 30000);
}

export async function readTextFile(filePath) {
  const boot = getBoot();
  const res = await apiPost("/api/readfile", {
    path: filePath,
    demoOverride: Boolean(boot.demo),
  }, 5000);
  return String(res.content ?? "");
}

export async function writeTextFile(filePath, content, expected = null) {
  const boot = getBoot();
  if (boot.demo) return null;
  await apiPost("/api/writefile", {
    path: filePath,
    content: String(content ?? ""),
    expected,
  }, 5000);
  return null;
}

export function notify(n = {}) {
  const boot = getBoot();
  if (typeof document !== "undefined") {
    const host = document.getElementById("gpui-toasts");
    if (host) {
      const card = document.createElement("div");
      const level = n.level || "info";
      card.className = `gpui-toast ${level}`;
      const titleEl = document.createElement("div");
      titleEl.className = "gpui-toast-title";
      titleEl.textContent = String(n.title || "Magpie");
      const bodyEl = document.createElement("div");
      bodyEl.className = "gpui-toast-body";
      bodyEl.textContent = String(n.body || "");
      card.append(titleEl, bodyEl);
      card.addEventListener("click", () => card.remove());
      host.prepend(card);
      while (host.children.length > 4) host.lastElementChild?.remove();
      setTimeout(() => card.remove(), Math.max(2500, Number(n.timeout) || 5500));
    }
  }
  fetch("/api/notify", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Alma-Magpie-Token": boot.token || "",
    },
    body: JSON.stringify(n),
  }).catch(() => {});
}

export function shared(key) {
  return localShared.get(key);
}

export function setShared(key, value) {
  localShared.set(key, value);
  const boot = getBoot();
  fetch("/api/shared", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Alma-Magpie-Token": boot.token || "",
    },
    body: JSON.stringify({ key, value }),
  }).catch(() => {});
  return null;
}
