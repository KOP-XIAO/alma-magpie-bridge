import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
const SWIFT_SOURCE = join(PLUGIN_DIR, "..", "native", "ActionPopover.swift");
const DEFAULT_ALMA_API_URL = "http://127.0.0.1:23001";
const BINARY_NAME = "MagpiePopover";
const HEX_DIR_RE = /^[0-9a-f]{16}$/;

export function defaultPopoverCacheDir() {
  return join(homedir(), "Library", "Caches", "org.alma-magpie.ActionPopover");
}

const pendingBuilds = new Map();
const resolvedBinCache = new Map();
const themeCache = new Map();
const pendingThemeFetches = new Map();
const THEME_CACHE_TTL_MS = 60_000;
const THEME_STALE_MS = 5_000;

export function clearActionPopoverCaches() {
  resolvedBinCache.clear();
  themeCache.clear();
  pendingThemeFetches.clear();
}

export function computePopoverDigest(sourcePath = SWIFT_SOURCE) {
  const source = readFileSync(sourcePath, "utf8");
  return createHash("sha256")
    .update(source)
    .update(`\narch=${process.arch}`)
    .digest("hex")
    .slice(0, 16);
}

export function expectedActionPopoverBuilt(cacheDir = defaultPopoverCacheDir(), sourcePath = SWIFT_SOURCE) {
  const digest = computePopoverDigest(sourcePath);
  const dir = join(cacheDir, digest);
  const bin = join(dir, BINARY_NAME);
  return {
    digest,
    dir,
    bin,
    exists: existsSync(bin),
  };
}

function pruneOldPopoverBuilds(cacheDir, keepDigest) {
  try {
    for (const entry of readdirSync(cacheDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name === keepDigest) continue;
      if (!HEX_DIR_RE.test(entry.name)) continue;
      rmSync(join(cacheDir, entry.name), { recursive: true, force: true });
    }
  } catch {
    // Best-effort pruning; ignore transient FS errors
  }
}

export async function buildActionPopover(cacheDir = defaultPopoverCacheDir()) {
  if (process.platform !== "darwin") {
    throw new Error("ActionPopover native helper is only supported on macOS");
  }
  if (!existsSync(SWIFT_SOURCE)) {
    throw new Error(`Missing Swift source: ${SWIFT_SOURCE}`);
  }

  let sourceMtimeMs = 0;
  try {
    sourceMtimeMs = Math.round(statSync(SWIFT_SOURCE).mtimeMs);
  } catch {
    sourceMtimeMs = 0;
  }
  const cachedBin = resolvedBinCache.get(cacheDir);
  if (cachedBin && cachedBin.mtimeMs === sourceMtimeMs && existsSync(cachedBin.bin)) {
    return cachedBin.bin;
  }

  const { digest, dir, bin, exists } = expectedActionPopoverBuilt(cacheDir, SWIFT_SOURCE);
  if (exists) {
    resolvedBinCache.set(cacheDir, { mtimeMs: sourceMtimeMs, bin });
    return bin;
  }

  const buildKey = `${cacheDir}:${digest}`;
  const inFlight = pendingBuilds.get(buildKey);
  if (inFlight) {
    return inFlight;
  }

  const promise = (async () => {
    mkdirSync(dir, { recursive: true });
    const tmpBin = join(dir, `${BINARY_NAME}.${process.pid}.tmp`);
    try {
      await execFileAsync(
        "xcrun",
        ["--sdk", "macosx", "swiftc", "-O", "-o", tmpBin, SWIFT_SOURCE],
        { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }
      );
      chmodSync(tmpBin, 0o755);
      renameSync(tmpBin, bin);
      pruneOldPopoverBuilds(cacheDir, digest);
      resolvedBinCache.set(cacheDir, { mtimeMs: sourceMtimeMs, bin });
      return bin;
    } catch (error) {
      try {
        rmSync(tmpBin, { force: true });
      } catch {
        // Ignore cleanup failure
      }
      throw new Error(`Failed to compile ActionPopover: ${error?.stderr || error?.message || error}`);
    } finally {
      pendingBuilds.delete(buildKey);
    }
  })();

  pendingBuilds.set(buildKey, promise);
  return promise;
}

function pickCssToken(obj, keys) {
  if (!obj || typeof obj !== "object") return undefined;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function extractThemeColors(themesData, appearance) {
  if (!themesData || typeof themesData !== "object") return undefined;
  const list = Array.isArray(themesData)
    ? themesData
    : Array.isArray(themesData.themes)
      ? themesData.themes
      : [];
  const currentId = themesData.currentThemeId ?? themesData.activeThemeId ?? null;
  if (!currentId || list.length === 0) return undefined;

  const active = list.find((t) => t && (t.id === currentId || t.name === currentId));
  if (!active || typeof active !== "object") return undefined;

  const resolvedMode =
    appearance === "light" || appearance === "dark"
      ? appearance
      : active.type === "light" || active.type === "dark"
        ? active.type
        : null;
  const pickModeOrFlat = (group) => {
    if (!group || typeof group !== "object") return undefined;
    if (resolvedMode && group[resolvedMode] && typeof group[resolvedMode] === "object") {
      return group[resolvedMode];
    }
    if (!group.light && !group.dark) {
      return group;
    }
    return undefined;
  };
  const tokenSource =
    pickModeOrFlat(active.colors) ||
    pickModeOrFlat(active.tokens) ||
    (active.cssVariables && typeof active.cssVariables === "object" && active.cssVariables) ||
    active;

  const colors = {
    background: pickCssToken(tokenSource, ["--popover", "popover", "--background", "background"]),
    border: pickCssToken(tokenSource, ["--border", "border"]),
    foreground: pickCssToken(tokenSource, ["--popover-foreground", "popoverForeground", "--foreground", "foreground"]),
    muted: pickCssToken(tokenSource, ["--muted-foreground", "mutedForeground"]),
    primary: pickCssToken(tokenSource, ["--primary", "primary"]),
  };

  const defined = Object.fromEntries(Object.entries(colors).filter(([, v]) => Boolean(v)));
  return Object.keys(defined).length > 0 ? defined : undefined;
}

export async function resolveAlmaPopoverTheme(almaApiUrl = DEFAULT_ALMA_API_URL) {
  const base = (almaApiUrl || DEFAULT_ALMA_API_URL).replace(/\/+$/, "");
  const fallbackTheme = { appearance: "system", fontSize: 13 };

  const [settingsRes, themesRes] = await Promise.all([
    fetch(`${base}/api/settings`, { signal: AbortSignal.timeout(300) })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null),
    fetch(`${base}/api/plugin-themes`, { signal: AbortSignal.timeout(300) })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null),
  ]);

  const rawAppearance = settingsRes?.general?.theme;
  const appearance =
    rawAppearance === "dark" || rawAppearance === "light" || rawAppearance === "system"
      ? rawAppearance
      : fallbackTheme.appearance;

  const rawFont = Number(settingsRes?.ui?.fontSize);
  const fontSize = Number.isFinite(rawFont) && rawFont >= 10 && rawFont <= 20 ? rawFont : fallbackTheme.fontSize;

  const colors = extractThemeColors(themesRes, appearance);
  return colors ? { appearance, fontSize, colors } : { appearance, fontSize };
}

function refreshCachedTheme(base, resolveFn = resolveAlmaPopoverTheme) {
  const existing = pendingThemeFetches.get(base);
  if (existing) return existing;
  const job = (async () => {
    const theme = await resolveFn(base);
    themeCache.set(base, { theme, fetchedAt: Date.now() });
    return theme;
  })().finally(() => {
    if (pendingThemeFetches.get(base) === job) {
      pendingThemeFetches.delete(base);
    }
  });
  pendingThemeFetches.set(base, job);
  return job;
}

export async function getCachedAlmaPopoverTheme(
  almaApiUrl = DEFAULT_ALMA_API_URL,
  { forceRefresh = false, resolveFn = resolveAlmaPopoverTheme } = {}
) {
  const base = (almaApiUrl || DEFAULT_ALMA_API_URL).replace(/\/+$/, "");
  if (!forceRefresh) {
    const entry = themeCache.get(base);
    if (entry) {
      const age = Date.now() - entry.fetchedAt;
      if (age < THEME_CACHE_TTL_MS) {
        if (age >= THEME_STALE_MS && !pendingThemeFetches.has(base)) {
          refreshCachedTheme(base, resolveFn).catch(() => {});
        }
        return entry.theme;
      }
    }
  }
  return refreshCachedTheme(base, resolveFn);
}

export async function warmAlmaPopoverTheme(almaApiUrl = DEFAULT_ALMA_API_URL) {
  return getCachedAlmaPopoverTheme(almaApiUrl, { forceRefresh: true });
}

function runPopoverBinary(binPath, payload, { signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }

    const child = spawn(binPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const cleanupSignal = () => {
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore kill error
      }
      resolve(null);
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      if (signal?.aborted) {
        resolve(null);
        return;
      }
      if (code !== 0) {
        reject(new Error(`ActionPopover exited with code ${code}: ${stderr.trim() || "unknown error"}`));
        return;
      }
      const trimmed = stdout.trim();
      resolve(trimmed.length > 0 ? trimmed : null);
    });

    try {
      child.stdin?.on("error", () => {});
      child.stdin?.end(JSON.stringify(payload));
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanupSignal();
        reject(err);
      }
    }
  });
}

export async function pickActionWithPopover({
  signal,
  items = [],
  almaApiUrl = DEFAULT_ALMA_API_URL,
  fallback,
  buildFn = buildActionPopover,
  themeFn = getCachedAlmaPopoverTheme,
  spawnFn = runPopoverBinary,
} = {}) {
  if (signal?.aborted) return null;

  try {
    if (process.platform !== "darwin") {
      throw new Error("ActionPopover is only supported on macOS");
    }
    const [binPath, theme] = await Promise.all([buildFn(), themeFn(almaApiUrl)]);
    if (signal?.aborted) return null;

    const picked = await spawnFn(binPath, { ...theme, items }, { signal });
    if (signal?.aborted || picked == null) return null;

    const allowedValues = new Set(
      items
        .filter((item) => item && item.kind !== "separator" && typeof item.value === "string")
        .map((item) => item.value)
    );
    return allowedValues.has(picked) ? picked : null;
  } catch (error) {
    if (signal?.aborted) return null;
    if (typeof fallback === "function") {
      return fallback(error);
    }
    throw error;
  }
}
