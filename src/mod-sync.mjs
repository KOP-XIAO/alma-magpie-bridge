import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export function computeFileSha256(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex").toLowerCase();
}

export function parseSha256File(text) {
  const token = String(text || "").trim().split(/\s+/)[0] || "";
  return /^[0-9a-f]{64}$/i.test(token) ? token.toLowerCase() : "";
}

function copyTreeRec(srcDir, destDir, deferMain) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeRec(src, dst, false);
    } else if (entry.isFile()) {
      if (entry.name === "config.json" && fs.existsSync(dst)) continue;
      if (deferMain && entry.name === "main.js") continue;
      const tmp = path.join(destDir, `.${entry.name}.tmp`);
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dst);
    }
  }
}

export function copyTreePreservingConfig(srcDir, destDir) {
  const mainSrc = path.join(srcDir, "main.js");
  const hasMain = fs.existsSync(mainSrc);
  copyTreeRec(srcDir, destDir, hasMain);
  for (const entry of fs.readdirSync(destDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js") || entry.name === "main.js") continue;
    if (!fs.existsSync(path.join(srcDir, entry.name))) {
      try { fs.rmSync(path.join(destDir, entry.name), { force: true }); } catch { /* ignore */ }
    }
  }
  if (hasMain) {
    const dstMain = path.join(destDir, "main.js");
    const tmpMain = path.join(destDir, ".main.js.tmp");
    fs.copyFileSync(mainSrc, tmpMain);
    fs.renameSync(tmpMain, dstMain);
  }
}

export async function syncRoutingMod({
  repo = "dorokuma/herdr-magpie",
  ref = "latest",
  dest = "",
  requireChecksum = false,
  execFileFn = execFileAsync,
} = {}) {
  if (!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(String(repo || ""))) {
    throw new Error(`Invalid --repo value: ${repo}`);
  }
  const rawRef = String(ref || "latest").trim();
  if (!rawRef || /[\s\0]/.test(rawRef)) {
    throw new Error(`Invalid --ref value: ${ref}`);
  }

  const xdg = process.env.XDG_CONFIG_HOME;
  const defaultRoot = process.env.HERDR_APP_HOME
    ? path.resolve(process.env.HERDR_APP_HOME)
    : (xdg && path.isAbsolute(xdg) ? path.join(xdg, "herdr-app") : path.join(os.homedir(), ".config", "herdr-app"));
  const destDir = dest ? path.resolve(dest) : path.join(defaultRoot, "mods", "routing");

  const fetchWithRetry = async (url, outFile, timeoutMs) => {
    const secs = String(Math.max(5, Math.ceil(timeoutMs / 1000)));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await execFileFn("curl", ["-fsSL", "--max-time", secs, "-o", outFile, url], { timeout: timeoutMs + 5000 });
        return;
      } catch (err) {
        if (attempt === 1) throw err;
        await delay(500);
      }
    }
  };

  let releaseVer = "";
  let effectiveRef = rawRef;
  if (rawRef === "latest") {
    try {
      const latestRes = await execFileFn(
        "curl",
        [
          "-fsSLI",
          "--max-time",
          "10",
          "-o",
          process.platform === "win32" ? "NUL" : "/dev/null",
          "-w",
          "%{url_effective}",
          `https://github.com/${repo}/releases/latest`,
        ],
        { timeout: 15000 }
      );
      const match = /\/releases\/tag\/v?(\d+\.\d+\.\d+)\s*$/.exec(String(latestRes?.stdout || ""));
      if (match) releaseVer = match[1];
    } catch {
      // Fall back below unless checksum verification is required
    }
    if (!releaseVer) {
      if (requireChecksum) {
        throw new Error(`Could not resolve latest GitHub release tag for ${repo}.`);
      }
      effectiveRef = "main";
    }
  } else {
    const sem = /^v?(\d+\.\d+\.\d+)$/.exec(rawRef);
    if (sem) releaseVer = sem[1];
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-sync-"));
  const tgz = path.join(tmpRoot, "archive.tar.gz");
  const shaFile = path.join(tmpRoot, "archive.tar.gz.sha256");
  try {
    let downloaded = false;
    let verified = false;

    if (releaseVer) {
      const releaseUrl = `https://github.com/${repo}/releases/download/v${releaseVer}/herdr-magpie-${releaseVer}.tar.gz`;
      const shaUrl = `${releaseUrl}.sha256`;
      let tgzOk = false;
      let shaOk = false;
      try {
        await fetchWithRetry(releaseUrl, tgz, 30_000);
        tgzOk = fs.existsSync(tgz);
      } catch {
        tgzOk = false;
      }
      if (tgzOk) {
        try {
          await fetchWithRetry(shaUrl, shaFile, 15_000);
          shaOk = fs.existsSync(shaFile);
        } catch {
          shaOk = false;
        }
      }
      if (tgzOk && shaOk) {
        const want = parseSha256File(fs.readFileSync(shaFile, "utf8"));
        const got = computeFileSha256(tgz);
        if (!want || want !== got) {
          throw new Error(`Checksum mismatch for herdr-magpie-${releaseVer}.tar.gz`);
        }
        downloaded = true;
        verified = true;
      } else if (requireChecksum) {
        throw new Error(`Failed to download verified release assets for ${repo}@v${releaseVer}.`);
      } else {
        try { fs.rmSync(tgz, { force: true }); } catch { /* ignore */ }
      }
    } else if (requireChecksum) {
      throw new Error(`Verified checksum sync requires a release version tag; got "${rawRef}".`);
    }

    if (!downloaded && !requireChecksum) {
      const refEnc = encodeURIComponent(effectiveRef);
      const candidates = releaseVer
        ? [
            `https://github.com/${repo}/archive/refs/tags/v${encodeURIComponent(releaseVer)}.tar.gz`,
            `https://github.com/${repo}/archive/refs/tags/${encodeURIComponent(releaseVer)}.tar.gz`,
            `https://github.com/${repo}/archive/refs/heads/${refEnc}.tar.gz`,
          ]
        : [
            `https://github.com/${repo}/archive/refs/heads/${refEnc}.tar.gz`,
            `https://github.com/${repo}/archive/refs/tags/${refEnc}.tar.gz`,
          ];
      for (const url of [...new Set(candidates)]) {
        try {
          await execFileFn("curl", ["-fsSL", "--max-time", "30", "-o", tgz, url], { timeout: 35000 });
          if (fs.existsSync(tgz)) {
            downloaded = true;
            break;
          }
        } catch { /* try next ref candidate */ }
      }
    }

    if (!downloaded) {
      throw new Error(`Failed to download herdr-magpie from ${repo} (${effectiveRef}).`);
    }

    const extractDir = path.join(tmpRoot, "out");
    fs.mkdirSync(extractDir, { recursive: true });
    await execFileFn("tar", ["-xzf", tgz, "-C", extractDir], { timeout: 30000 });

    let routingSrc = "";
    if (fs.existsSync(path.join(extractDir, "mods", "routing", "main.js"))) {
      routingSrc = path.join(extractDir, "mods", "routing");
    } else {
      const topDirs = fs.readdirSync(extractDir).filter((n) => fs.statSync(path.join(extractDir, n)).isDirectory());
      if (topDirs.length && fs.existsSync(path.join(extractDir, topDirs[0], "mods", "routing", "main.js"))) {
        routingSrc = path.join(extractDir, topDirs[0], "mods", "routing");
      }
    }
    if (!routingSrc) {
      throw new Error(`Archive from ${repo}@${releaseVer ? `v${releaseVer}` : effectiveRef} does not contain mods/routing/main.js.`);
    }

    const versionSrc = path.join(routingSrc, "VERSION");
    if (releaseVer && !fs.existsSync(versionSrc)) {
      fs.writeFileSync(versionSrc, `${releaseVer}\n`);
    }

    copyTreePreservingConfig(routingSrc, destDir);
    let version = "";
    try { version = fs.readFileSync(path.join(destDir, "VERSION"), "utf8").trim(); } catch { /* optional */ }
    return {
      repo,
      ref: releaseVer ? `v${releaseVer}` : effectiveRef,
      destDir,
      version,
      verified,
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}
