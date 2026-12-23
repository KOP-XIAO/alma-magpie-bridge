import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
const { resolveModLocation } = await (async () => {
  const target = new URL("./host-guard.mjs", import.meta.url);
  let mtime = "0";
  try { mtime = String(Math.round(fs.statSync(target).mtimeMs)); } catch { /* ignore */ }
  return import(`${target.href}?v=${encodeURIComponent(mtime)}`);
})();

const execFileAsync = promisify(execFile);

export const LAUNCH_LABEL = "com.alma-magpie.bridge";

function xmlEscape(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function xmlUnescape(s) {
  return String(s ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function isAlmaRuntimePath(binPath) {
  const s = String(binPath || "");
  if (!s) return true;
  if (s.includes("Alma.app/Contents/")) return true;
  try {
    return fs.realpathSync(s).includes("Alma.app/Contents/");
  } catch {
    return false;
  }
}

async function isAlmaRuntimePathAsync(binPath) {
  const s = String(binPath || "");
  if (!s) return true;
  if (s.includes("Alma.app/Contents/")) return true;
  try {
    return (await fs.promises.realpath(s)).includes("Alma.app/Contents/");
  } catch {
    return false;
  }
}

function collectBaseNodeCandidates() {
  const home = os.homedir();
  const candidates = [];
  if (process.env.ALMA_MAGPIE_NODE) candidates.push(process.env.ALMA_MAGPIE_NODE);
  if (path.basename(process.execPath) === "node" && !isAlmaRuntimePath(process.execPath)) {
    candidates.push(process.execPath);
  }
  candidates.push(
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    path.join(home, ".volta", "bin", "node"),
    path.join(home, ".asdf", "shims", "node"),
    path.join(home, ".local", "share", "fnm", "aliases", "default", "bin", "node"),
    path.join(home, ".nvm", "current", "bin", "node")
  );
  return candidates;
}

function supportsNode20(binPath) {
  try {
    fs.accessSync(binPath, fs.constants.X_OK);
    if (isAlmaRuntimePath(binPath)) return false;
    const probe = spawnSync(binPath, ["-p", "process.versions.node"], { encoding: "utf8", timeout: 3000 });
    if (probe.status !== 0) return false;
    const major = Number(String(probe.stdout || "").trim().split(".")[0]);
    return Number.isFinite(major) && major >= 20;
  } catch {
    return false;
  }
}

async function supportsNode20Async(binPath) {
  try {
    await fs.promises.access(binPath, fs.constants.X_OK);
    if (await isAlmaRuntimePathAsync(binPath)) return false;
    const { stdout } = await execFileAsync(binPath, ["-p", "process.versions.node"], { encoding: "utf8", timeout: 3000 });
    const major = Number(String(stdout || "").trim().split(".")[0]);
    return Number.isFinite(major) && major >= 20;
  } catch {
    return false;
  }
}

/**
 * Resolve a standalone Node.js (>= 20) executable outside Alma.app's bundled runtime.
 */
export function resolveNodeBinary() {
  const candidates = collectBaseNodeCandidates();
  const which = spawnSync("which", ["-a", "node"], { encoding: "utf8", timeout: 2000 });
  if (which.status === 0 && which.stdout) {
    for (const line of which.stdout.split(/\r?\n/)) {
      const p = line.trim();
      if (p) candidates.push(p);
    }
  }
  for (const bin of [...new Set(candidates.filter(Boolean))]) {
    if (supportsNode20(bin)) return bin;
  }
  throw new Error("Could not find a system Node.js (>= 20) binary outside Alma.app. Set ALMA_MAGPIE_NODE or install Node via Homebrew.");
}

/**
 * Asynchronously resolve a standalone Node.js (>= 20) executable outside Alma.app's bundled runtime.
 */
export async function resolveNodeBinaryAsync() {
  const candidates = collectBaseNodeCandidates();
  try {
    const { stdout } = await execFileAsync("which", ["-a", "node"], { encoding: "utf8", timeout: 2000 });
    for (const line of String(stdout || "").split(/\r?\n/)) {
      const p = line.trim();
      if (p) candidates.push(p);
    }
  } catch { /* ignore `which` lookup failure */ }
  for (const bin of [...new Set(candidates.filter(Boolean))]) {
    if (await supportsNode20Async(bin)) return bin;
  }
  throw new Error("Could not find a system Node.js (>= 20) binary outside Alma.app. Set ALMA_MAGPIE_NODE or install Node via Homebrew.");
}

function parseProgramArgsFromPlist(xml) {
  const block = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml);
  if (!block) return [];
  return [...block[1].matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => xmlUnescape(m[1]));
}

export function getLaunchAgentPaths() {
  return {
    plistPath: path.join(os.homedir(), "Library", "LaunchAgents", `${LAUNCH_LABEL}.plist`),
    logPath: path.join(os.homedir(), "Library", "Logs", "alma-magpie-bridge.log"),
  };
}

export function getLaunchAgentInfo() {
  const { plistPath, logPath } = getLaunchAgentPaths();
  const installed = process.platform === "darwin" && fs.existsSync(plistPath);
  let programArgs = [];
  if (installed) {
    try {
      programArgs = parseProgramArgsFromPlist(fs.readFileSync(plistPath, "utf8"));
    } catch { /* ignore unreadable plist */ }
  }
  let loaded = false;
  if (process.platform === "darwin" && installed) {
    const ctl = spawnSync("launchctl", ["list", LAUNCH_LABEL], { encoding: "utf8", timeout: 2000 });
    loaded = ctl.status === 0;
  }
  return {
    label: LAUNCH_LABEL,
    plistPath,
    logPath,
    installed,
    loaded,
    programArgs,
    scriptPath: programArgs[1] || "",
  };
}

export async function getLaunchAgentInfoAsync() {
  const { plistPath, logPath } = getLaunchAgentPaths();
  let installed = false;
  if (process.platform === "darwin") {
    try {
      await fs.promises.access(plistPath, fs.constants.F_OK);
      installed = true;
    } catch {
      installed = false;
    }
  }
  let programArgs = [];
  if (installed) {
    try {
      programArgs = parseProgramArgsFromPlist(await fs.promises.readFile(plistPath, "utf8"));
    } catch { /* ignore unreadable plist */ }
  }
  let loaded = false;
  if (process.platform === "darwin" && installed) {
    try {
      await execFileAsync("launchctl", ["list", LAUNCH_LABEL], { encoding: "utf8", timeout: 2000 });
      loaded = true;
    } catch {
      loaded = false;
    }
  }
  return {
    label: LAUNCH_LABEL,
    plistPath,
    logPath,
    installed,
    loaded,
    programArgs,
    scriptPath: programArgs[1] || "",
  };
}

export function isTcpPortListening(host, port) {
  const cleanHost = String(host || "127.0.0.1").trim().replace(/^\[|\]$/g, "") || "127.0.0.1";
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: cleanHost, port });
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

export async function waitForPortRelease(host, port, attempts = 12) {
  for (let i = 0; i < attempts; i += 1) {
    if (!(await isTcpPortListening(host, port))) return true;
    await delay(100);
  }
  return !(await isTcpPortListening(host, port));
}

export async function installLaunchAgent({
  rootDir,
  port = 3426,
  host = "127.0.0.1",
  modDir: rawModDir = "",
  demo = false,
  magpieUrl = "",
  linkCli = false,
} = {}) {
  if (process.platform !== "darwin") {
    throw new Error("install-service is currently for macOS LaunchAgents only.");
  }
  const { modDir } = resolveModLocation(rawModDir);
  if (!fs.existsSync(path.join(modDir, "main.js"))) {
    throw new Error(`Could not find mods/routing/main.js in: ${modDir}. Sync herdr-magpie first.`);
  }

  const nodeBin = await resolveNodeBinaryAsync();
  const selfBin = fs.realpathSync(path.join(rootDir, "bin", "alma-magpie.mjs"));
  const { plistPath, logPath } = getLaunchAgentPaths();
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.mkdirSync(path.dirname(logPath), { recursive: true });

  const cleanHost = String(host || "127.0.0.1").trim().replace(/^\[|\]$/g, "") || "127.0.0.1";
  const progArgs = [nodeBin, selfBin, "start", "--port", String(port), "--mod-dir", modDir];
  if (cleanHost !== "127.0.0.1") progArgs.push("--host", cleanHost);
  if (demo) progArgs.push("--demo");
  if (magpieUrl) progArgs.push("--magpie-url", magpieUrl);

  const pathParts = [
    path.dirname(nodeBin),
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
    await execFileAsync("launchctl", ["bootout", `gui/${uid}`, plistPath]).catch(() => {});
  }
  await execFileAsync("launchctl", ["unload", plistPath]).catch(() => {});

  const released = await waitForPortRelease(host, port);
  if (!released) {
    throw new Error(
      `Port ${host}:${port} is already occupied by another process. Stop it (\`lsof -iTCP:${port} -sTCP:LISTEN\`) before installing LaunchAgent.`
    );
  }

  const tmpPlist = path.join(path.dirname(plistPath), `.${LAUNCH_LABEL}.plist.tmp`);
  fs.writeFileSync(tmpPlist, plist);
  fs.renameSync(tmpPlist, plistPath);

  let started = false;
  let lastErr = "";
  if (uid != null) {
    try {
      await execFileAsync("launchctl", ["bootstrap", `gui/${uid}`, plistPath]);
      started = true;
    } catch (err) {
      lastErr = (err.stderr || err.stdout || err.message || "").trim();
    }
  }
  if (!started) {
    try {
      await execFileAsync("launchctl", ["load", "-w", plistPath]);
      started = true;
    } catch (err) {
      lastErr = (err.stderr || err.stdout || err.message || lastErr).trim();
    }
  }
  if (!started) {
    throw new Error(`Failed to load LaunchAgent (${LAUNCH_LABEL}): ${lastErr || "launchctl returned non-zero"}`);
  }

  if (linkCli) {
    try {
      fs.chmodSync(selfBin, 0o755);
      const binDir = path.join(os.homedir(), ".local", "bin");
      fs.mkdirSync(binDir, { recursive: true });
      const cliLink = path.join(binDir, "alma-magpie");
      try { fs.unlinkSync(cliLink); } catch { /* ignore */ }
      fs.symlinkSync(selfBin, cliLink);
    } catch { /* non-fatal CLI symlink failure inside plugin */ }
  }

  let healthVersion = "";
  for (let i = 0; i < 10; i += 1) {
    try {
      const res = await fetch(`http://${host}:${port}/api/status`);
      if (res.ok) {
        const body = await res.json();
        healthVersion = body.version || "";
        break;
      }
    } catch { /* wait for startup */ }
    await delay(200);
  }

  return {
    plistPath,
    logPath,
    url: `http://${host}:${port}`,
    healthVersion,
    nodeBin,
    scriptPath: selfBin,
  };
}

export async function uninstallLaunchAgent() {
  if (process.platform !== "darwin") {
    throw new Error("uninstall-service is currently for macOS LaunchAgents only.");
  }
  const { plistPath } = getLaunchAgentPaths();
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid != null) {
    await execFileAsync("launchctl", ["bootout", `gui/${uid}`, plistPath]).catch(() => {});
  }
  await execFileAsync("launchctl", ["unload", plistPath]).catch(() => {});
  let removed = false;
  if (fs.existsSync(plistPath)) {
    fs.unlinkSync(plistPath);
    removed = true;
  }
  return { plistPath, removed };
}

export async function restartLaunchAgent() {
  if (process.platform !== "darwin") {
    throw new Error("LaunchAgent restart requires macOS.");
  }
  const { plistPath } = getLaunchAgentPaths();
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid != null) {
    try {
      await execFileAsync("launchctl", ["kickstart", "-k", `gui/${uid}/${LAUNCH_LABEL}`], { timeout: 5000 });
      return;
    } catch {
      await execFileAsync("launchctl", ["bootstrap", `gui/${uid}`, plistPath], { timeout: 5000 });
      return;
    }
  }
  await execFileAsync("launchctl", ["load", "-w", plistPath], { timeout: 5000 });
}
