#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveMagpieBinary,
  resolveMagpieProvidersPath,
  resolveModLocation,
} from "../src/host-guard.mjs";
import { syncRoutingMod } from "../src/mod-sync.mjs";
import { createBridgeServer } from "../src/server.mjs";
import {
  getLaunchAgentInfo,
  getLaunchAgentInfoAsync,
  installLaunchAgent,
  LAUNCH_LABEL,
  resolveNodeBinary,
  resolveNodeBinaryAsync,
  uninstallLaunchAgent,
} from "../src/service-manager.mjs";
import { openPreview } from "../alma-plugin/open-preview.mjs";

const SELF_BIN = fs.realpathSync(fileURLToPath(import.meta.url));
const ROOT_DIR = path.dirname(path.dirname(SELF_BIN));
const PLUGIN_ID = "alma-magpie-bridge";
const LEGACY_PLUGIN_ID = "alma-magpie-status";
const REPO_URL = "https://github.com/KOP-XIAO/alma-magpie-bridge";

function readPackageVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function formatHostForUrl(host) {
  const h = String(host || "127.0.0.1").trim().replace(/^\[|\]$/g, "") || "127.0.0.1";
  return h.includes(":") ? `[${h}]` : h;
}

function normalizeLoopbackHost(raw) {
  const h = String(raw || "127.0.0.1").trim().replace(/^\[|\]$/g, "") || "127.0.0.1";
  if (h !== "127.0.0.1" && h !== "localhost" && h !== "::1") {
    throw new Error(`--host must be loopback (127.0.0.1, localhost, or ::1); got: ${raw}`);
  }
  return h;
}

function parseFlags(argv) {
  const flags = {
    port: 3426,
    host: "127.0.0.1",
    modDir: "",
    magpieUrl: "",
    repo: "dorokuma/herdr-magpie",
    ref: "latest",
    dest: "",
    demo: false,
    json: false,
    github: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--port" || a === "-p") flags.port = Number(argv[++i]) || 3426;
    else if (a === "--host") flags.host = normalizeLoopbackHost(argv[++i]);
    else if (a === "--mod-dir") flags.modDir = argv[++i] || "";
    else if (a === "--magpie-url") flags.magpieUrl = argv[++i] || "";
    else if (a === "--repo") flags.repo = argv[++i] || flags.repo;
    else if (a === "--ref") flags.ref = argv[++i] || flags.ref;
    else if (a === "--dest") flags.dest = argv[++i] || "";
    else if (a === "--demo") flags.demo = true;
    else if (a === "--json") flags.json = true;
    else if (a === "--github") flags.github = true;
    else if (a === "--help" || a === "-h") flags.help = true;
    else positional.push(a);
  }
  return { cmd: positional[0] || "start", flags };
}

function printHelp() {
  console.log(`alma-magpie v${readPackageVersion()} — Render unmodified herdr-magpie inside macOS Alma

Usage:
  alma-magpie start [--port 3426] [--mod-dir PATH] [--magpie-url URL] [--demo]
  alma-magpie open [--port 3426] [--demo]
  alma-magpie pip [--port 3426] [--demo]
  alma-magpie status [--port 3426]
  alma-magpie doctor [--port 3426] [--mod-dir PATH] [--json]
  alma-magpie sync-mod [--repo dorokuma/herdr-magpie] [--ref latest] [--dest PATH]
  alma-magpie install-service [--port 3426] [--mod-dir PATH] [--magpie-url URL] [--demo]
  alma-magpie uninstall-service
  alma-magpie install-plugin [--github]
`);
}

function copyTree(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyTree(src, dst);
    } else if (entry.isFile()) {
      const tmp = path.join(destDir, `.${entry.name}.tmp`);
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dst);
    }
  }
}

function copyFileAtomic(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = path.join(path.dirname(dst), `.${path.basename(dst)}.tmp`);
  fs.copyFileSync(src, tmp);
  fs.renameSync(tmp, dst);
}

async function cmdStart(flags) {
  const { modDir } = resolveModLocation(flags.modDir);
  if (!fs.existsSync(path.join(modDir, "main.js"))) {
    console.error(`Could not find mods/routing/main.js in: ${modDir}`);
    console.error("Tip: run `alma-magpie sync-mod` first if herdr-app is not installed on this Mac.");
    process.exit(1);
  }
  const bridge = createBridgeServer({
    host: flags.host,
    port: flags.port,
    modDir,
    demo: flags.demo,
    magpieBaseUrl: flags.magpieUrl,
  });
  const addr = await bridge.listen();
  const url = `http://${formatHostForUrl(addr.host)}:${addr.port}${flags.demo ? "/?demo=1" : ""}`;
  console.log(`alma-magpie-bridge listening at ${url}`);
  console.log(`Watching mod: ${bridge.modDir}`);
  console.log(`Open in Alma Preview: alma-magpie open --port ${addr.port}${flags.demo ? " --demo" : ""}`);
  console.log(`Open as PiP float:    alma-magpie pip --port ${addr.port}${flags.demo ? " --demo" : ""}`);

  const shutdown = async () => {
    await bridge.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function cmdOpen(flags, pip) {
  try {
    const hint = await openPreview(`http://${formatHostForUrl(flags.host)}:${flags.port}`, { pip, demo: flags.demo });
    if (hint) console.warn(hint);
  } catch (err) {
    console.error(`Could not open Magpie in Alma: ${err.message}`);
    process.exitCode = 1;
  }
}

async function cmdStatus(flags) {
  const url = `http://${formatHostForUrl(flags.host)}:${flags.port}/api/status`;
  try {
    const res = await fetch(url);
    const data = await res.json();
    console.log(JSON.stringify(data, null, 2));
  } catch (err) {
    console.error(`Bridge not reachable at ${url}: ${err?.message || err}`);
    process.exit(1);
  }
}

async function cmdSyncMod(flags) {
  try {
    const result = await syncRoutingMod({
      repo: flags.repo,
      ref: flags.ref,
      dest: flags.dest,
    });
    console.log(`Synced herdr-magpie (${result.repo}@${result.ref}${result.verified ? ", sha256 verified" : ""}) -> ${result.destDir}`);
  } catch (err) {
    console.error(err?.message || err);
    process.exit(1);
  }
}

async function cmdInstallService(flags) {
  try {
    const res = await installLaunchAgent({
      rootDir: ROOT_DIR,
      port: flags.port,
      host: flags.host,
      modDir: flags.modDir,
      demo: flags.demo,
      magpieUrl: flags.magpieUrl,
    });
    console.log(`Installed & started LaunchAgent: ${res.plistPath}`);
    console.log(`Bridge URL: ${res.url}${res.healthVersion ? ` (v${res.healthVersion} ready)` : ""}`);
    console.log(`Node:       ${res.nodeBin}`);
    console.log(`Logs:       ${res.logPath}`);
  } catch (err) {
    console.error(err?.message || err);
    process.exit(1);
  }
}

async function cmdUninstallService() {
  try {
    const { plistPath } = await uninstallLaunchAgent();
    console.log(`Removed LaunchAgent: ${plistPath}`);
  } catch (err) {
    console.error(err?.message || err);
    process.exit(1);
  }
}

async function installPluginViaGitHubApi() {
  const api = (process.env.ALMA_API_URL || "http://127.0.0.1:23001").replace(/\/+$/, "");
  const metaRes = await fetch(`${api}/api/plugins/${encodeURIComponent(PLUGIN_ID)}`, {
    signal: AbortSignal.timeout(3000),
  });
  if (metaRes.ok) {
    const meta = await metaRes.json().catch(() => null);
    if (meta?.installUrl) {
      const upRes = await fetch(`${api}/api/plugins/${encodeURIComponent(PLUGIN_ID)}/update`, {
        method: "POST",
        signal: AbortSignal.timeout(60_000),
      });
      if (!upRes.ok) throw new Error(`Alma update API returned HTTP ${upRes.status}`);
      console.log(`Updated Alma Magpie Bridge via Alma GitHub updater (${meta.installUrl}).`);
      return;
    }
    const savedSettings =
      meta?.settings && typeof meta.settings === "object" ? { ...meta.settings } : {};
    const delRes = await fetch(`${api}/api/plugins/${encodeURIComponent(PLUGIN_ID)}`, {
      method: "DELETE",
      signal: AbortSignal.timeout(60_000),
    });
    if (!delRes.ok) throw new Error(`Alma delete API returned HTTP ${delRes.status}`);
    const postRes = await fetch(`${api}/api/plugins`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sourcePath: REPO_URL }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!postRes.ok) throw new Error(`Alma install API returned HTTP ${postRes.status}`);
    if (Object.keys(savedSettings).length > 0) {
      await fetch(`${api}/api/plugins/${encodeURIComponent(PLUGIN_ID)}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(savedSettings),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {});
    }
    console.log(`Linked Alma Magpie Bridge to GitHub (${REPO_URL}) for future one-click updates.`);
    return;
  }
  if (metaRes.status === 404) {
    const postRes = await fetch(`${api}/api/plugins`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sourcePath: REPO_URL }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!postRes.ok) throw new Error(`Alma install API returned HTTP ${postRes.status}`);
    console.log(`Installed Alma Magpie Bridge from GitHub (${REPO_URL}) via Alma.`);
    return;
  }
  throw new Error(`Alma plugin query returned HTTP ${metaRes.status}`);
}

async function cmdInstallPlugin(flags = {}) {
  if (flags.github) {
    try {
      await installPluginViaGitHubApi();
      return;
    } catch (err) {
      console.warn(`Could not register plugin via running Alma API (${err?.message || err}); falling back to local copy.`);
    }
  }

  const pluginsRoot = process.env.ALMA_PLUGINS_DIR || path.join(os.homedir(), ".config", "alma", "plugins");
  const destDir = path.join(pluginsRoot, PLUGIN_ID);
  const legacyDir = path.join(pluginsRoot, LEGACY_PLUGIN_ID);

  fs.mkdirSync(destDir, { recursive: true });
  for (const rootFile of ["manifest.json", "package.json"]) {
    copyFileAtomic(path.join(ROOT_DIR, rootFile), path.join(destDir, rootFile));
  }
  for (const dir of ["alma-plugin", "native", "src", "bin"]) {
    copyTree(path.join(ROOT_DIR, dir), path.join(destDir, dir));
  }
  try { fs.chmodSync(path.join(destDir, "bin", "alma-magpie.mjs"), 0o755); } catch { /* ignore */ }

  if (fs.existsSync(legacyDir) && legacyDir !== destDir) {
    fs.rmSync(legacyDir, { recursive: true, force: true });
    console.log(`Removed legacy plugin directory: ${legacyDir}`);
  }

  if (process.platform === "darwin") {
    try {
      const [{ buildFloatingPanel }, { buildActionPopover }] = await Promise.all([
        import("../alma-plugin/floating-panel.mjs"),
        import("../alma-plugin/action-popover.mjs"),
      ]);
      await Promise.all([buildFloatingPanel(), buildActionPopover()]);
    } catch (error) {
      console.warn(`Native macOS helper prebuild skipped; first click will retry or fall back. ${error.message}`);
    }
  }
  console.log(`Installed Alma Magpie Bridge plugin to: ${destDir}`);
  console.log("Refresh in Alma Settings > Plugins, or restart Alma to load the updated entry.");
  console.log(`Tip: install ${REPO_URL} in Settings > Plugins (or run \`alma-magpie install-plugin --github\` while Alma is running) to link in-app updates.`);
}

function findAlmaBinary() {
  if (process.env.ALMA_BIN && fs.existsSync(process.env.ALMA_BIN)) return process.env.ALMA_BIN;
  for (const cand of [path.join(os.homedir(), ".local", "bin", "alma"), "/opt/homebrew/bin/alma", "/usr/local/bin/alma"]) {
    try {
      fs.accessSync(cand, fs.constants.X_OK);
      return cand;
    } catch { /* try next */ }
  }
  const which = spawnSync("which", ["alma"], { encoding: "utf8" });
  return which.status === 0 ? which.stdout.trim() : "";
}

function latestFloatingAppBuilt() {
  const dir = path.join(os.homedir(), "Library", "Caches", "org.alma-magpie.FloatingPanel");
  try {
    const apps = fs.readdirSync(dir)
      .filter((name) => /^[0-9a-f]{16}$/i.test(name))
      .map((name) => path.join(dir, name, "Magpie.app", "Contents", "MacOS", "Magpie"))
      .filter((bin) => fs.existsSync(bin));
    return { exists: apps.length > 0, count: apps.length, bin: apps[0] || "" };
  } catch {
    return { exists: false, count: 0, bin: "" };
  }
}

async function cmdDoctor(flags) {
  const pkgVersion = readPackageVersion();
  const checks = [];
  const push = (name, status, detail) => checks.push({ name, status, detail });

  let systemNode = "";
  try { systemNode = await resolveNodeBinaryAsync(); } catch (err) { systemNode = `missing (${err.message})`; }
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  push("Node.js", nodeMajor >= 20 ? "ok" : "fail", `${process.version} (service node: ${systemNode})`);

  if (process.platform === "darwin") {
    const swift = spawnSync("xcrun", ["--find", "swiftc"], { encoding: "utf8" });
    push("Xcode CLT (swiftc)", swift.status === 0 ? "ok" : "warn", swift.status === 0 ? swift.stdout.trim() : "missing (run `xcode-select --install`)");
  }

  const { modDir } = resolveModLocation(flags.modDir);
  const modMain = path.join(modDir, "main.js");
  const hasMod = fs.existsSync(modMain);
  let modVer = "";
  try { modVer = fs.readFileSync(path.join(modDir, "VERSION"), "utf8").trim(); } catch { /* optional */ }
  push("Herdr routing mod", hasMod ? "ok" : "fail", hasMod ? `${modDir}${modVer ? ` (${modVer})` : ""}` : `missing main.js in ${modDir}`);

  const magpieBin = resolveMagpieBinary();
  const magpieExists = path.isAbsolute(magpieBin)
    ? fs.existsSync(magpieBin)
    : spawnSync("which", [magpieBin], { encoding: "utf8" }).status === 0;
  const providersPath = resolveMagpieProvidersPath();
  push("Magpie CLI", magpieExists ? "ok" : "warn", magpieExists ? magpieBin : "not found in standard PATH");
  push("Magpie providers.json", fs.existsSync(providersPath) ? "ok" : "warn", fs.existsSync(providersPath) ? providersPath : `not present (${providersPath})`);

  let gwBase = (flags.magpieUrl || "http://127.0.0.1:3425").replace(/\/$/, "");
  let modDemo = false;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(modDir, "config.json"), "utf8"));
    if (!flags.magpieUrl && cfg.baseUrl) gwBase = String(cfg.baseUrl).replace(/\/$/, "");
    modDemo = Boolean(cfg.demo);
  } catch { /* optional config.json */ }
  try {
    const res = await fetch(`${gwBase}/v1/magpie/quotas`, { signal: AbortSignal.timeout(2000) });
    push("Magpie Gateway", res.ok ? "ok" : "warn", `${gwBase} (HTTP ${res.status})`);
  } catch (err) {
    push("Magpie Gateway", modDemo || flags.demo ? "ok" : "warn", modDemo || flags.demo ? `demo mode (${gwBase} unreachable)` : `${gwBase} unreachable (${err.message})`);
  }

  const agentInfo = process.platform === "darwin" ? await getLaunchAgentInfoAsync() : { installed: false, loaded: false };
  const bridgeUrl = `http://${flags.host}:${flags.port}`;
  let bridgeMode = agentInfo.installed ? "standalone LaunchAgent" : "embedded in Alma / manual";
  try {
    const res = await fetch(`${bridgeUrl}/api/status`, { signal: AbortSignal.timeout(2000) });
    const data = await res.json();
    const matchVer = !data.version || data.version === pkgVersion;
    push(
      "Bridge HTTP",
      res.ok && data.ok ? (matchVer ? "ok" : "warn") : "fail",
      `${bridgeUrl} (${bridgeMode}, version=${data.version || "unknown"}, expected=${pkgVersion}, bootId=${data.bootId ? data.bootId.slice(0, 8) : "none"})`
    );
  } catch (err) {
    push("Bridge HTTP", "warn", `${bridgeUrl} unreachable (${bridgeMode}; ${err.message})`);
  }

  if (process.platform === "darwin") {
    push(
      "LaunchAgent",
      agentInfo.installed ? (agentInfo.loaded ? "ok" : "warn") : "ok",
      agentInfo.installed
        ? (agentInfo.loaded ? `${LAUNCH_LABEL} loaded (${agentInfo.scriptPath})` : `${agentInfo.plistPath} exists but not loaded`)
        : "not installed (using embedded bridge while Alma runs)"
    );
  }

  const pluginsRoot = process.env.ALMA_PLUGINS_DIR || path.join(os.homedir(), ".config", "alma", "plugins");
  const pluginDir = path.join(pluginsRoot, PLUGIN_ID);
  const legacyDir = path.join(pluginsRoot, LEGACY_PLUGIN_ID);
  const required = [
    "manifest.json",
    "package.json",
    "alma-plugin/main.js",
    "alma-plugin/open-preview.mjs",
    "alma-plugin/action-popover.mjs",
    "alma-plugin/floating-panel.mjs",
    "native/ActionPopover.swift",
    "native/FloatingPanel.swift",
    "src/server.mjs",
  ];
  const missingFiles = required.filter((f) => !fs.existsSync(path.join(pluginDir, f)));
  let installedVer = "";
  let installedId = "";
  try {
    const m = JSON.parse(fs.readFileSync(path.join(pluginDir, "manifest.json"), "utf8"));
    installedVer = m.version || "";
    installedId = m.id || "";
  } catch { /* missing */ }
  const hasLegacy = fs.existsSync(legacyDir);
  const pluginOk = missingFiles.length === 0 && installedId === PLUGIN_ID && installedVer === pkgVersion && !hasLegacy;
  push(
    "Alma Plugin",
    pluginOk ? "ok" : "warn",
    hasLegacy
      ? `legacy plugin still present at ${legacyDir}; remove or reinstall`
      : missingFiles.length
        ? `incomplete in ${pluginDir} (missing: ${missingFiles.join(", ")})`
        : `${pluginDir} (id=${installedId}, installed=${installedVer}, expected=${pkgVersion})`
  );

  if (process.platform === "darwin") {
    const panelCache = latestFloatingAppBuilt();
    push("FloatingPanel cache", panelCache.exists ? "ok" : "warn", panelCache.exists ? `${panelCache.bin} (${panelCache.count} build)` : "not prebuilt (compiles on first click)");
    try {
      const { expectedActionPopoverBuilt } = await import("../alma-plugin/action-popover.mjs");
      const popoverCache = expectedActionPopoverBuilt();
      push("ActionPopover cache", popoverCache.exists ? "ok" : "warn", popoverCache.exists ? popoverCache.bin : "not prebuilt (compiles on first click)");
    } catch (error) {
      push("ActionPopover cache", "warn", error.message);
    }
  }

  const almaBin = findAlmaBinary();
  push("Alma CLI", almaBin ? "ok" : "warn", almaBin || "not found in standard paths (Browser dock fallback still works manually)");

  const hasFail = checks.some((c) => c.status === "fail");
  if (flags.json) {
    console.log(JSON.stringify({ ok: !hasFail, version: pkgVersion, checks }, null, 2));
  } else {
    console.log(`alma-magpie doctor (v${pkgVersion})\n`);
    const icons = { ok: "✔", warn: "⚠", fail: "✖" };
    for (const c of checks) {
      console.log(`  ${icons[c.status] || "•"} ${c.name.padEnd(22)} ${c.detail}`);
    }
  }
  if (hasFail) process.exitCode = 1;
}

const { cmd, flags } = parseFlags(process.argv.slice(2));
if (flags.help || cmd === "help") {
  printHelp();
  process.exit(0);
}

if (cmd === "start") await cmdStart(flags);
else if (cmd === "open") await cmdOpen(flags, false);
else if (cmd === "pip") await cmdOpen(flags, true);
else if (cmd === "status") await cmdStatus(flags);
else if (cmd === "doctor") await cmdDoctor(flags);
else if (cmd === "sync-mod") await cmdSyncMod(flags);
else if (cmd === "install-service") await cmdInstallService(flags);
else if (cmd === "uninstall-service") await cmdUninstallService();
else if (cmd === "install-plugin") await cmdInstallPlugin(flags);
else {
  console.error(`Unknown subcommand: ${cmd}`);
  printHelp();
  process.exit(1);
}
