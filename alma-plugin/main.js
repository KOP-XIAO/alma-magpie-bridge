// Optional Alma UI plugin (`alma-plugin-api` v0.1.2 compatible):
// Displays live Magpie routing / quota status in Alma's Status Bar, subscribes
// to bridge SSE updates (with polling fallback), and opens Alma's docked
// Browser or the independent floating window.

import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const DEFAULT_BRIDGE_URL = "http://127.0.0.1:3426";
const LAUNCH_LABEL = "com.alma-magpie.bridge";

function readPluginVersion() {
  try {
    return JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function versionedUrl(relPath) {
  const target = new URL(relPath, import.meta.url);
  let mtime = "0";
  try { mtime = String(Math.round(statSync(target).mtimeMs)); } catch { /* ignore */ }
  return `${target.href}?v=${encodeURIComponent(`${readPluginVersion()}-${mtime}`)}`;
}

async function pickWindow(options) {
  const { pickMagpieView } = await import(versionedUrl("./menu-picker.mjs"));
  return pickMagpieView(options);
}

async function defaultOpenPreview(url, options) {
  const { openPreview } = await import(versionedUrl("./open-preview.mjs"));
  return openPreview(url, options);
}

async function defaultFloatingRunning() {
  const { isFloatingPanelRunning } = await import(versionedUrl("./floating-panel.mjs"));
  return isFloatingPanelRunning();
}

export async function activate(context, chooseWindow = pickWindow, services = {}) {
  const { ui, commands, settings, logger } = context;
  const openImpl = services.openPreview ?? defaultOpenPreview;
  const checkFloatingRunning = services.isFloatingPanelRunning ?? defaultFloatingRunning;
  const runCmd = services.exec ?? ((bin, args, opts) => exec(bin, args, opts));

  const statusItem = ui.createStatusBarItem({
    id: "alma-magpie-status",
    alignment: "right",
    priority: 90,
  });
  statusItem.command = `${context.id}.almaMagpie.menu`;
  statusItem.text = "● Magpie";
  statusItem.tooltip = "Connecting to alma-magpie-bridge…";
  statusItem.show();

  let disposed = false;
  let pendingPoll;
  const lifetime = new AbortController();
  let sampledUrl;
  let lastNotifySeq = -Infinity;
  let lastNotifyTs = -Infinity;
  let lastNotifyKey;
  let latestData = null;

  let sseController = null;
  let sseUrl = "";
  let sseBootId = "";
  let sseConnected = false;
  let sseRetryMs = 1000;
  let sseRetryTimer = null;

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

  const getBridgeUrl = () => {
    const raw = settings.get("almaMagpie.bridgeUrl", DEFAULT_BRIDGE_URL);
    return String(raw || DEFAULT_BRIDGE_URL).replace(/\/$/, "");
  };

  const renderStatus = (data) => {
    if (!data?.ok) {
      statusItem.text = "○ Magpie";
      statusItem.tooltip = `Bridge offline (${getBridgeUrl()}) — click to choose a window`;
      return;
    }
    const rs = data.shared?.["routing.status"];
    if (!rs || rs.offline) {
      statusItem.text = "○ Magpie";
      statusItem.tooltip = "Magpie gateway offline — click to choose a window";
      return;
    }
    const badges = [];
    if (rs.active > 0) badges.push(`${rs.active} active`);
    if (rs.lowQuota) badges.push("low quota");
    if (rs.recentErr) badges.push("recent err");

    if (rs.active > 0) statusItem.text = `◉ Magpie (${rs.active})`;
    else if (rs.recentErr || rs.lowQuota) statusItem.text = "⚠ Magpie";
    else statusItem.text = "● Magpie";

    statusItem.tooltip = badges.length
      ? `Magpie: ${badges.join(" · ")} — click to choose a window`
      : "Magpie Routing healthy — click to choose a window";
  };

  const handleSseEvent = async (eventName, rawData, url) => {
    if (disposed || url !== getBridgeUrl()) return;
    let payload = {};
    if (rawData) {
      try { payload = JSON.parse(rawData); } catch { return; }
    }
    if (eventName === "init") {
      const nextBoot = String(payload.bootId || "");
      const isInitialOrRestart = !sseBootId || (nextBoot && nextBoot !== sseBootId);
      if (nextBoot) sseBootId = nextBoot;
      sseConnected = true;
      sseRetryMs = 1000;
      latestData = {
        ok: Boolean(payload.ok),
        bootId: payload.bootId,
        shared: payload.shared || {},
        lastNotify: payload.lastNotify ?? null,
      };
      renderStatus(latestData);
      try { await observeNotification(latestData, url, { baseline: isInitialOrRestart }); }
      catch (err) { logger.warn(`Failed to initialize Magpie notifications: ${err.message}`); }
    } else if (eventName === "shared" && payload?.key) {
      latestData = {
        ...(latestData || {}),
        ok: true,
        shared: { ...(latestData?.shared || {}), [payload.key]: payload.value ?? null },
      };
      renderStatus(latestData);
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
      latestData = data || null;
      renderStatus(data);
      if (data?.ok) {
        try { await observeNotification(data, url); }
        catch (err) { logger.warn(`Failed to show Magpie notification: ${err.message}`); }
        if (data.bootId) ensureSse(url);
      }
    })().finally(() => { pendingPoll = undefined; });
    return pendingPoll;
  };

  const open = async (options = {}) => {
    try {
      const hint = await openImpl(getBridgeUrl(), options);
      if (hint && !disposed) ui.showNotification(hint, { type: "info" });
    } catch (err) {
      if (disposed) return;
      logger.warn(`Failed to open Alma Preview: ${err.message}`);
      ui.showWarning(`Could not open Magpie in Alma: ${err.message}`);
    }
  };

  const startBridgeService = async () => {
    const plistPath = join(homedir(), "Library", "LaunchAgents", `${LAUNCH_LABEL}.plist`);
    if (!existsSync(plistPath)) {
      ui.showWarning("Bridge LaunchAgent is not installed. Run `alma-magpie install-service` in Terminal.");
      return;
    }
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
      stopSse();
      await pollOnce();
      if (!disposed) ui.showNotification("Started alma-magpie-bridge background service.", { type: "info" });
    } catch (err) {
      if (!disposed) ui.showWarning(`Failed to start Magpie bridge: ${err.message}`);
    }
  };

  const openBridgeLogs = async () => {
    const logPath = join(homedir(), "Library", "Logs", "alma-magpie-bridge.log");
    if (!existsSync(logPath)) {
      ui.showWarning(`Bridge log not found at ${logPath}`);
      return;
    }
    try {
      await runCmd("/usr/bin/open", [logPath], { timeout: 5000 });
    } catch (err) {
      if (!disposed) ui.showWarning(`Could not open bridge logs: ${err.message}`);
    }
  };

  const openDisp = commands.register("almaMagpie.open", {
    title: "Magpie Routing: Open Sidebar", handler: () => open(),
  });
  const pipDisp = commands.register("almaMagpie.pip", {
    title: "Magpie Routing: Open Floating Window", handler: () => open({ pip: true }),
  });

  let choosingWindow = false;
  const showActions = async () => {
    if (disposed || choosingWindow) return;
    choosingWindow = true;
    try {
      const floatingOpen = await checkFloatingRunning().catch(() => false);
      const bridgeOffline = !latestData?.ok;
      const picked = await chooseWindow({ signal: lifetime.signal, floatingOpen, bridgeOffline });
      if (disposed || !picked) return;
      if (picked === "sidebar") await open();
      else if (picked === "floating") await open({ pip: true });
      else if (picked === "close-floating") await open({ pip: true, action: "close" });
      else if (picked === "demo-floating") await open({ pip: true, demo: true });
      else if (picked === "start-bridge") await startBridgeService();
      else if (picked === "open-logs") await openBridgeLogs();
    } catch (err) {
      if (disposed) return;
      logger.warn(`Magpie window menu failed: ${err.message}`);
      ui.showWarning(`Could not use the Magpie menu. Use “Magpie Routing: Open Sidebar” or “Magpie Routing: Open Floating Window” from Alma’s command palette. ${err.message}`);
    } finally {
      choosingWindow = false;
    }
  };
  const cmdDisp = commands.register("almaMagpie.menu", {
    title: "Magpie Routing: Choose Window", handler: showActions,
  });

  pollOnce();
  const timer = setInterval(pollOnce, 3000);

  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      stopSse();
      lifetime.abort();
      openDisp.dispose();
      pipDisp.dispose();
      cmdDisp.dispose();
      statusItem.dispose();
    },
  };
}
