// Optional Alma UI plugin (`alma-plugin-api` v0.1.2 compatible):
// Displays live Magpie routing / quota status in Alma's Status Bar and lets
// you jump straight into the Alma Preview / PiP panel.

// Alma reloads the entry module on Refresh. Version its dependency too so an
// in-process upgrade loads the new launcher instead of the previous PiP handler.
import { openPreview } from "./open-preview.mjs?v=0.2.2";

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:3426";

async function pickWindow(options) {
  const { pickMagpieView } = await import("./menu-picker.mjs?v=0.2.2");
  return pickMagpieView(options);
}

export async function activate(context, chooseWindow = pickWindow) {
  const { ui, commands, settings, logger } = context;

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
  let lastNotifyTs = -Infinity;
  let lastNotifyKey;

  const observeNotification = (data, url) => {
    const baseline = sampledUrl !== url;
    if (baseline) {
      sampledUrl = url;
      lastNotifyTs = -Infinity;
      lastNotifyKey = undefined;
    }
    const n = data.lastNotify;
    if (!n) return;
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

  const pollOnce = () => {
    if (disposed || pendingPoll) return pendingPoll;
    const url = getBridgeUrl();
    pendingPoll = (async () => {
      let data;
      try {
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]);
        const response = await fetch(`${url}/api/status`, { signal });
        if (response.ok) data = await response.json();
      } catch { /* A failed poll leaves the notification cursor intact. */ }
      if (disposed || url !== getBridgeUrl()) return;
      renderStatus(data);
      if (data?.ok) {
        try { await observeNotification(data, url); }
        catch (err) { logger.warn(`Failed to show Magpie notification: ${err.message}`); }
      }
    })().finally(() => { pendingPoll = undefined; });
    return pendingPoll;
  };

  const open = async (options = {}) => {
    try {
      const hint = await openPreview(getBridgeUrl(), options);
      if (hint && !disposed) ui.showNotification(hint, { type: "info" });
    } catch (err) {
      if (disposed) return;
      logger.warn(`Failed to open Alma Preview: ${err.message}`);
      ui.showWarning(`Could not open Magpie in Alma: ${err.message}`);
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
      const picked = await chooseWindow({ signal: lifetime.signal });
      if (disposed) return;
      if (picked === "sidebar") await commands.execute("almaMagpie.open");
      if (picked === "floating") await commands.execute("almaMagpie.pip");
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
      lifetime.abort();
      openDisp.dispose();
      pipDisp.dispose();
      cmdDisp.dispose();
      statusItem.dispose();
    },
  };
}
