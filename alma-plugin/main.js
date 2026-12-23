// Alma UI plugin (`alma-plugin-api` v0.1.2 compatible):
// Hosts or connects to the loopback bridge, displays live Magpie routing status
// in Alma's Status Bar over SSE (with polling fallback), opens Alma's docked
// Browser or the independent floating window, and supports one-click updates.

import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const DEFAULT_BRIDGE_URL = "http://127.0.0.1:3426";
const DEFAULT_GITHUB_MANIFEST_URL = "https://raw.githubusercontent.com/KOP-XIAO/alma-magpie-bridge/main/manifest.json";
const DEFAULT_GITHUB_CONTENTS_MANIFEST_URL = "https://api.github.com/repos/KOP-XIAO/alma-magpie-bridge/contents/manifest.json";
const REPO_URL = "https://github.com/KOP-XIAO/alma-magpie-bridge";
const LAUNCH_LABEL = "com.alma-magpie.bridge";
const importedModuleCache = new Map();

function resolveManifestLocation() {
  const rootManifest = fileURLToPath(new URL("../manifest.json", import.meta.url));
  if (existsSync(rootManifest)) {
    return { manifestPath: rootManifest, pluginRoot: dirname(rootManifest) };
  }
  const localManifest = fileURLToPath(new URL("./manifest.json", import.meta.url));
  return { manifestPath: localManifest, pluginRoot: dirname(localManifest) };
}

function readPluginVersion() {
  try {
    const { manifestPath } = resolveManifestLocation();
    return JSON.parse(readFileSync(manifestPath, "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

async function importVersioned(relPath) {
  const target = new URL(relPath, import.meta.url);
  let mtime = "0";
  try { mtime = String(Math.round(statSync(target).mtimeMs)); } catch { /* ignore */ }
  const cacheKey = `${target.href}:${mtime}`;
  const cached = importedModuleCache.get(cacheKey);
  if (cached) return cached;
  const mod = await import(`${target.href}?v=${encodeURIComponent(`${readPluginVersion()}-${mtime}`)}`);
  importedModuleCache.set(cacheKey, mod);
  return mod;
}

function compareSemver(a, b) {
  const pa = String(a || "0").replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || "0").replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

function formatHostForUrl(host) {
  const h = String(host || "").replace(/^\[|\]$/g, "");
  return h.includes(":") ? `[${h}]` : h;
}

function parseLocalBridgeTarget(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:") return null;
    if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(u.hostname)) return null;
    return {
      host: u.hostname.replace(/^\[|\]$/g, ""),
      port: Number(u.port) || 3426,
    };
  } catch {
    return null;
  }
}

function formatVersionTag(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  return /^v/i.test(trimmed) ? trimmed : `v${trimmed}`;
}

export function formatStatusBarText(data, { compact = false } = {}) {
  const label = compact ? "M" : "Magpie";
  if (!data?.ok) return `○ ${label}`;
  const rs = data.shared?.["routing.status"];
  if (!rs || rs.offline) return `○ ${label}`;
  if (rs.active > 0) return compact ? `◉ M·${rs.active}` : `◉ Magpie (${rs.active})`;
  if (rs.recentErr || rs.lowQuota) return `⚠ ${label}`;
  return `● ${label}`;
}

export function readModVersion(preferredModDir = "") {
  const candidates = [];
  if (preferredModDir) candidates.push(resolve(preferredModDir));
  if (process.env.MAGPIE_MOD_DIR) candidates.push(resolve(process.env.MAGPIE_MOD_DIR));
  if (process.env.HERDR_APP_HOME) candidates.push(join(resolve(process.env.HERDR_APP_HOME), "mods", "routing"));
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && isAbsolute(xdg)) candidates.push(join(xdg, "herdr-app", "mods", "routing"));
  const home = homedir();
  candidates.push(join(home, ".config", "herdr-app", "mods", "routing"));
  candidates.push(join(home, ".config", "alma-magpie-bridge", "mods", "routing"));

  for (const dir of candidates) {
    try {
      const ver = readFileSync(join(dir, "VERSION"), "utf8").trim();
      if (ver) return ver;
    } catch {
      // try next candidate directory
    }
  }
  return "";
}

async function fetchRemoteManifest({ signal } = {}) {
  const makeSignal = (ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
  try {
    const apiRes = await fetch(DEFAULT_GITHUB_CONTENTS_MANIFEST_URL, {
      headers: { Accept: "application/vnd.github.raw+json" },
      signal: makeSignal(8000),
    });
    if (apiRes?.ok) {
      const parsed = await apiRes.json().catch(() => null);
      if (parsed && typeof parsed.version === "string") {
        return parsed;
      }
      if (parsed?.encoding === "base64" && typeof parsed.content === "string") {
        const decoded = JSON.parse(Buffer.from(parsed.content, "base64").toString("utf8"));
        if (decoded && typeof decoded.version === "string") {
          return decoded;
        }
      }
    }
  } catch {
    // Fall through to raw.githubusercontent.com fallback
  }

  try {
    const rawRes = await fetch(DEFAULT_GITHUB_MANIFEST_URL, {
      cache: "no-store",
      signal: makeSignal(8000),
    });
    if (rawRes?.ok) {
      const parsed = await rawRes.json().catch(() => null);
      if (parsed && typeof parsed.version === "string") {
        return parsed;
      }
    }
  } catch {
    // Ignore transient remote check failures
  }
  return null;
}

async function pickActionWithQuickPick(ui, {
  signal,
  sidebarOpen = false,
  floatingOpen = false,
  bridgeOffline = false,
  serviceEnabled = false,
  version = readPluginVersion(),
  latestVersion = "",
  modVersion = "",
} = {}) {
  const modTag = formatVersionTag(modVersion);
  const pluginTag = formatVersionTag(version);
  const hasUpdate = Boolean(latestVersion && compareSemver(version, latestVersion) < 0);
  const latestTag = hasUpdate ? formatVersionTag(latestVersion) : "";
  if (signal?.aborted) return null;
  if (typeof ui?.showQuickPick !== "function") {
    throw new Error("Alma QuickPick API is unavailable.");
  }
  const items = [
    {
      label: "Sidebar",
      description: sidebarOpen ? "✓ Active · Docked in Alma Browser" : "Docked in Alma Browser",
      detail: "Open or focus Magpie routing dashboard inside the workspace Browser panel",
      value: "sidebar",
    },
    {
      label: "Floating Window",
      description: floatingOpen ? "✓ Active · Always-on-top panel" : "Always-on-top panel",
      detail: "Open the independent non-activating macOS window above Alma",
      value: "floating",
    },
  ];
  if (floatingOpen) {
    items.push(
      {
        label: "Close Floating Window",
        description: "Dismiss active Magpie panel",
        detail: "Close the running independent floating window",
        value: "close-floating",
      },
      {
        label: "Reset Floating Window Position",
        description: "Restore default screen position",
        detail: "Reset the independent Magpie window back to the default right-edge frame",
        value: "reset-floating",
      }
    );
  }
  items.push({
    label: "Open Magpie",
    description: "Launch Magpie desktop panel",
    detail: "Open the native Magpie app window to manage models, providers, and quotas",
    value: "open-magpie",
  });
  if (process.platform === "darwin") {
    items.push({
      label: "Keep Running Without Alma",
      description: serviceEnabled ? "Enabled · Background LaunchAgent" : "Off · Embedded in Alma",
      detail: "Run a standalone LaunchAgent on system Node so 127.0.0.1:3426 stays live when Alma is closed",
      value: "toggle-service",
    });
  }
  if (bridgeOffline) {
    items.push({
      label: "Start Bridge Service",
      description: "Bridge currently offline",
      detail: "Start or restart the local bridge service on 127.0.0.1",
      value: "start-bridge",
    });
  }
  items.push(
    {
      label: "Check for Updates",
      description: hasUpdate ? `Update available: ${pluginTag} → ${latestTag}` : (pluginTag ? `Current ${pluginTag}` : ""),
      detail: "Check Alma’s plugin registry for newer Alma Magpie Bridge versions",
      value: "check-updates",
    },
    {
      label: "Sync herdr-magpie Mod",
      description: modTag ? `${modTag} · dorokuma/herdr-magpie` : "dorokuma/herdr-magpie",
      detail: "Download or update upstream mods/routing from GitHub (preserves config.json)",
      value: "sync-mod",
    },
    {
      label: "View Bridge Logs",
      description: "~/Library/Logs/alma-magpie-bridge.log",
      detail: "Open the standalone LaunchAgent log file",
      value: "open-logs",
    }
  );

  const picked = await ui.showQuickPick(items, {
    title: "Alma Magpie Bridge",
    placeholder: "Choose a Magpie view, background service mode, or maintenance action",
  });
  if (signal?.aborted || picked == null) return null;
  return typeof picked === "string" ? picked : (picked.value ?? null);
}

export function buildPopoverItems({
  sidebarOpen = false,
  floatingOpen = false,
  bridgeOffline = false,
  serviceEnabled = false,
  version = readPluginVersion(),
  latestVersion = "",
  modVersion = "",
} = {}) {
  const pluginTag = formatVersionTag(version);
  const hasUpdate = Boolean(latestVersion && compareSemver(version, latestVersion) < 0);
  const latestTag = hasUpdate ? formatVersionTag(latestVersion) : "";
  const updateSubtitle = hasUpdate && pluginTag && latestTag ? `${pluginTag} → ${latestTag}` : pluginTag;
  const modTag = formatVersionTag(modVersion);
  const items = [
    {
      title: "Sidebar",
      value: "sidebar",
      symbol: "sidebar.right",
      checked: Boolean(sidebarOpen),
    },
    ...(floatingOpen
      ? [
          {
            title: "Floating Window",
            value: "floating",
            symbol: "macwindow.on.rectangle",
            checked: true,
          },
          {
            title: "Close Floating Window",
            value: "close-floating",
            symbol: "xmark.circle",
          },
          {
            title: "Reset Floating Position",
            value: "reset-floating",
            symbol: "arrow.counterclockwise",
          },
        ]
      : [
          {
            title: "Floating Window",
            value: "floating",
            symbol: "macwindow.on.rectangle",
            checked: false,
          },
        ]),
    {
      title: "Open Magpie",
      value: "open-magpie",
      symbol: "arrow.up.forward.app",
    },
    { kind: "separator" },
    {
      title: "Keep Running Without Alma",
      value: "toggle-service",
      symbol: "bolt.shield",
      checked: Boolean(serviceEnabled),
    },
  ];
  if (bridgeOffline) {
    items.push({
      title: "Start Bridge Service",
      value: "start-bridge",
      symbol: "play.circle",
    });
  }
  items.push(
    {
      title: "Check for Updates",
      value: "check-updates",
      symbol: "arrow.triangle.2.circlepath",
      ...(updateSubtitle ? { subtitle: updateSubtitle } : {}),
    },
    {
      title: "Sync herdr-magpie Mod",
      value: "sync-mod",
      symbol: "puzzlepiece.extension",
      ...(modTag ? { subtitle: modTag } : {}),
    },
    {
      title: "View Bridge Logs",
      value: "open-logs",
      symbol: "doc.text",
    },
  );
  return items;
}

async function defaultPickPopover(options) {
  const { pickActionWithPopover } = await importVersioned("./action-popover.mjs");
  return pickActionWithPopover(options);
}

async function defaultOpenPreview(url, options) {
  const { openPreview } = await importVersioned("./open-preview.mjs");
  return openPreview(url, options);
}

async function defaultFloatingRunning() {
  const { isFloatingPanelRunning } = await importVersioned("./floating-panel.mjs");
  return isFloatingPanelRunning();
}

async function defaultSidebarOpen(url) {
  const { isSidebarOpen } = await importVersioned("./open-preview.mjs");
  return isSidebarOpen(url);
}

async function defaultFillBlankBrowserDock(url, options) {
  const { fillBlankBrowserDock } = await importVersioned("./open-preview.mjs");
  return fillBlankBrowserDock(url, options);
}

async function defaultOpenMagpiePanel() {
  const hostGuard = await importVersioned("../src/host-guard.mjs");
  const bin = hostGuard?.resolveMagpieBinary?.() || "magpie";
  const envPath = [
    join(homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    process.env.PATH || "/usr/bin:/bin",
  ].join(":");
  await new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const child = spawn(bin, [], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, PATH: envPath },
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.unref(); } catch { /* ignore */ }
      resolvePromise();
    }, 2000);
    timer.unref?.();
    child.once("spawn", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.unref(); } catch { /* ignore */ }
      resolvePromise();
    });
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    });
  });
}

export async function activate(context, chooseWindow, services = {}) {
  const { ui, commands, settings, logger, events } = context;
  const pickPopover = services.pickActionWithPopover ?? defaultPickPopover;
  const pickAction = chooseWindow ?? (async (opts) => {
    const canTryPopover = process.platform === "darwin" || typeof services.pickActionWithPopover === "function";
    if (canTryPopover) {
      try {
        return await pickPopover({
          signal: opts?.signal,
          items: buildPopoverItems(opts),
          almaApiUrl: getAlmaApiBase(),
        });
      } catch (err) {
        if (opts?.signal?.aborted) return null;
        logger?.warn?.(`Native popover unavailable; falling back to QuickPick: ${err?.message || err}`);
      }
    }
    return pickActionWithQuickPick(ui, opts);
  });
  const pluginVersion = readPluginVersion();
  const { pluginRoot } = resolveManifestLocation();
  const openImpl = services.openPreview ?? defaultOpenPreview;
  const checkFloatingRunning = services.isFloatingPanelRunning ?? defaultFloatingRunning;
  const checkSidebarOpen = services.isSidebarOpen ?? (services.manageBridge === false ? (async () => false) : defaultSidebarOpen);
  const fillBlankImpl = services.fillBlankBrowserDock ?? defaultFillBlankBrowserDock;
  const openMagpieImpl = services.openMagpiePanel ?? defaultOpenMagpiePanel;
  const resolveModVersion = services.readModVersion ?? readModVersion;
  const runCmd = services.exec ?? ((bin, args, opts) => exec(bin, args, opts));

  const isCompactStatusBar = () => Boolean(settings.get("almaMagpie.compactStatusBar", false));
  const isAutoOpenBlankBrowserEnabled = () => Boolean(settings.get("almaMagpie.autoOpenBlankBrowser", true));
  const autoFillEnabledForEnv = services.autoFillBlankBrowser !== false && (
    (process.platform === "darwin" && services.manageBridge !== false) ||
    typeof services.fillBlankBrowserDock === "function"
  );
  const statusItem = ui.createStatusBarItem({
    id: "alma-magpie-status",
    alignment: "left",
    priority: 1000,
  });
  statusItem.command = `${context.id}.almaMagpie.menu`;
  statusItem.text = isCompactStatusBar() ? "● M" : "● Magpie";
  statusItem.tooltip = "Connecting to Alma Magpie Bridge…";
  statusItem.show();

  let disposed = false;
  let pendingPoll;
  let runtimeTask = null;
  let embeddedBridge = null;
  let embeddedBridgeTarget = "";
  let suppressSettingSync = false;
  const lifetime = new AbortController();
  let sampledUrl;
  let lastNotifySeq = -Infinity;
  let lastNotifyTs = -Infinity;
  let lastNotifyKey;
  let latestData = null;
  let lastSidebarOpen = false;
  let lastFloatingOpen = false;
  let availableUpdate = null;

  let sseController = null;
  let sseUrl = "";
  let sseBootId = "";
  let sseConnected = false;
  let sseRetryMs = 1000;
  let sseRetryTimer = null;
  let updateBootTimer = null;
  let updateIntervalTimer = null;
  const autoFilledWorkspaces = new Set();
  const autoFillFailCounts = new Map();
  let autoFillInFlight = false;
  let autoFillIdleMisses = 0;
  let autoFillBackoffUntil = 0;
  let autoFillDebounceTimer = null;
  let autoFillTimer = null;
  let manualOpening = false;

  const getBridgeUrl = () => {
    const raw = settings.get("almaMagpie.bridgeUrl", DEFAULT_BRIDGE_URL);
    return String(raw || DEFAULT_BRIDGE_URL).replace(/\/$/, "");
  };

  const getAlmaApiBase = () => (
    services.almaApiUrl || process.env.ALMA_API_URL || "http://localhost:23001"
  ).replace(/\/$/, "");

  const loadServiceManager = async () => {
    if (services.serviceManager) return services.serviceManager;
    return importVersioned("../src/service-manager.mjs");
  };

  const loadBridgeFactory = async () => {
    if (services.createBridgeServer) return { createBridgeServer: services.createBridgeServer };
    return importVersioned("../src/server.mjs");
  };

  const loadHostGuard = async () => {
    if (services.resolveModLocation) return { resolveModLocation: services.resolveModLocation };
    return importVersioned("../src/host-guard.mjs");
  };

  const loadModSync = async () => {
    if (services.syncRoutingMod) return { syncRoutingMod: services.syncRoutingMod };
    return importVersioned("../src/mod-sync.mjs");
  };

  const stopEmbeddedBridge = async () => {
    const bridge = embeddedBridge;
    embeddedBridge = null;
    embeddedBridgeTarget = "";
    if (!bridge) return;
    try { await bridge.close(); } catch (err) {
      logger.warn(`Failed to close embedded Magpie bridge: ${err?.message || err}`);
    }
  };

  const stopSse = () => {
    if (sseRetryTimer) {
      clearTimeout(sseRetryTimer);
      sseRetryTimer = null;
    }
    sseConnected = false;
    sseUrl = "";
    if (sseController) {
      sseController.abort();
      sseController = null;
    }
  };

  const probeBridgeStatus = async (url) => {
    try {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(1200)]);
      const res = await fetch(`${url}/api/status`, { signal });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  };

  const resolvedPluginCli = () => {
    const raw = join(pluginRoot, "bin", "alma-magpie.mjs");
    try { return realpathSync(raw); } catch { return raw; }
  };

  const ensureExecutableCli = () => {
    try {
      const cli = join(pluginRoot, "bin", "alma-magpie.mjs");
      if (!existsSync(cli)) return;
      const mode = statSync(cli).mode;
      if ((mode & 0o111) !== 0o111) chmodSync(cli, 0o755);
    } catch { /* ignore read-only directories or non-POSIX fs */ }
  };

  const ensureBridgeRuntimeOnce = async () => {
    if (disposed || services.manageBridge === false) return;
    ensureExecutableCli();
    const url = getBridgeUrl();
    const target = parseLocalBridgeTarget(url);
    if (!target) return;

    const currentVersion = readPluginVersion();
    const keepStandalone = Boolean(settings.get("almaMagpie.keepBridgeRunning", false)) && process.platform === "darwin";
    const targetKey = `${target.host}:${target.port}`;
    if (embeddedBridge && embeddedBridgeTarget && embeddedBridgeTarget !== targetKey) {
      await stopEmbeddedBridge();
    }
    const live = await probeBridgeStatus(url);
    if (disposed) return;

    if (keepStandalone) {
      await stopEmbeddedBridge();
      const mgr = await loadServiceManager();
      const info = typeof mgr.getLaunchAgentInfoAsync === "function"
        ? await mgr.getLaunchAgentInfoAsync()
        : mgr.getLaunchAgentInfo();
      const expectedCli = resolvedPluginCli();
      let actualCli = info.scriptPath;
      try { if (actualCli) actualCli = realpathSync(actualCli); } catch { /* keep raw */ }
      const pointsHere = info.installed && actualCli === expectedCli;

      if (!info.installed || !pointsHere || !live?.ok) {
        const { resolveModLocation } = await loadHostGuard();
        const { modDir } = resolveModLocation();
        if (!existsSync(join(modDir, "main.js"))) {
          logger.warn(`Cannot start standalone Magpie bridge: missing routing mod in ${modDir}`);
          return;
        }
        try {
          await mgr.installLaunchAgent({
            rootDir: pluginRoot,
            host: target.host,
            port: target.port,
            modDir,
            linkCli: true,
          });
          sseBootId = "";
          stopSse();
        } catch (err) {
          logger.warn(`Standalone LaunchAgent setup failed (${err?.message || err}); falling back to embedded bridge.`);
          await startEmbeddedBridge(target);
        }
        return;
      }

      if (live?.version && live.version !== currentVersion) {
        try {
          await mgr.restartLaunchAgent();
          sseBootId = "";
          stopSse();
        } catch (err) {
          logger.warn(`Failed to restart updated LaunchAgent: ${err?.message || err}`);
        }
      }
      return;
    }

    if (live?.ok) {
      if (process.platform === "darwin" && !embeddedBridge) {
        try {
          const mgr = await loadServiceManager();
          const info = typeof mgr.getLaunchAgentInfoAsync === "function"
            ? await mgr.getLaunchAgentInfoAsync()
            : mgr.getLaunchAgentInfo();
          const expectedCli = resolvedPluginCli();
          let actualCli = info.scriptPath;
          try { if (actualCli) actualCli = realpathSync(actualCli); } catch { /* keep raw */ }
          if (info.installed && actualCli === expectedCli && live.version && live.version !== currentVersion) {
            await mgr.restartLaunchAgent();
            sseBootId = "";
            stopSse();
          }
        } catch { /* ignore external bridge inspection failure */ }
      }
      return;
    }

    await startEmbeddedBridge(target);
  };

  const startEmbeddedBridge = async (target) => {
    if (disposed || embeddedBridge) return;
    try {
      const { resolveModLocation } = await loadHostGuard();
      const { modDir } = resolveModLocation();
      if (!existsSync(join(modDir, "main.js"))) {
        logger.warn(`Embedded Magpie bridge waiting for routing mod in: ${modDir}`);
        return;
      }
      const { createBridgeServer } = await loadBridgeFactory();
      const bridge = createBridgeServer({ host: target.host, port: target.port, modDir });
      await bridge.listen();
      if (disposed) {
        await bridge.close();
        return;
      }
      embeddedBridge = bridge;
      embeddedBridgeTarget = `${target.host}:${target.port}`;
      logger.info?.(`Embedded Alma Magpie Bridge v${readPluginVersion()} listening at http://${formatHostForUrl(target.host)}:${target.port}`);
    } catch (err) {
      logger.warn(`Embedded Magpie bridge failed to start: ${err?.message || err}`);
    }
  };

  const ensureBridgeRuntime = () => {
    if (disposed || services.manageBridge === false) return Promise.resolve();
    if (!runtimeTask) {
      runtimeTask = ensureBridgeRuntimeOnce().finally(() => { runtimeTask = null; });
    }
    return runtimeTask;
  };

  const observeNotification = (payload, url, { baseline: forceBaseline = false } = {}) => {
    const baseline = forceBaseline || sampledUrl !== url;
    if (baseline) {
      sampledUrl = url;
      lastNotifySeq = -Infinity;
      lastNotifyTs = -Infinity;
      lastNotifyKey = undefined;
    }
    const n = payload && Object.prototype.hasOwnProperty.call(payload, "lastNotify")
      ? payload.lastNotify
      : payload;
    if (!n) return;

    if (typeof n.seq === "number" && Number.isFinite(n.seq)) {
      if (n.seq <= lastNotifySeq) return;
      lastNotifySeq = n.seq;
      if (typeof n.ts === "number" && Number.isFinite(n.ts)) lastNotifyTs = n.ts;
      lastNotifyKey = JSON.stringify([n.level, n.title, n.body]);
      if (baseline || !settings.get("almaMagpie.notifications", true)) return;
      const type = n.level === "error" ? "error" : n.level === "warning" ? "warning" : "info";
      return ui.showNotification(`${n.title || "Magpie"}: ${n.body || ""}`, { type });
    }

    if (typeof n.ts !== "number" && !(typeof n.ts === "string" && n.ts.trim())) return;
    const ts = Number(n.ts);
    if (!Number.isFinite(ts) || ts < 0 || ts < lastNotifyTs) return;
    const key = JSON.stringify([n.level, n.title, n.body]);
    if (ts === lastNotifyTs && key === lastNotifyKey) return;
    lastNotifyTs = ts;
    lastNotifyKey = key;
    if (baseline || !settings.get("almaMagpie.notifications", true)) return;
    const type = n.level === "error" ? "error" : n.level === "warning" ? "warning" : "info";
    return ui.showNotification(`${n.title || "Magpie"}: ${n.body || ""}`, { type });
  };

  const renderStatus = (data) => {
    const updateSuffix = availableUpdate?.latestVersion
      ? ` · update ${formatVersionTag(availableUpdate.latestVersion)} available`
      : "";
    statusItem.text = formatStatusBarText(data, { compact: isCompactStatusBar() });
    if (!data?.ok) {
      statusItem.tooltip = `Bridge offline (${getBridgeUrl()}) — click to choose a window${updateSuffix}`;
      return;
    }
    const rs = data.shared?.["routing.status"];
    if (!rs || rs.offline) {
      statusItem.tooltip = `Magpie gateway offline — click to choose a window${updateSuffix}`;
      return;
    }
    const badges = [];
    if (rs.active > 0) badges.push(`${rs.active} active`);
    if (rs.lowQuota) badges.push("low quota");
    if (rs.recentErr) badges.push("recent err");

    const modeSuffix = embeddedBridge ? "embedded" : "background";
    statusItem.tooltip = badges.length
      ? `Alma Magpie Bridge (${modeSuffix}): ${badges.join(" · ")} — click for menu${updateSuffix}`
      : `Alma Magpie Bridge (${modeSuffix}) healthy — click for menu${updateSuffix}`;
  };

  const handleSseEvent = async (eventName, rawData, url) => {
    if (disposed || url !== getBridgeUrl()) return;
    let payload = {};
    if (rawData) {
      try { payload = JSON.parse(rawData); } catch { return; }
    }
    if (eventName === "init") {
      const prevSidebarActive = latestData?.sidebarActive;
      const nextBoot = String(payload.bootId || "");
      const isInitialOrRestart = !sseBootId || (nextBoot && nextBoot !== sseBootId);
      if (nextBoot) sseBootId = nextBoot;
      sseConnected = true;
      sseRetryMs = 1000;
      latestData = {
        ok: Boolean(payload.ok),
        bootId: payload.bootId,
        modDir: payload.modDir,
        modVersion: payload.modVersion,
        ...(typeof payload.sidebarActive === "boolean" ? { sidebarActive: payload.sidebarActive } : {}),
        shared: payload.shared || {},
        lastNotify: payload.lastNotify ?? null,
      };
      if (typeof payload.sidebarActive === "boolean") {
        lastSidebarOpen = payload.sidebarActive;
      }
      renderStatus(latestData);
      if (prevSidebarActive === true && payload.sidebarActive === false) {
        scheduleAutoFillBlankBrowser(300);
      }
      try { await observeNotification(latestData, url, { baseline: isInitialOrRestart }); }
      catch (err) { logger.warn(`Failed to initialize Magpie notifications: ${err.message}`); }
    } else if (eventName === "shared" && payload?.key) {
      latestData = {
        ...(latestData || {}),
        ok: true,
        shared: { ...(latestData?.shared || {}), [payload.key]: payload.value ?? null },
      };
      renderStatus(latestData);
    } else if (eventName === "sidebar" && typeof payload?.active === "boolean") {
      const prevSidebarActive = latestData?.sidebarActive;
      latestData = {
        ...(latestData || {}),
        ok: true,
        sidebarActive: payload.active,
      };
      lastSidebarOpen = payload.active;
      if (prevSidebarActive === true && payload.active === false) {
        scheduleAutoFillBlankBrowser(300);
      }
    } else if (eventName === "notify") {
      try { await observeNotification(payload, url); }
      catch (err) { logger.warn(`Failed to show Magpie notification: ${err.message}`); }
    }
  };

  const scheduleSseReconnect = (url) => {
    if (disposed || url !== getBridgeUrl() || sseRetryTimer) return;
    const waitMs = sseRetryMs;
    sseRetryMs = Math.min(sseRetryMs * 2, 10000);
    sseRetryTimer = setTimeout(() => {
      sseRetryTimer = null;
      if (!disposed && url === getBridgeUrl()) {
        ensureSse(url);
      }
    }, waitMs);
  };

  const ensureSse = (url) => {
    if (disposed || services.sse === false) return;
    if (sseController && sseUrl === url) return;
    stopSse();
    const controller = new AbortController();
    sseController = controller;
    sseUrl = url;
    const signal = AbortSignal.any([lifetime.signal, controller.signal]);

    (async () => {
      try {
        const res = await fetch(`${url}/api/events`, {
          signal,
          headers: { Accept: "text/event-stream" },
        });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const reader = res.body.getReader();
        const cancelReader = () => { reader.cancel().catch(() => {}); };
        signal.addEventListener("abort", cancelReader, { once: true });
        const decoder = new TextDecoder();
        let buf = "";
        try {
          while (!disposed && !signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const frames = buf.split(/\r?\n\r?\n/);
            buf = frames.pop() ?? "";
            for (const frame of frames) {
              if (!frame.trim()) continue;
              let eventName = "message";
              const dataLines = [];
              for (const line of frame.split(/\r?\n/)) {
                if (!line || line.startsWith(":")) continue;
                if (line.startsWith("event:")) eventName = line.slice(6).trim();
                else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
              }
              if (dataLines.length) {
                await handleSseEvent(eventName, dataLines.join("\n"), url);
              }
            }
          }
        } finally {
          signal.removeEventListener("abort", cancelReader);
          try { reader.releaseLock(); } catch { /* ignore */ }
        }
      } catch { /* fallback 3s poll stays active while SSE reconnects */ }
      if (sseController === controller) {
        sseController = null;
        sseConnected = false;
        scheduleSseReconnect(url);
      }
    })();
  };

  const pollOnce = () => {
    if (disposed || pendingPoll) return pendingPoll;
    const url = getBridgeUrl();
    if (sseUrl && sseUrl !== url) {
      sseBootId = "";
      stopSse();
    }
    if (sseConnected && sseUrl === url) return Promise.resolve();
    pendingPoll = (async () => {
      let data;
      try {
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]);
        const response = await fetch(`${url}/api/status`, { signal });
        if (response.ok) data = await response.json();
      } catch { /* A failed poll leaves the notification cursor intact. */ }
      if (disposed || url !== getBridgeUrl()) return;
      const prevSidebarActive = latestData?.sidebarActive;
      latestData = data || null;
      if (typeof data?.sidebarActive === "boolean") {
        lastSidebarOpen = data.sidebarActive;
      } else if (!data?.ok) {
        lastSidebarOpen = false;
      }
      renderStatus(data);
      if (prevSidebarActive === true && data?.sidebarActive === false) {
        scheduleAutoFillBlankBrowser(300);
      }
      if (data?.ok) {
        try { await observeNotification(data, url); }
        catch (err) { logger.warn(`Failed to show Magpie notification: ${err.message}`); }
        if (data.bootId) ensureSse(url);
      }
    })().finally(() => { pendingPoll = undefined; });
    return pendingPoll;
  };

  const runAutoFillBlankBrowser = async () => {
    if (
      !autoFillEnabledForEnv ||
      disposed ||
      autoFillInFlight ||
      choosingWindow ||
      manualOpening ||
      !isAutoOpenBlankBrowserEnabled() ||
      !latestData?.ok ||
      latestData?.sidebarActive === true ||
      Date.now() < autoFillBackoffUntil
    ) {
      return;
    }
    autoFillInFlight = true;
    try {
      const blockedKeys = new Set(autoFilledWorkspaces);
      for (const [key, count] of autoFillFailCounts.entries()) {
        if (count >= 2) blockedKeys.add(key);
      }
      const res = await fillBlankImpl(getBridgeUrl(), {
        almaApiUrl: getAlmaApiBase(),
        attemptedKeys: blockedKeys,
      });
      if (res?.reason === "app_missing") {
        autoFillIdleMisses = 0;
        autoFillBackoffUntil = Date.now() + 10_000;
      } else if (res?.reason === "inactive" || res?.reason === "not_blank" || res?.reason === "already_attempted") {
        autoFillIdleMisses += 1;
        if (autoFillIdleMisses >= 2) {
          autoFillBackoffUntil = Date.now() + 10_000;
        }
      } else if (res?.navigated && res.workspaceKey) {
        autoFillIdleMisses = 0;
        autoFilledWorkspaces.add(res.workspaceKey);
        autoFillFailCounts.delete(res.workspaceKey);
      }
    } catch (err) {
      const wsKey = String(err?.workspaceKey || "__last__");
      autoFillFailCounts.set(wsKey, (autoFillFailCounts.get(wsKey) || 0) + 1);
      if ((autoFillFailCounts.get(wsKey) || 0) >= 2) {
        autoFillBackoffUntil = Date.now() + 10_000;
      }
      logger?.warn?.(`Auto-open blank Browser check failed: ${err?.message || err}`);
    } finally {
      autoFillInFlight = false;
    }
  };

  function scheduleAutoFillBlankBrowser(delayMs = 300) {
    if (!autoFillEnabledForEnv || disposed || !isAutoOpenBlankBrowserEnabled()) return;
    autoFillIdleMisses = 0;
    autoFillBackoffUntil = 0;
    if (autoFillDebounceTimer) clearTimeout(autoFillDebounceTimer);
    autoFillDebounceTimer = setTimeout(() => {
      autoFillDebounceTimer = null;
      runAutoFillBlankBrowser().catch(() => {});
    }, Math.max(0, Number(delayMs) || 0));
    autoFillDebounceTimer.unref?.();
  }

  const open = async (options = {}) => {
    manualOpening = true;
    try {
      await ensureBridgeRuntime();
      if (disposed) return;
      const hint = await openImpl(getBridgeUrl(), options);
      if (options.pip) {
        lastFloatingOpen = options.action !== "close";
      } else if (!hint) {
        lastSidebarOpen = true;
      }
      if (hint && !disposed) ui.showNotification(hint, { type: "info" });
    } catch (err) {
      if (disposed) return;
      logger.warn(`Failed to open Alma Magpie Bridge: ${err.message}`);
      ui.showWarning(`Could not open Magpie in Alma: ${err.message}`);
    } finally {
      manualOpening = false;
    }
  };

  const persistKeepBridgeSetting = async (value) => {
    suppressSettingSync = true;
    try {
      if (typeof settings.update === "function") {
        await settings.update("almaMagpie.keepBridgeRunning", Boolean(value));
        return;
      }
      const api = getAlmaApiBase();
      await fetch(`${api}/api/plugins/${encodeURIComponent(context.id)}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ "almaMagpie.keepBridgeRunning": Boolean(value) }),
      });
    } catch (err) {
      logger.warn(`Could not persist keepBridgeRunning setting: ${err?.message || err}`);
    } finally {
      suppressSettingSync = false;
    }
  };

  const toggleBackgroundService = async () => {
    if (process.platform !== "darwin") {
      ui.showWarning("Standalone LaunchAgent mode is only supported on macOS.");
      return;
    }
    const url = getBridgeUrl();
    const target = parseLocalBridgeTarget(url) || { host: "127.0.0.1", port: 3426 };
    try {
      const mgr = await loadServiceManager();
      const info = typeof mgr.getLaunchAgentInfoAsync === "function"
        ? await mgr.getLaunchAgentInfoAsync()
        : mgr.getLaunchAgentInfo();
      if (info.installed) {
        await mgr.uninstallLaunchAgent();
        await persistKeepBridgeSetting(false);
        sseBootId = "";
        stopSse();
        await ensureBridgeRuntime();
        await pollOnce();
        if (!disposed) {
          ui.showNotification("Disabled standalone background service; using embedded bridge while Alma is open.", { type: "info" });
        }
      } else {
        await stopEmbeddedBridge();
        await mgr.installLaunchAgent({
          rootDir: pluginRoot,
          host: target.host,
          port: target.port,
          linkCli: true,
        });
        await persistKeepBridgeSetting(true);
        sseBootId = "";
        stopSse();
        await pollOnce();
        if (!disposed) {
          ui.showNotification("Enabled standalone background service; Magpie Bridge now stays reachable when Alma is closed.", { type: "info" });
        }
      }
    } catch (err) {
      if (!disposed) ui.showWarning(`Could not toggle standalone background service: ${err?.message || err}`);
    }
  };

  const startBridgeService = async () => {
    const plistPath = join(homedir(), "Library", "LaunchAgents", `${LAUNCH_LABEL}.plist`);
    if (existsSync(plistPath)) {
      try {
        const uid = typeof process.getuid === "function" ? process.getuid() : null;
        if (uid != null) {
          try {
            await runCmd("launchctl", ["kickstart", "-k", `gui/${uid}/${LAUNCH_LABEL}`], { timeout: 5000 });
          } catch {
            await runCmd("launchctl", ["bootstrap", `gui/${uid}`, plistPath], { timeout: 5000 });
          }
        } else {
          await runCmd("launchctl", ["load", "-w", plistPath], { timeout: 5000 });
        }
        sseBootId = "";
        stopSse();
        await pollOnce();
        if (!disposed) ui.showNotification("Restarted Alma Magpie Bridge background service.", { type: "info" });
        return;
      } catch (err) {
        if (!disposed) ui.showWarning(`Failed to start Magpie background service: ${err.message}`);
        return;
      }
    }
    await ensureBridgeRuntime();
    await pollOnce();
    if (!disposed && latestData?.ok) {
      ui.showNotification("Started embedded Alma Magpie Bridge.", { type: "info" });
    } else if (!disposed) {
      ui.showWarning("Bridge could not start. Run `alma-magpie doctor` or sync herdr-magpie first.");
    }
  };

  const installFromGitHubWithRetry = async (api) => {
    const attempt = async () => {
      const installRes = await fetch(`${api}/api/plugins`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourcePath: REPO_URL }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!installRes.ok) {
        throw new Error(`Reinstall from GitHub failed (${installRes.status})`);
      }
    };
    try {
      await attempt();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await attempt();
    }
  };

  const checkForUpdates = async () => {
    const api = getAlmaApiBase();
    const current = pluginVersion;
    try {
      const checkRes = await fetch(`${api}/api/plugins/updates`, {
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]),
      });
      if (!checkRes.ok) throw new Error(`Alma plugin update check returned HTTP ${checkRes.status}`);
      const { updates = [] } = await checkRes.json();
      const pending = updates.find((u) => u.pluginId === context.id);
      if (pending) {
        if (!disposed) {
          ui.showNotification(`Updating Alma Magpie Bridge (${pending.currentVersion} → ${pending.latestVersion})…`, { type: "info" });
        }
        const updateRes = await fetch(`${api}/api/plugins/${encodeURIComponent(context.id)}/update`, {
          method: "POST",
          signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(60000)]),
        });
        if (!updateRes.ok) {
          const body = await updateRes.json().catch(() => ({}));
          throw new Error(body.error || `HTTP ${updateRes.status}`);
        }
        availableUpdate = null;
        renderStatus(latestData);
        if (!disposed) {
          ui.showNotification(`Updated Alma Magpie Bridge to v${pending.latestVersion}.`, { type: "info" });
        }
        return;
      }

      const metaRes = await fetch(`${api}/api/plugins/${encodeURIComponent(context.id)}`, {
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]),
      }).catch(() => null);
      const pluginMeta = metaRes?.ok ? await metaRes.json().catch(() => null) : null;
      const remote = await fetchRemoteManifest({ signal: lifetime.signal });
      if (remote?.version && compareSemver(current, remote.version) < 0) {
        if (pluginMeta?.installUrl) {
          if (!disposed) {
            ui.showNotification(`Updating Alma Magpie Bridge (${current} → ${remote.version})…`, { type: "info" });
          }
          const updateRes = await fetch(`${api}/api/plugins/${encodeURIComponent(context.id)}/update`, {
            method: "POST",
            signal: AbortSignal.timeout(60000),
          });
          if (!updateRes.ok) {
            const body = await updateRes.json().catch(() => ({}));
            throw new Error(body.error || `HTTP ${updateRes.status}`);
          }
          availableUpdate = null;
          renderStatus(latestData);
          if (!disposed) {
            ui.showNotification(`Updated Alma Magpie Bridge to v${remote.version}.`, { type: "info" });
          }
          return;
        }
        if (pluginMeta) {
          const savedSettings =
            pluginMeta.settings && typeof pluginMeta.settings === "object"
              ? { ...pluginMeta.settings }
              : {};
          try {
            const reachRes = await fetch(REPO_URL, {
              method: "HEAD",
              signal: AbortSignal.timeout(8_000),
            });
            if (!reachRes || (!reachRes.ok && reachRes.status >= 400)) {
              throw new Error(`GitHub repository check failed (${reachRes?.status ?? "unreachable"})`);
            }
            if (!disposed) {
              ui.showNotification(`Updating Alma Magpie Bridge to v${remote.version} (linking GitHub source)…`, { type: "info" });
            }
            // DELETE triggers deactivatePlugin() -> lifetime.abort(), so migration must use independent timeouts.
            const delRes = await fetch(`${api}/api/plugins/${encodeURIComponent(context.id)}`, {
              method: "DELETE",
              signal: AbortSignal.timeout(60_000),
            });
            if (!delRes.ok) {
              throw new Error(`DELETE failed (${delRes.status})`);
            }
            await installFromGitHubWithRetry(api);
            if (Object.keys(savedSettings).length > 0) {
              await fetch(`${api}/api/plugins/${encodeURIComponent(context.id)}/settings`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(savedSettings),
                signal: AbortSignal.timeout(10_000),
              }).catch((restoreErr) => {
                logger?.warn?.(`Settings restore after GitHub migration failed: ${restoreErr?.message || restoreErr}`);
              });
            }
            availableUpdate = null;
            try {
              ui.showNotification(`Updated Alma Magpie Bridge to v${remote.version} (linked to GitHub for future one-click updates).`, { type: "info" });
            } catch {
              // Ignore if UI RPC was torn down during plugin replacement
            }
            return;
          } catch (migrateErr) {
            logger?.warn?.(`Self-healing GitHub migration failed: ${migrateErr?.message || migrateErr}`);
          }
        }
        if (!disposed) {
          ui.showWarning(`Alma Magpie Bridge v${remote.version} is available (currently v${current}). Reinstall from ${REPO_URL} in Settings → Plugins for in-app one-click updates.`);
        }
        return;
      }
      availableUpdate = null;
      renderStatus(latestData);
      if (!disposed) {
        ui.showNotification(`Alma Magpie Bridge v${current} is up to date.`, { type: "info" });
      }
    } catch (err) {
      if (!disposed) ui.showWarning(`Update check failed: ${err?.message || err}`);
    }
  };

  const checkAvailableUpdateSilently = async () => {
    if (disposed) return;
    try {
      const remote = await fetchRemoteManifest({ signal: lifetime.signal });
      if (disposed) return;
      if (remote?.version && compareSemver(pluginVersion, remote.version) < 0) {
        availableUpdate = {
          currentVersion: pluginVersion,
          latestVersion: String(remote.version).trim(),
        };
      } else {
        availableUpdate = null;
      }
      renderStatus(latestData);
    } catch {
      // Ignore silent update check errors
    }
  };

  const syncMod = async () => {
    try {
      if (!disposed) ui.showNotification("Syncing herdr-magpie routing mod…", { type: "info" });
      const { syncRoutingMod } = await loadModSync();
      const result = await syncRoutingMod();
      await ensureBridgeRuntime();
      await pollOnce();
      if (!disposed) {
        ui.showNotification(`Synced herdr-magpie${result.version ? ` (${result.version})` : ""} to ${result.destDir}.`, { type: "info" });
      }
    } catch (err) {
      if (!disposed) ui.showWarning(`Failed to sync herdr-magpie mod: ${err?.message || err}`);
    }
  };

  const openBridgeLogs = async () => {
    const logPath = join(homedir(), "Library", "Logs", "alma-magpie-bridge.log");
    if (!existsSync(logPath)) {
      ui.showWarning(`Standalone service log not found at ${logPath}. (Embedded bridge logs appear in Alma’s native.log.)`);
      return;
    }
    try {
      await runCmd("/usr/bin/open", [logPath], { timeout: 5000 });
    } catch (err) {
      if (!disposed) ui.showWarning(`Could not open bridge logs: ${err.message}`);
    }
  };

  const openMagpiePanel = async () => {
    try {
      await openMagpieImpl();
    } catch (err) {
      if (!disposed) {
        logger.warn(`Failed to open Magpie panel: ${err?.message || err}`);
        ui.showWarning(`Could not open Magpie: ${err?.message || err}`);
      }
    }
  };

  const openDisp = commands.register("almaMagpie.open", {
    title: "Alma Magpie Bridge: Open Sidebar", handler: () => open(),
  });
  const pipDisp = commands.register("almaMagpie.pip", {
    title: "Alma Magpie Bridge: Open Floating Window", handler: () => open({ pip: true }),
  });
  const resetFrameDisp = commands.register("almaMagpie.resetFloatingFrame", {
    title: "Alma Magpie Bridge: Reset Floating Window Position", handler: () => open({ pip: true, resetFrame: true }),
  });
  const openMagpieDisp = commands.register("almaMagpie.openMagpie", {
    title: "Alma Magpie Bridge: Open Magpie", handler: () => openMagpiePanel(),
  });
  const updateDisp = commands.register("almaMagpie.checkUpdates", {
    title: "Alma Magpie Bridge: Check for Updates", handler: () => checkForUpdates(),
  });
  const syncDisp = commands.register("almaMagpie.syncMod", {
    title: "Alma Magpie Bridge: Sync herdr-magpie Mod", handler: () => syncMod(),
  });
  const toggleBgDisp = commands.register("almaMagpie.toggleBackgroundService", {
    title: "Alma Magpie Bridge: Toggle Standalone Background Service", handler: () => toggleBackgroundService(),
  });

  const probeWithTimeout = async (probeFn, getCached, setCached, timeoutMs) => {
    let probeTimer;
    try {
      const probe = Promise.resolve()
        .then(() => probeFn())
        .then((val) => setCached(Boolean(val)))
        .catch(() => getCached());
      const fallback = new Promise((resolveFallback) => {
        probeTimer = setTimeout(() => resolveFallback(getCached()), timeoutMs);
        probeTimer.unref?.();
      });
      return await Promise.race([probe, fallback]);
    } finally {
      clearTimeout(probeTimer);
    }
  };

  let choosingWindow = false;
  const showActions = async () => {
    if (disposed || choosingWindow) return;
    choosingWindow = true;
    try {
      const hasBridgeSidebarState = typeof latestData?.sidebarActive === "boolean";
      const [floatingOpen, sidebarOpen] = await Promise.all([
        probeWithTimeout(
          () => checkFloatingRunning(),
          () => lastFloatingOpen,
          (v) => { lastFloatingOpen = v; return lastFloatingOpen; },
          120
        ),
        hasBridgeSidebarState
          ? Promise.resolve((lastSidebarOpen = latestData.sidebarActive))
          : probeWithTimeout(
              () => checkSidebarOpen(getBridgeUrl()),
              () => lastSidebarOpen,
              (v) => { lastSidebarOpen = v; return lastSidebarOpen; },
              250
            ),
      ]);
      const bridgeOffline = !latestData?.ok;
      let serviceEnabled = Boolean(settings.get("almaMagpie.keepBridgeRunning", false));
      if (process.platform === "darwin" && services.manageBridge !== false) {
        if (services.serviceManager) {
          try { serviceEnabled = Boolean(services.serviceManager.getLaunchAgentInfo().installed); } catch { /* fallback */ }
        } else {
          serviceEnabled = existsSync(join(homedir(), "Library", "LaunchAgents", `${LAUNCH_LABEL}.plist`));
        }
      }
      const modVersion = resolveModVersion(latestData?.modDir) || latestData?.modVersion || "";
      const picked = await pickAction({
        signal: lifetime.signal,
        sidebarOpen,
        floatingOpen,
        bridgeOffline,
        serviceEnabled,
        version: pluginVersion,
        latestVersion: availableUpdate?.latestVersion || "",
        modVersion,
      });
      if (disposed || !picked) return;
      if (picked === "sidebar") await open();
      else if (picked === "floating") await open({ pip: true });
      else if (picked === "close-floating") await open({ pip: true, action: "close" });
      else if (picked === "reset-floating") await open({ pip: true, resetFrame: true });
      else if (picked === "open-magpie") await openMagpiePanel();
      else if (picked === "toggle-service") await toggleBackgroundService();
      else if (picked === "start-bridge") await startBridgeService();
      else if (picked === "check-updates") await checkForUpdates();
      else if (picked === "sync-mod") await syncMod();
      else if (picked === "open-logs") await openBridgeLogs();
    } catch (err) {
      if (disposed) return;
      logger.warn(`Alma Magpie Bridge menu failed: ${err.message}`);
      ui.showWarning(`Could not use the Magpie menu. Use “Alma Magpie Bridge: Open Sidebar” or “Alma Magpie Bridge: Open Floating Window” from Alma’s command palette. ${err.message}`);
    } finally {
      choosingWindow = false;
    }
  };
  const cmdDisp = commands.register("almaMagpie.menu", {
    title: "Alma Magpie Bridge: Choose Window", handler: showActions,
  });

  const settingsDisp = typeof settings.onDidChange === "function"
    ? settings.onDidChange(({ key }) => {
      if (disposed || suppressSettingSync) return;
      if (key === "almaMagpie.compactStatusBar") {
        if (latestData !== null) renderStatus(latestData);
        else statusItem.text = isCompactStatusBar() ? "● M" : "● Magpie";
      }
      if (key === "almaMagpie.keepBridgeRunning" || key === "almaMagpie.bridgeUrl") {
        ensureBridgeRuntime().then(() => pollOnce()).catch(() => {});
      }
      if (key === "almaMagpie.autoOpenBlankBrowser" || key === "almaMagpie.bridgeUrl") {
        autoFilledWorkspaces.clear();
        autoFillFailCounts.clear();
        autoFillBackoffUntil = 0;
        if (isAutoOpenBlankBrowserEnabled()) {
          scheduleAutoFillBlankBrowser(300);
        }
      }
      if (
        process.platform === "darwin" &&
        services.manageBridge !== false &&
        services.prewarm !== false &&
        !chooseWindow &&
        !services.pickActionWithPopover
      ) {
        importVersioned("./action-popover.mjs")
          .then((m) => m.warmAlmaPopoverTheme?.(getAlmaApiBase()))
          .catch(() => {});
      }
    })
    : null;

  const threadActivatedDisp = autoFillEnabledForEnv && typeof events?.on === "function"
    ? events.on("thread.activated", () => {
        scheduleAutoFillBlankBrowser(300);
      })
    : null;

  await ensureBridgeRuntime();
  pollOnce();
  const timer = setInterval(pollOnce, 3000);
  if (autoFillEnabledForEnv) {
    autoFillTimer = setInterval(() => {
      runAutoFillBlankBrowser().catch(() => {});
    }, 2500);
    autoFillTimer?.unref?.();
  }
  if (services.manageBridge !== false && services.backgroundUpdateCheck !== false) {
    updateBootTimer = setTimeout(() => {
      updateBootTimer = null;
      checkAvailableUpdateSilently();
    }, 15_000);
    updateBootTimer.unref?.();
    updateIntervalTimer = setInterval(checkAvailableUpdateSilently, 6 * 60 * 60 * 1000);
    updateIntervalTimer.unref?.();
  }
  if (
    process.platform === "darwin" &&
    services.manageBridge !== false &&
    services.prewarm !== false &&
    !chooseWindow &&
    !services.pickActionWithPopover
  ) {
    Promise.all([
      importVersioned("./action-popover.mjs").then((m) => Promise.all([
        m.buildActionPopover?.().catch(() => {}),
        m.warmAlmaPopoverTheme?.(getAlmaApiBase()).catch(() => {}),
      ])),
      importVersioned("./floating-panel.mjs").then((m) => m.buildFloatingPanel?.().catch(() => {})),
    ]).catch(() => {});
  }

  return {
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      if (autoFillTimer) clearInterval(autoFillTimer);
      if (autoFillDebounceTimer) clearTimeout(autoFillDebounceTimer);
      if (updateBootTimer) clearTimeout(updateBootTimer);
      if (updateIntervalTimer) clearInterval(updateIntervalTimer);
      stopSse();
      lifetime.abort();
      threadActivatedDisp?.dispose?.();
      settingsDisp?.dispose?.();
      openDisp.dispose();
      pipDisp.dispose();
      resetFrameDisp.dispose();
      openMagpieDisp.dispose();
      updateDisp.dispose();
      syncDisp.dispose();
      toggleBgDisp.dispose();
      cmdDisp.dispose();
      statusItem.dispose();
      await stopEmbeddedBridge();
    },
  };
}
