// Optional Alma UI plugin (`alma-plugin-api` v0.1.2 compatible):
// Displays live Magpie routing / quota status in Alma's Status Bar and lets
// you jump straight into the Alma Preview / PiP panel.

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:3426";

export async function activate(context) {
  const { ui, commands, settings, logger } = context;

  const statusItem = ui.createStatusBarItem({
    id: "alma-magpie-status",
    alignment: "right",
    priority: 90,
  });
  statusItem.command = "almaMagpie.menu";
  statusItem.text = "● Magpie";
  statusItem.tooltip = "Connecting to alma-magpie-bridge…";
  statusItem.show();

  let disposed = false;
  let lastNotifyTs = 0;

  const getBridgeUrl = () => {
    const raw = settings.get("almaMagpie.bridgeUrl", DEFAULT_BRIDGE_URL);
    return String(raw || DEFAULT_BRIDGE_URL).replace(/\/$/, "");
  };

  const renderStatus = (data) => {
    if (!data?.ok) {
      statusItem.text = "○ Magpie";
      statusItem.tooltip = `Bridge offline (${getBridgeUrl()}) — click for options`;
      return;
    }
    const rs = data.shared?.["routing.status"];
    if (!rs || rs.offline) {
      statusItem.text = "○ Magpie";
      statusItem.tooltip = "Magpie gateway offline — click to inspect";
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
      ? `Magpie: ${badges.join(" · ")} — click to open panel`
      : "Magpie Routing healthy — click to open panel";

    const wantNotify = settings.get("almaMagpie.notifications", true);
    const n = data.lastNotify;
    if (wantNotify && n && n.ts && n.ts > lastNotifyTs) {
      lastNotifyTs = n.ts;
      const lvl = n.level === "error" ? "error" : n.level === "warning" ? "warning" : "info";
      ui.showNotification(`${n.title || "Magpie"}: ${n.body || ""}`, { type: lvl });
    }
  };

  const pollOnce = async () => {
    if (disposed) return;
    try {
      const res = await fetch(`${getBridgeUrl()}/api/status`);
      const data = await res.json();
      renderStatus(data);
    } catch (_) {
      renderStatus(null);
    }
  };

  const cmdDisp = commands.register("almaMagpie.menu", async () => {
    const url = getBridgeUrl();
    const picked = await ui.showQuickPick(
      [
        { label: "Open in Alma Preview", description: url, value: "preview" },
        { label: "Open Floating PiP Panel", description: "alma iab pip show", value: "pip" },
        { label: "Open Demo Preview", description: `${url}/?demo=1`, value: "demo" },
        { label: "Refresh Bridge Status", description: "Re-query /api/status", value: "refresh" },
      ],
      { title: "Magpie Routing", placeholder: "Choose an action…" }
    );
    if (!picked) return;
    if (picked.value === "refresh") {
      await pollOnce();
      return;
    }
    const targetUrl = picked.value === "demo" ? `${url}/?demo=1` : url;
    try {
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const execAsync = promisify(execFile);
      await execAsync("alma", ["iab", "goto", targetUrl]);
      if (picked.value === "pip") {
        await execAsync("alma", ["iab", "pip", "show"]);
      }
    } catch (err) {
      logger.warn?.(`Failed to open Alma Preview: ${err?.message || err}`);
      ui.showWarning(`Open Alma Preview panel first, then navigate to ${targetUrl}`);
    }
  });

  pollOnce();
  const timer = setInterval(pollOnce, 3000);

  return {
    dispose: () => {
      disposed = true;
      clearInterval(timer);
      cmdDisp.dispose();
      statusItem.dispose();
    },
  };
}
