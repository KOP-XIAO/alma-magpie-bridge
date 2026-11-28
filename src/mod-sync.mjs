import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export function copyTreePreservingConfig(srcDir, destDir) {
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

export async function syncRoutingMod({
  repo = "dorokuma/herdr-magpie",
  ref = "main",
  dest = "",
} = {}) {
  if (!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(String(repo || ""))) {
    throw new Error(`Invalid --repo value: ${repo}`);
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  const defaultRoot = process.env.HERDR_APP_HOME
    ? path.resolve(process.env.HERDR_APP_HOME)
    : (xdg && path.isAbsolute(xdg) ? path.join(xdg, "herdr-app") : path.join(os.homedir(), ".config", "herdr-app"));
  const destDir = dest ? path.resolve(dest) : path.join(defaultRoot, "mods", "routing");

  const refEnc = encodeURIComponent(ref);
  const candidates = [
    `https://github.com/${repo}/archive/refs/heads/${refEnc}.tar.gz`,
    `https://github.com/${repo}/archive/refs/tags/${refEnc}.tar.gz`,
  ];

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-sync-"));
  const tgz = path.join(tmpRoot, "archive.tar.gz");
  try {
    let downloaded = false;
    for (const url of candidates) {
      try {
        await execFileAsync("curl", ["-fsSL", "--max-time", "30", "-o", tgz, url], { timeout: 35000 });
        if (fs.existsSync(tgz)) {
          downloaded = true;
          break;
        }
      } catch { /* try next ref candidate */ }
    }
    if (!downloaded) {
      throw new Error(`Failed to download herdr-magpie from ${repo} (${ref}).`);
    }

    const extractDir = path.join(tmpRoot, "out");
    fs.mkdirSync(extractDir, { recursive: true });
    await execFileAsync("tar", ["-xzf", tgz, "-C", extractDir], { timeout: 30000 });

    const topDirs = fs.readdirSync(extractDir).filter((n) => fs.statSync(path.join(extractDir, n)).isDirectory());
    const routingSrc = topDirs.length ? path.join(extractDir, topDirs[0], "mods", "routing") : "";
    if (!routingSrc || !fs.existsSync(path.join(routingSrc, "main.js"))) {
      throw new Error(`Archive from ${repo}@${ref} does not contain mods/routing/main.js.`);
    }

    copyTreePreservingConfig(routingSrc, destDir);
    let version = "";
    try { version = fs.readFileSync(path.join(destDir, "VERSION"), "utf8").trim(); } catch { /* optional */ }
    return { repo, ref, destDir, version };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}
