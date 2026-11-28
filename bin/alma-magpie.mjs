#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveModLocation } from "../src/host-guard.mjs";
import { createBridgeServer } from "../src/server.mjs";

const SELF_BIN = fs.realpathSync(fileURLToPath(import.meta.url));
const ROOT_DIR = path.dirname(path.dirname(SELF_BIN));
const LAUNCH_LABEL = "com.alma-magpie.bridge";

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
    else if (a === "--help" || a === "-h") flags.help = true;
    else positional.push(a);
  }
  return { cmd: positional[0] || "start", flags };
}

function resolveAlmaBin() {
  const candidates = [
    process.env.ALMA_BIN,
    path.join(os.homedir(), ".local", "bin", "alma"),
    "/opt/homebrew/bin/alma",
    "/usr/local/bin/alma",
  ].filter(Boolean);
  for (const bin of candidates) {
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      return bin;
    } catch (_) { /* continue */ }
  }
  return "alma";
}

function printHelp() {
  console.log(`alma-magpie — Render unmodified herdr-magpie inside macOS Alma

Usage:
  alma-magpie start [--port 3426] [--mod-dir PATH] [--magpie-url URL] [--demo]
  alma-magpie open [--port 3426] [--demo]
  alma-magpie pip [--port 3426] [--demo]
  alma-magpie status [--port 3426]
  alma-magpie sync-mod [--repo dorokuma/herdr-magpie] [--ref main] [--dest PATH]
  alma-magpie install-service [--port 3426] [--mod-dir PATH] [--demo]
  alma-magpie uninstall-service
  alma-magpie install-plugin
`);
}

function runAlma(args) {
  const alma = resolveAlmaBin();
  const r = spawnSync(alma, args, { encoding: "utf8" });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  return r.status ?? 1;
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
  console.log(`Open in Alma Preview: alma iab goto "${url}"`);
  console.log(`Open as PiP float:    alma iab goto "${url}" && alma iab pip show`);

  const shutdown = async () => {
    await bridge.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

function cmdOpen(flags, pip = false) {
  const url = `http://${flags.host}:${flags.port}${flags.demo ? "/?demo=1" : ""}`;
  const rc = runAlma(["iab", "goto", url]);
  if (rc !== 0) {
    console.error("\nHint: Open Alma's Preview panel first (or click Preview in any workspace), then re-run.");
    process.exit(rc);
  }
  if (pip) {
    const pipRc = runAlma(["iab", "pip", "show"]);
    if (pipRc !== 0) process.exit(pipRc);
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

function cmdInstallService(flags) {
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
    <string>${xmlEscape(`${path.join(os.homedir(), ".local", "bin")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`)}</string>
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

  const tmpPlist = path.join(agentsDir, `.${LAUNCH_LABEL}.plist.tmp`);
  fs.writeFileSync(tmpPlist, plist);
  fs.renameSync(tmpPlist, plistPath);

  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid != null) {
    spawnSync("launchctl", ["bootout", `gui/${uid}`, plistPath], { encoding: "utf8" });
    const boot = spawnSync("launchctl", ["bootstrap", `gui/${uid}`, plistPath], { encoding: "utf8" });
    if (boot.status !== 0) {
      spawnSync("launchctl", ["unload", plistPath], { encoding: "utf8" });
      spawnSync("launchctl", ["load", "-w", plistPath], { stdio: "inherit" });
    }
  } else {
    spawnSync("launchctl", ["unload", plistPath], { encoding: "utf8" });
    spawnSync("launchctl", ["load", "-w", plistPath], { stdio: "inherit" });
  }

  console.log(`Installed & started LaunchAgent: ${plistPath}`);
  console.log(`Bridge URL: http://${flags.host}:${flags.port}`);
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

function cmdInstallPlugin() {
  const srcDir = path.join(ROOT_DIR, "alma-plugin");
  const pluginsRoot = path.join(os.homedir(), "Library", "Application Support", "Alma", "plugins");
  const destDir = path.join(pluginsRoot, "alma-magpie-status");
  fs.mkdirSync(destDir, { recursive: true });
  for (const name of ["manifest.json", "main.js"]) {
    const src = path.join(srcDir, name);
    const dst = path.join(destDir, name);
    const tmp = path.join(destDir, `.${name}.tmp`);
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dst);
  }
  console.log(`Installed Alma StatusBar plugin to: ${destDir}`);
  console.log("Restart Alma or click Refresh in Alma Settings > Plugins.");
}

const { cmd, flags } = parseFlags(process.argv.slice(2));
if (flags.help || cmd === "help") {
  printHelp();
  process.exit(0);
}

if (cmd === "start") await cmdStart(flags);
else if (cmd === "open") cmdOpen(flags, false);
else if (cmd === "pip") cmdOpen(flags, true);
else if (cmd === "status") await cmdStatus(flags);
else if (cmd === "sync-mod") await cmdSyncMod(flags);
else if (cmd === "install-service") cmdInstallService(flags);
else if (cmd === "uninstall-service") cmdUninstallService();
else if (cmd === "install-plugin") cmdInstallPlugin();
else {
  console.error(`Unknown subcommand: ${cmd}`);
  printHelp();
  process.exit(1);
}
