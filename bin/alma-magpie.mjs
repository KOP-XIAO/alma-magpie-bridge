#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {
  resolveMagpieBinary,
  resolveMagpieProvidersPath,
  resolveModLocation,
} from "../src/host-guard.mjs";
import { createBridgeServer } from "../src/server.mjs";
import { openPreview } from "../alma-plugin/open-preview.mjs";

const SELF_BIN = fs.realpathSync(fileURLToPath(import.meta.url));
const ROOT_DIR = path.dirname(path.dirname(SELF_BIN));
const LAUNCH_LABEL = "com.alma-magpie.bridge";
const PLUGIN_FILES = [
  "FloatingPanel.swift",
  "MenuPicker.swift",
  "floating-panel.mjs",
  "menu-picker.mjs",
  "open-preview.mjs",
  "main.js",
  "manifest.json",
];

function readPackageVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function parseFlags(argv) {
  const flags = {
    port: 3426,
    host: "127.0.0.1",
    modDir: "",
    magpieUrl: "",
    repo: "dorokuma/herdr-magpie",
    ref: "main",
    dest: "",
    demo: false,
    json: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--port" || a === "-p") flags.port = Number(argv[++i]) || 3426;
    else if (a === "--mod-dir") flags.modDir = argv[++i] || "";
    else if (a === "--magpie-url") flags.magpieUrl = argv[++i] || "";
    else if (a === "--repo") flags.repo = argv[++i] || flags.repo;
    else if (a === "--ref") flags.ref = argv[++i] || flags.ref;
    else if (a === "--dest") flags.dest = argv[++i] || "";
    else if (a === "--demo") flags.demo = true;
    else if (a === "--json") flags.json = true;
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
  alma-magpie sync-mod [--repo dorokuma/herdr-magpie] [--ref main] [--dest PATH]
  alma-magpie install-service [--port 3426] [--mod-dir PATH] [--magpie-url URL] [--demo]
  alma-magpie uninstall-service
  alma-magpie install-plugin
`);
}

function xmlEscape(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function copyTreePreservingConfig(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyTreePreservingConfig(src, dst);
    } else if (entry.isFile()) {
      if (entry.name === "config.json" && fs.existsSync(dst)) continue;
      const tmp = path.join(destDir, `.${entry.name}.tmp`);
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dst);
    }
  }
}

function isTcpPortListening(host, port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    const done = (listening) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(listening);
    };
    sock.setTimeout(300);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
  });
}

async function waitForPortRelease(host, port, attempts = 12) {
  for (let i = 0; i < attempts; i += 1) {
    if (!(await isTcpPortListening(host, port))) return true;
    await delay(100);
  }
  return !(await isTcpPortListening(host, port));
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
  const url = `http://${addr.host}:${addr.port}${flags.demo ? "/?demo=1" : ""}`;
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
    const hint = await openPreview(`http://${flags.host}:${flags.port}`, { pip, demo: flags.demo });
    if (hint) console.warn(hint);
  } catch (err) {
    console.error(`Could not open Magpie in Alma: ${err.message}`);
    process.exitCode = 1;
  }
}

async function cmdStatus(flags) {
  const url = `http://${flags.host}:${flags.port}/api/status`;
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
  if (!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(flags.repo)) {
    console.error(`Invalid --repo value: ${flags.repo}`);
    process.exit(1);
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  const defaultRoot = process.env.HERDR_APP_HOME
    ? path.resolve(process.env.HERDR_APP_HOME)
    : (xdg && path.isAbsolute(xdg) ? path.join(xdg, "herdr-app") : path.join(os.homedir(), ".config", "herdr-app"));
  const destDir = flags.dest
    ? path.resolve(flags.dest)
    : path.join(defaultRoot, "mods", "routing");

  const refEnc = encodeURIComponent(flags.ref);
  const candidates = [
    `https://github.com/${flags.repo}/archive/refs/heads/${refEnc}.tar.gz`,
    `https://github.com/${flags.repo}/archive/refs/tags/${refEnc}.tar.gz`,
  ];

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-sync-"));
  const tgz = path.join(tmpRoot, "archive.tar.gz");
  try {
    let downloaded = false;
    for (const url of candidates) {
      const dl = spawnSync("curl", ["-fsSL", "--max-time", "30", "-o", tgz, url], { encoding: "utf8" });
      if (dl.status === 0 && fs.existsSync(tgz)) {
        downloaded = true;
        break;
      }
    }
    if (!downloaded) {
      console.error(`Failed to download herdr-magpie from ${flags.repo} (${flags.ref}).`);
      process.exit(1);
    }

    const extractDir = path.join(tmpRoot, "out");
    fs.mkdirSync(extractDir, { recursive: true });
    const untar = spawnSync("tar", ["-xzf", tgz, "-C", extractDir], { encoding: "utf8" });
    if (untar.status !== 0) {
      console.error(`tar extraction failed: ${untar.stderr || ""}`);
      process.exit(1);
    }

    const topDirs = fs.readdirSync(extractDir).filter((n) => fs.statSync(path.join(extractDir, n)).isDirectory());
    const routingSrc = topDirs.length ? path.join(extractDir, topDirs[0], "mods", "routing") : "";
    if (!routingSrc || !fs.existsSync(path.join(routingSrc, "main.js"))) {
      console.error(`Archive from ${flags.repo}@${flags.ref} does not contain mods/routing/main.js.`);
      process.exit(1);
    }

    copyTreePreservingConfig(routingSrc, destDir);
    console.log(`Synced herdr-magpie (${flags.repo}@${flags.ref}) -> ${destDir}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function cmdInstallService(flags) {
  if (process.platform !== "darwin") {
    console.error("install-service is currently for macOS LaunchAgents only.");
    process.exit(1);
  }
  const { modDir } = resolveModLocation(flags.modDir);
  if (!fs.existsSync(path.join(modDir, "main.js"))) {
    console.error(`Could not find mods/routing/main.js in: ${modDir}`);
    console.error("Run `alma-magpie sync-mod` first, then run `alma-magpie install-service`.");
    process.exit(1);
  }

  const agentsDir = path.join(os.homedir(), "Library", "LaunchAgents");
  const logsDir = path.join(os.homedir(), "Library", "Logs");
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });

  const plistPath = path.join(agentsDir, `${LAUNCH_LABEL}.plist`);
  const logPath = path.join(logsDir, "alma-magpie-bridge.log");
  const progArgs = [process.execPath, SELF_BIN, "start", "--port", String(flags.port), "--mod-dir", modDir];
  if (flags.demo) progArgs.push("--demo");
  if (flags.magpieUrl) progArgs.push("--magpie-url", flags.magpieUrl);

  const pathParts = [
    path.dirname(process.execPath),
    path.join(os.homedir(), ".local", "bin"),
    path.join(os.homedir(), ".cargo", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
  const servicePath = [...new Set(pathParts.filter(Boolean))].join(":");

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${progArgs.map((a) => `    <string>${xmlEscape(a)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xmlEscape(servicePath)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logPath)}</string>
</dict>
</plist>
`;

  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid != null) {
    spawnSync("launchctl", ["bootout", `gui/${uid}`, plistPath], { encoding: "utf8" });
  }
  spawnSync("launchctl", ["unload", plistPath], { encoding: "utf8" });

  const released = await waitForPortRelease(flags.host, flags.port);
  if (!released) {
    console.error(`Port ${flags.host}:${flags.port} is already occupied by another process.`);
    console.error(`Stop the existing process (check with \`lsof -iTCP:${flags.port} -sTCP:LISTEN\`) before installing LaunchAgent.`);
    process.exit(1);
  }

  const tmpPlist = path.join(agentsDir, `.${LAUNCH_LABEL}.plist.tmp`);
  fs.writeFileSync(tmpPlist, plist);
  fs.renameSync(tmpPlist, plistPath);

  let started = false;
  let lastErr = "";
  if (uid != null) {
    const boot = spawnSync("launchctl", ["bootstrap", `gui/${uid}`, plistPath], { encoding: "utf8" });
    if (boot.status === 0) {
      started = true;
    } else {
      lastErr = (boot.stderr || boot.stdout || "").trim();
      const load = spawnSync("launchctl", ["load", "-w", plistPath], { encoding: "utf8" });
      if (load.status === 0) started = true;
      else lastErr = (load.stderr || load.stdout || lastErr).trim();
    }
  } else {
    const load = spawnSync("launchctl", ["load", "-w", plistPath], { encoding: "utf8" });
    if (load.status === 0) started = true;
    else lastErr = (load.stderr || load.stdout || "").trim();
  }

  if (!started) {
    console.error(`Failed to load LaunchAgent (${LAUNCH_LABEL}): ${lastErr || "launchctl returned non-zero"}`);
    process.exit(1);
  }

  let healthVersion = "";
  for (let i = 0; i < 10; i += 1) {
    try {
      const res = await fetch(`http://${flags.host}:${flags.port}/api/status`);
      if (res.ok) {
        const body = await res.json();
        healthVersion = body.version || "";
        break;
      }
    } catch { /* wait for startup */ }
    await delay(200);
  }

  console.log(`Installed & started LaunchAgent: ${plistPath}`);
  console.log(`Bridge URL: http://${flags.host}:${flags.port}${healthVersion ? ` (v${healthVersion} ready)` : ""}`);
  console.log(`Logs:       ${logPath}`);
}

function cmdUninstallService() {
  if (process.platform !== "darwin") {
    console.error("uninstall-service is currently for macOS LaunchAgents only.");
    process.exit(1);
  }
  const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", `${LAUNCH_LABEL}.plist`);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid != null) spawnSync("launchctl", ["bootout", `gui/${uid}`, plistPath], { encoding: "utf8" });
  spawnSync("launchctl", ["unload", plistPath], { encoding: "utf8" });
  if (fs.existsSync(plistPath)) fs.unlinkSync(plistPath);
  console.log(`Removed LaunchAgent: ${plistPath}`);
}

async function cmdInstallPlugin() {
  const srcDir = path.join(ROOT_DIR, "alma-plugin");
  const pluginsRoot = process.env.ALMA_PLUGINS_DIR || path.join(os.homedir(), ".config", "alma", "plugins");
  const destDir = path.join(pluginsRoot, "alma-magpie-status");
  fs.mkdirSync(destDir, { recursive: true });
  for (const name of PLUGIN_FILES) {
    const src = name.endsWith(".swift") ? path.join(ROOT_DIR, "native", name) : path.join(srcDir, name);
    const dst = path.join(destDir, name);
    const tmp = path.join(destDir, `.${name}.tmp`);
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dst);
  }
  if (process.platform === "darwin") {
    try {
      const { buildMenuPicker } = await import("../alma-plugin/menu-picker.mjs");
      await buildMenuPicker();
    } catch (error) {
      console.warn(`Menu prebuild skipped; opening the menu will retry. ${error.message}`);
    }
    try {
      const { buildFloatingPanel } = await import("../alma-plugin/floating-panel.mjs");
      await buildFloatingPanel();
    } catch (error) {
      console.warn(`Floating window prebuild skipped; opening the floating window will retry. ${error.message}`);
    }
  }
  console.log(`Installed Alma StatusBar plugin to: ${destDir}`);
  console.log("Refresh in Alma Settings > Plugins, or restart Alma to load the updated entry.");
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

function expectedMenuPickerBuilt() {
  try {
    const src = fs.readFileSync(path.join(ROOT_DIR, "native", "MenuPicker.swift"));
    const digest = crypto.createHash("sha256").update(src).update(process.arch).digest("hex").slice(0, 16);
    const bin = path.join(os.homedir(), "Library", "Caches", "org.alma-magpie.MenuPicker", digest, "MagpieMenu");
    return { exists: fs.existsSync(bin), bin };
  } catch {
    return { exists: false, bin: "" };
  }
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

  // 1. Node version
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  push("Node.js", nodeMajor >= 20 ? "ok" : "fail", `${process.version} (${process.execPath})`);

  // 2. Swift compiler
  if (process.platform === "darwin") {
    const swift = spawnSync("xcrun", ["--find", "swiftc"], { encoding: "utf8" });
    push("Xcode CLT (swiftc)", swift.status === 0 ? "ok" : "warn", swift.status === 0 ? swift.stdout.trim() : "missing (run `xcode-select --install`)");
  }

  // 3. Routing mod
  const { modDir } = resolveModLocation(flags.modDir);
  const modMain = path.join(modDir, "main.js");
  const hasMod = fs.existsSync(modMain);
  let modVer = "";
  try { modVer = fs.readFileSync(path.join(modDir, "VERSION"), "utf8").trim(); } catch { /* optional */ }
  push("Herdr routing mod", hasMod ? "ok" : "fail", hasMod ? `${modDir}${modVer ? ` (${modVer})` : ""}` : `missing main.js in ${modDir}`);

  // 4. Magpie CLI & Gateway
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

  // 5. Bridge service & LaunchAgent
  const bridgeUrl = `http://${flags.host}:${flags.port}`;
  try {
    const res = await fetch(`${bridgeUrl}/api/status`, { signal: AbortSignal.timeout(2000) });
    const data = await res.json();
    const matchVer = !data.version || data.version === pkgVersion;
    push(
      "Bridge HTTP",
      res.ok && data.ok ? (matchVer ? "ok" : "warn") : "fail",
      `${bridgeUrl} (version=${data.version || "unknown"}, expected=${pkgVersion}, bootId=${data.bootId ? data.bootId.slice(0, 8) : "none"})`
    );
  } catch (err) {
    push("Bridge HTTP", "warn", `${bridgeUrl} unreachable (${err.message})`);
  }

  if (process.platform === "darwin") {
    const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", `${LAUNCH_LABEL}.plist`);
    const plistOk = fs.existsSync(plistPath);
    const ctl = spawnSync("launchctl", ["list", LAUNCH_LABEL], { encoding: "utf8" });
    push(
      "LaunchAgent",
      plistOk && ctl.status === 0 ? "ok" : "warn",
      plistOk ? (ctl.status === 0 ? `${LAUNCH_LABEL} loaded` : `${plistPath} exists but not loaded`) : `not installed (${plistPath})`
    );
  }

  // 6. Alma Plugin & Alma CLI
  const pluginsRoot = process.env.ALMA_PLUGINS_DIR || path.join(os.homedir(), ".config", "alma", "plugins");
  const pluginDir = path.join(pluginsRoot, "alma-magpie-status");
  const missingFiles = PLUGIN_FILES.filter((f) => !fs.existsSync(path.join(pluginDir, f)));
  let installedVer = "";
  try { installedVer = JSON.parse(fs.readFileSync(path.join(pluginDir, "manifest.json"), "utf8")).version || ""; } catch { /* missing */ }
  const pluginOk = missingFiles.length === 0 && installedVer === pkgVersion;
  push(
    "Alma Plugin",
    pluginOk ? "ok" : "warn",
    missingFiles.length
      ? `incomplete in ${pluginDir} (missing: ${missingFiles.join(", ")})`
      : `${pluginDir} (installed=${installedVer}, repo=${pkgVersion})`
  );

  if (process.platform === "darwin") {
    const menuCache = expectedMenuPickerBuilt();
    const panelCache = latestFloatingAppBuilt();
    push("MenuPicker cache", menuCache.exists ? "ok" : "warn", menuCache.exists ? menuCache.bin : "not prebuilt (will compile on first menu click)");
    push("FloatingPanel cache", panelCache.exists ? "ok" : "warn", panelCache.exists ? `${panelCache.bin} (${panelCache.count} build)` : "not prebuilt (will compile on first floating click)");
  }

  const almaBin = findAlmaBinary();
  push("Alma CLI", almaBin ? "ok" : "warn", almaBin || "not found in standard paths (Browser dock fallback still works manually)");

  const hasFail = checks.some((c) => c.status === "fail");
  if (flags.json) {
    console.log(JSON.stringify({ ok: !hasFail, version: pkgVersion, checks }, null, 2));
  } else {
    console.log(`alma-magpie doctor (repo v${pkgVersion})\n`);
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
else if (cmd === "uninstall-service") cmdUninstallService();
else if (cmd === "install-plugin") await cmdInstallPlugin();
else {
  console.error(`Unknown subcommand: ${cmd}`);
  printHelp();
  process.exit(1);
}
