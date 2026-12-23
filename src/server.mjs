import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
async function importLocalVersioned(relPath) {
  const target = new URL(relPath, import.meta.url);
  let mtime = "0";
  try { mtime = String(Math.round(fs.statSync(target).mtimeMs)); } catch (_) { /* ignore */ }
  return import(`${target.href}?v=${encodeURIComponent(mtime)}`);
}

const {
  isGatewayAuthCurlFile,
  isLoopbackHostHeader,
  isLoopbackOrigin,
  resolveMagpieConfigPath,
  resolveModLocation,
  rewriteModImports,
  validateExecRequest,
  validateGatewayAuthCurlContent,
  validateReadFilePath,
  validateWriteFilePath,
} = await importLocalVersioned("./host-guard.mjs");
const { syncRoutingMod } = await importLocalVersioned("./mod-sync.mjs");

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(SRC_DIR, "web");
const BRIDGE_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(path.dirname(SRC_DIR), "package.json"), "utf8")).version || "";
  } catch (_) {
    return "";
  }
})();

const SECURITY_HEADERS = {
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function readJsonBody(req, limitBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function readModVersionFile(modDir) {
  try {
    return (await fs.promises.readFile(path.join(modDir, "VERSION"), "utf8")).trim();
  } catch (_) {
    return "";
  }
}

function buildExtraPath() {
  const home = os.homedir();
  return [
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    process.env.PATH || "/usr/bin:/bin",
  ].join(":");
}

function resolveExecutableOnPath(bin, extraPath) {
  const target = String(bin || "").trim();
  if (!target) return "";
  if (path.isAbsolute(target) || target.includes("/")) {
    try {
      fs.accessSync(target, fs.constants.X_OK);
      return target;
    } catch (_) {
      return "";
    }
  }
  for (const dir of String(extraPath || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, target);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch (_) { /* continue */ }
  }
  return "";
}

function runDetachedCommand(bin, args) {
  return new Promise((resolve) => {
    const extraPath = buildExtraPath();
    const resolvedBin = resolveExecutableOnPath(bin, extraPath);
    if (!resolvedBin) {
      resolve({ code: 127, stdout: "", stderr: `${bin} not found on PATH\n` });
      return;
    }
    let child;
    try {
      child = spawn(resolvedBin, args, {
        shell: false,
        detached: true,
        stdio: "ignore",
        env: { ...process.env, PATH: extraPath },
      });
    } catch (err) {
      resolve({ code: err?.code === "ENOENT" ? 127 : 1, stdout: "", stderr: String(err?.message || err) });
      return;
    }
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    child.once("error", (err) => {
      finish({ code: err?.code === "ENOENT" ? 127 : 1, stdout: "", stderr: String(err?.message || err) });
    });
    const timer = setTimeout(() => {
      try { child.unref(); } catch (_) { /* ignore */ }
      finish({ code: 0, stdout: "", stderr: "" });
    }, 150);
    timer.unref?.();
  });
}

function runSpawnedCommand(bin, args, timeoutMs, abortSignal) {
  return new Promise((resolve) => {
    const extraPath = buildExtraPath();

    let child;
    try {
      child = spawn(bin, args, {
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, PATH: extraPath },
      });
    } catch (err) {
      resolve({ code: 1, stdout: "", stderr: String(err?.message || err) });
      return;
    }

    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;
    let killTimer = null;
    let totalBytes = 0;
    const maxBytes = 8 * 1024 * 1024;

    const terminateChild = () => {
      try { child.kill("SIGTERM"); } catch (_) { /* ignore */ }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try { child.kill("SIGKILL"); } catch (_) { /* ignore */ }
        }, 1500);
        killTimer.unref?.();
      }
    };

    const finish = (code, extraErr = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (abortSignal) abortSignal.removeEventListener("abort", onAbort);
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8") + extraErr;
      resolve({ code: code ?? 1, stdout, stderr });
    };

    const onAbort = () => {
      terminateChild();
      finish(1, "\nRequest aborted");
    };
    if (abortSignal) {
      if (abortSignal.aborted) {
        onAbort();
        return;
      }
      abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      terminateChild();
      finish(124, "\nCommand timed out");
    }, Math.max(1000, Number(timeoutMs) || 30000));

    child.stdout.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes <= maxBytes) stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes <= maxBytes) stderrChunks.push(chunk);
    });
    child.on("error", (err) => finish(1, String(err?.message || err)));
    child.on("close", (code) => finish(code));
  });
}

export function createBridgeServer(options = {}) {
  const host = options.host || "127.0.0.1";
  const requestedPort = options.port ?? 3426;
  const resolved = resolveModLocation(options.modDir);
  const modDir = resolved.modDir;
  const appHome = resolved.appHome;
  const demo = Boolean(options.demo);
  const magpieBaseUrl = options.magpieBaseUrl ? String(options.magpieBaseUrl).replace(/\/$/, "") : "";
  const statusProbe = options.statusProbe !== undefined ? Boolean(options.statusProbe) : !demo;
  const probeIntervalMs = Math.max(200, Number(options.probeIntervalMs) || 5000);
  const quotaProbeIntervalMs = Math.max(500, Number(options.quotaProbeIntervalMs) || 60000);
  const syncModImpl = options.syncRoutingMod ?? syncRoutingMod;
  const sessionToken = crypto.randomBytes(32).toString("hex");
  const bootId = crypto.randomUUID();

  const shared = new Map();
  const sseClients = new Set();
  const maxSseClients = Math.max(4, Number(options.maxSseClients) || 32);
  const sidebarClientTtlMs = Math.max(1000, Number(options.sidebarClientTtlMs) || 30_000);
  // Map<string, { visible: boolean, updatedAt: number, sockets: Set<http.ServerResponse> }>
  const sidebarClients = new Map();
  const recentNotifies = [];
  const serverAbort = new AbortController();
  let notifySeq = 0;
  let clientSeq = 0;
  let lastBroadcastSidebarActive = false;
  let lastNotify = null;
  let watcher = null;
  let reloadTimer = null;
  let probeTimer = null;
  let sidebarPruneTimer = null;
  let probeInFlight = null;
  let lastClientSharedAt = 0;
  let lastProbeTargetKey = "";
  let lastQuotaProbeAt = 0;
  let cachedLowQuota = false;

  const computeSidebarActive = () => {
    const now = Date.now();
    let active = false;
    for (const [id, entry] of sidebarClients.entries()) {
      if (entry.sockets.size === 0 && now - entry.updatedAt > sidebarClientTtlMs) {
        sidebarClients.delete(id);
        continue;
      }
      if (entry.visible === true && (entry.sockets.size > 0 || now - entry.updatedAt <= sidebarClientTtlMs)) {
        active = true;
      }
    }
    return active;
  };

  const broadcastEvent = (event, data) => {
    const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(line);
      } catch (_) {
        sseClients.delete(client);
      }
    }
  };

  const syncSidebarActive = () => {
    const next = computeSidebarActive();
    if (next === lastBroadcastSidebarActive) return next;
    lastBroadcastSidebarActive = next;
    broadcastEvent("sidebar", { active: next });
    return next;
  };

  const normalizeProbeUrl = (raw) => {
    try {
      const u = new URL(String(raw || "").trim());
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      return u.origin;
    } catch (_) {
      return "";
    }
  };

  const allowBearerForUrl = (urlStr, rawKey) => {
    const key = typeof rawKey === "string" ? rawKey.trim() : "";
    if (!key) return "";
    if (urlStr.startsWith("https://") || isLoopbackOrigin(urlStr)) return key;
    return "";
  };

  const resolveProbeTarget = async () => {
    if (magpieBaseUrl) {
      const url = normalizeProbeUrl(magpieBaseUrl) || "http://127.0.0.1:3425";
      return { url, apiKey: "" };
    }
    let localApiKey = "";
    try {
      const cfgRaw = await fs.promises.readFile(path.join(modDir, "config.json"), "utf8");
      const cfg = JSON.parse(String(cfgRaw).replace(/^\uFEFF/, ""));
      if (Array.isArray(cfg?.gateways) && cfg.gateways.length > 0) {
        const wantedId = String(cfg.activeGateway || cfg.activeGatewayId || "").trim();
        const activeGw = (wantedId ? cfg.gateways.find((g) => g && String(g.id || "") === wantedId) : null)
          || cfg.gateways.find((g) => g && g.id === "local")
          || cfg.gateways[0];
        const gwUrl = normalizeProbeUrl(activeGw?.baseUrl);
        if (gwUrl) {
          return { url: gwUrl, apiKey: allowBearerForUrl(gwUrl, activeGw?.apiKey) };
        }
        localApiKey = activeGw?.apiKey || cfg?.apiKey || "";
      } else {
        const fromCfg = normalizeProbeUrl(cfg?.baseUrl);
        if (fromCfg) {
          return { url: fromCfg, apiKey: allowBearerForUrl(fromCfg, cfg?.apiKey) };
        }
        localApiKey = cfg?.apiKey || "";
      }
    } catch (_) { /* optional config.json */ }

    try {
      const gwRaw = await fs.promises.readFile(resolveMagpieConfigPath("gateway.json"), "utf8");
      const gw = JSON.parse(String(gwRaw).replace(/^\uFEFF/, ""));
      if (gw && typeof gw === "object") {
        const direct = normalizeProbeUrl(gw.url);
        if (direct && isLoopbackOrigin(direct)) {
          return { url: direct, apiKey: allowBearerForUrl(direct, localApiKey) };
        }
        const port = Number(gw.port);
        if (Number.isInteger(port) && port > 0 && port <= 65535) {
          let h = String(gw.addr || gw.host || "127.0.0.1").trim();
          if (!h || h === "0.0.0.0" || h === "::" || h === "[::]") h = "127.0.0.1";
          if (h.includes(":") && !h.startsWith("[")) h = `[${h}]`;
          const candidate = `http://${h}:${port}`;
          if (isLoopbackOrigin(candidate)) {
            return { url: candidate, apiKey: allowBearerForUrl(candidate, localApiKey) };
          }
        }
      }
    } catch (_) { /* optional gateway.json */ }

    return { url: "http://127.0.0.1:3425", apiKey: allowBearerForUrl("http://127.0.0.1:3425", localApiKey) };
  };

  const hasLowQuotaInPayload = (payload) => {
    const entries = Array.isArray(payload?.data) ? payload.data : [];
    for (const q of entries) {
      if (!q || typeof q !== "object") continue;
      if (Array.isArray(q.windows)) {
        for (const w of q.windows) {
          if (!w || w.unlimited || w.aside) continue;
          const rem = w.remaining != null
            ? Number(w.remaining)
            : (w.used != null ? Math.max(0, 100 - Number(w.used)) : NaN);
          if (Number.isFinite(rem) && rem <= 10) return true;
        }
      } else if (!q.unlimited && q.remaining != null) {
        const rem = Number(q.remaining);
        if (Number.isFinite(rem) && rem <= 10) return true;
      }
    }
    return false;
  };

  const publishRoutingStatusIfChanged = (next) => {
    const prev = shared.get("routing.status");
    if (
      prev &&
      Boolean(prev.offline) === Boolean(next.offline) &&
      Number(prev.active || 0) === Number(next.active || 0) &&
      Boolean(prev.recentErr) === Boolean(next.recentErr) &&
      Boolean(prev.lowQuota) === Boolean(next.lowQuota)
    ) {
      return;
    }
    shared.set("routing.status", next);
    broadcastEvent("shared", { key: "routing.status", value: next });
  };

  const probeMagpieOnce = () => {
    if (!statusProbe || serverAbort.signal.aborted) return Promise.resolve();
    if (Date.now() - lastClientSharedAt < 15_000) return Promise.resolve();
    if (probeInFlight) return probeInFlight;

    probeInFlight = (async () => {
      try {
        const { url: target, apiKey } = await resolveProbeTarget();
        const targetKey = `${target}|${Boolean(apiKey)}`;
        if (targetKey !== lastProbeTargetKey) {
          lastProbeTargetKey = targetKey;
          lastQuotaProbeAt = 0;
          cachedLowQuota = false;
        }
        const authHeaders = apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined;
        let next = { offline: true, active: 0, recentErr: false, lowQuota: false };
        try {
          const traceRes = await fetch(`${target}/v1/magpie/trace?after=0`, {
            headers: authHeaders,
            signal: AbortSignal.any([serverAbort.signal, AbortSignal.timeout(2500)]),
          });
          let traceOk = traceRes.ok;
          let d = traceOk ? await traceRes.json().catch(() => null) : null;
          if (!traceOk && traceRes.status === 403) {
            const snapRes = await fetch(`${target}/v1/magpie/route-events/snapshot`, {
              headers: authHeaders,
              signal: AbortSignal.any([serverAbort.signal, AbortSignal.timeout(2500)]),
            });
            if (snapRes.ok) {
              const sd = await snapRes.json().catch(() => null);
              if (sd && typeof sd === "object" && !Array.isArray(sd) && Array.isArray(sd.routes)) {
                traceOk = true;
                d = { object: "trace", routes: sd.routes };
              }
            }
          }
          if (traceOk && d && (d.object === "trace" || Array.isArray(d.routes))) {
            const routes = Array.isArray(d.routes) ? d.routes : [];
            const active = routes.filter((r) => r && !r.done).length;
            const recentErr = routes
              .filter((r) => r && r.done)
              .slice(-3)
              .some((r) => Number(r.status) >= 400);

            const now = Date.now();
            if (now - lastQuotaProbeAt >= quotaProbeIntervalMs) {
              try {
                const qRes = await fetch(`${target}/v1/magpie/quotas?kept=1`, {
                  headers: authHeaders,
                  signal: AbortSignal.any([serverAbort.signal, AbortSignal.timeout(2500)]),
                });
                if (qRes.ok) {
                  const qd = await qRes.json().catch(() => null);
                  if (qd && Array.isArray(qd.data)) {
                    cachedLowQuota = hasLowQuotaInPayload(qd);
                    lastQuotaProbeAt = Date.now();
                  }
                }
              } catch (_) { /* keep prior cachedLowQuota */ }
            }

            next = { offline: false, active, recentErr, lowQuota: cachedLowQuota };
          }
        } catch (_) {
          // Magpie gateway offline or unreachable
        }
        if (serverAbort.signal.aborted) return;
        if (Date.now() - lastClientSharedAt < 15_000) return;
        publishRoutingStatusIfChanged(next);
      } finally {
        probeInFlight = null;
      }
    })();

    return probeInFlight;
  };

  try {
    if (fs.existsSync(modDir)) {
      watcher = fs.watch(modDir, (_eventType, filename) => {
        if (filename && !/^([a-z0-9._-]+\.js|demo\.json|config\.json|VERSION)$/i.test(String(filename))) return;
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          broadcastEvent("reload", { file: String(filename || "main.js"), ts: Date.now() });
        }, 250);
      });
    }
  } catch (_) { /* optional watcher */ }

  const requireToken = (req, res) => {
    const hdr = req.headers["x-alma-magpie-token"];
    if (!hdr || hdr !== sessionToken) {
      sendJson(res, 403, { error: "Invalid or missing bridge session token" });
      return false;
    }
    return true;
  };

  const server = http.createServer(async (req, res) => {
    const hostHdr = req.headers.host;
    if (hostHdr && !isLoopbackHostHeader(hostHdr)) {
      sendJson(res, 403, { error: "Non-loopback Host header rejected" });
      return;
    }
    const originHdr = req.headers.origin;
    if (originHdr !== undefined && !isLoopbackOrigin(originHdr)) {
      sendJson(res, 403, { error: "Non-loopback Origin header rejected" });
      return;
    }
    const fetchSiteHdr = req.headers["sec-fetch-site"];
    if (fetchSiteHdr !== undefined) {
      const site = String(fetchSiteHdr).trim().toLowerCase();
      if (site && site !== "same-origin" && site !== "same-site" && site !== "none") {
        sendJson(res, 403, { error: "Cross-site request rejected" });
        return;
      }
    }

    const reqUrl = new URL(req.url || "/", `http://${hostHdr || "127.0.0.1"}`);
    const pathname = reqUrl.pathname;

    try {
      if (req.method === "GET" && pathname === "/favicon.ico") {
        res.writeHead(204, { "Cache-Control": "public, max-age=3600" });
        res.end();
        return;
      }

      if (req.method === "GET" && pathname === "/") {
        let html = await fs.promises.readFile(path.join(WEB_DIR, "index.html"), "utf8");
        const demoOverride = demo || reqUrl.searchParams.get("demo") === "1";
        const modVersion = await readModVersionFile(modDir);
        const boot = {
          token: sessionToken,
          bootId,
          version: BRIDGE_VERSION,
          appHome,
          modDir,
          demo: demoOverride,
          magpieBaseUrl,
          modVersion,
        };
        html = html.replace(
          "__ALMA_MAGPIE_BOOT_JSON__",
          JSON.stringify(boot).replace(/</g, "\\u003c")
        );
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          "X-Frame-Options": "SAMEORIGIN",
          "Content-Type": MIME_TYPES[".html"],
          "Cache-Control": "no-store",
        });
        res.end(html);
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/fonts/")) {
        const fileName = pathname.slice("/fonts/".length);
        if (!/^[a-z0-9._-]+\.(?:ttf|woff2)$/i.test(fileName)) {
          sendJson(res, 404, { error: "Not found" });
          return;
        }
        const fontsBase = path.resolve(WEB_DIR, "fonts");
        const target = path.resolve(fontsBase, fileName);
        if (!target.startsWith(`${fontsBase}${path.sep}`)) {
          sendJson(res, 403, { error: "Forbidden" });
          return;
        }
        try {
          const data = await fs.promises.readFile(target);
          const ext = path.extname(target).toLowerCase();
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
            "Cache-Control": "public, max-age=86400",
          });
          res.end(data);
        } catch (_) {
          sendJson(res, 404, { error: "Font not found" });
        }
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/shim/")) {
        const fileName = pathname.slice("/shim/".length);
        if (!/^[a-z0-9-]+\.mjs$/i.test(fileName)) {
          sendJson(res, 404, { error: "Not found" });
          return;
        }
        const target = path.resolve(WEB_DIR, fileName);
        if (!target.startsWith(`${path.resolve(WEB_DIR)}${path.sep}`)) {
          sendJson(res, 403, { error: "Forbidden" });
          return;
        }
        const content = await fs.promises.readFile(target, "utf8");
        res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": MIME_TYPES[".mjs"], "Cache-Control": "no-store" });
        res.end(content);
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/mod/")) {
        let rel;
        try {
          rel = decodeURIComponent(pathname.slice("/mod/".length));
        } catch (_) {
          sendJson(res, 400, { error: "Malformed mod path" });
          return;
        }
        if (!rel || !rel.endsWith(".js") || rel.includes("\0") || rel.includes("\\") || path.posix.normalize(rel).startsWith("..")) {
          sendJson(res, 403, { error: "Forbidden mod path" });
          return;
        }
        const base = path.resolve(modDir);
        const target = path.resolve(base, rel);
        if (!target.startsWith(`${base}${path.sep}`)) {
          sendJson(res, 403, { error: "Forbidden mod path" });
          return;
        }
        let raw;
        try {
          raw = await fs.promises.readFile(target, "utf8");
        } catch (err) {
          if (err?.code === "ENOENT" || err?.code === "ENOTDIR") {
            sendJson(res, 404, { error: "Mod module not found" });
            return;
          }
          throw err;
        }
        const relPosix = path.relative(base, target).split(path.sep).join("/");
        const rewritten = rewriteModImports(raw, { relPath: relPosix, isEntry: relPosix === "main.js" });
        res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": MIME_TYPES[".js"], "Cache-Control": "no-store" });
        res.end(rewritten);
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/assets/mods/routing/")) {
        let rel;
        try {
          rel = decodeURIComponent(pathname.slice("/assets/mods/routing/".length));
        } catch (_) {
          sendJson(res, 400, { error: "Malformed asset path" });
          return;
        }
        const base = path.resolve(modDir);
        const target = path.resolve(base, rel);
        if (!target.startsWith(`${base}${path.sep}`)) {
          sendJson(res, 403, { error: "Forbidden asset path" });
          return;
        }
        const ext = path.extname(target).toLowerCase();
        if (![".svg", ".png", ".json", ".jpg", ".webp"].includes(ext)) {
          sendJson(res, 403, { error: "Unsupported asset extension" });
          return;
        }
        try {
          const data = await fs.promises.readFile(target);
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
            "Cache-Control": "public, max-age=30",
          });
          res.end(data);
        } catch (_) {
          res.writeHead(404, { ...SECURITY_HEADERS, "Content-Type": MIME_TYPES[".txt"], "Cache-Control": "no-store" });
          res.end("Not found");
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/status") {
        let modMtime = 0;
        try {
          const st = await fs.promises.stat(path.join(modDir, "main.js"));
          modMtime = Math.round(st.mtimeMs);
        } catch (_) { /* ignore */ }
        const modVersion = await readModVersionFile(modDir);
        sendJson(res, 200, {
          ok: true,
          bootId,
          version: BRIDGE_VERSION,
          modDir,
          modVersion,
          appHome,
          demo,
          modMtime,
          sidebarActive: computeSidebarActive(),
          shared: Object.fromEntries(shared.entries()),
          lastNotify,
          notifySeq,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/events") {
        if (sseClients.size >= maxSseClients) {
          sendJson(res, 429, { error: "Too many event stream connections" });
          return;
        }
        const modVersion = await readModVersionFile(modDir);
        if (req.destroyed || res.destroyed) return;
        const kind = String(reqUrl.searchParams.get("kind") || "").trim().toLowerCase();
        const rawClientId = String(reqUrl.searchParams.get("clientId") || "").trim();
        const clientId = rawClientId && rawClientId.length <= 128 ? rawClientId : `sse-${++clientSeq}`;
        const visibleParam = reqUrl.searchParams.get("visible");
        const initialVisible = visibleParam === null ? true : !(visibleParam === "0" || visibleParam === "false");
        const isSidebarClient = kind === "sidebar" && reqUrl.searchParams.get("token") === sessionToken;

        if (isSidebarClient) {
          const existing = sidebarClients.get(clientId);
          const sockets = existing?.sockets ?? new Set();
          sockets.add(res);
          sidebarClients.set(clientId, {
            visible: initialVisible,
            updatedAt: Date.now(),
            sockets,
          });
          syncSidebarActive();
        }

        res.writeHead(200, {
          ...SECURITY_HEADERS,
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(`event: init\ndata: ${JSON.stringify({
          ok: true,
          bootId,
          version: BRIDGE_VERSION,
          sidebarActive: computeSidebarActive(),
          shared: Object.fromEntries(shared.entries()),
          lastNotify,
          notifySeq,
          modDir,
          modVersion,
          demo,
        })}\n\n`);
        sseClients.add(res);
        let cleaned = false;
        let ka = null;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          clearInterval(ka);
          sseClients.delete(res);
          if (isSidebarClient) {
            const entry = sidebarClients.get(clientId);
            if (entry) {
              entry.sockets.delete(res);
              if (entry.sockets.size === 0) {
                sidebarClients.delete(clientId);
              }
            }
            syncSidebarActive();
          }
        };
        ka = setInterval(() => {
          try {
            res.write(": keepalive\n\n");
          } catch (_) {
            cleanup();
          }
        }, 20000);
        req.on("close", cleanup);
        res.on("close", cleanup);
        res.on("error", cleanup);
        return;
      }

      if (req.method === "POST" && pathname === "/api/client-state") {
        if (!requireToken(req, res)) return;
        const body = await readJsonBody(req);
        const clientId = String(body.clientId || "").trim();
        if (!clientId || clientId.length > 128) {
          sendJson(res, 400, { error: "Invalid or missing clientId" });
          return;
        }
        const kind = String(body.kind || "").trim().toLowerCase();
        if (kind === "sidebar") {
          if (body.closed === true) {
            sidebarClients.delete(clientId);
          } else {
            const existing = sidebarClients.get(clientId);
            const sockets = existing?.sockets ?? new Set();
            sidebarClients.set(clientId, {
              visible: Boolean(body.visible),
              updatedAt: Date.now(),
              sockets,
            });
          }
          syncSidebarActive();
        }
        sendJson(res, 200, { ok: true, sidebarActive: computeSidebarActive() });
        return;
      }

      if (req.method === "POST" && pathname === "/api/readfile") {
        if (!requireToken(req, res)) return;
        const body = await readJsonBody(req);
        let target;
        try {
          target = validateReadFilePath(body.path, modDir, appHome);
        } catch (err) {
          sendJson(res, 403, { error: String(err?.message || err) });
          return;
        }
        const isConfigJson = path.basename(target) === "config.json";
        let existing = "";
        try {
          existing = await fs.promises.readFile(target, "utf8");
        } catch (err) {
          if (!(isConfigJson && (demo || body.demoOverride || magpieBaseUrl))) {
            const errCode = typeof err?.code === "string" && err.code ? err.code : "ENOENT";
            const status = errCode === "ENOENT" || errCode === "ENOTDIR" ? 404 : (errCode === "EACCES" || errCode === "EPERM" ? 403 : 500);
            sendJson(res, status, { error: err?.message || errCode, code: errCode });
            return;
          }
        }
        if (isConfigJson && (demo || body.demoOverride || magpieBaseUrl)) {
          let parsed = {};
          try { parsed = existing ? JSON.parse(existing) : {}; } catch (_) { parsed = {}; }
          if (demo || body.demoOverride) parsed.demo = true;
          if (magpieBaseUrl) parsed.baseUrl = magpieBaseUrl;
          sendJson(res, 200, { content: JSON.stringify(parsed) });
          return;
        }
        sendJson(res, 200, { content: existing });
        return;
      }

      if (req.method === "POST" && pathname === "/api/writefile") {
        if (!requireToken(req, res)) return;
        if (demo) {
          sendJson(res, 403, { error: "Writes disabled in demo mode" });
          return;
        }
        const body = await readJsonBody(req);
        let target;
        try {
          target = validateWriteFilePath(body.path, modDir, appHome);
        } catch (err) {
          sendJson(res, 403, { error: String(err?.message || err) });
          return;
        }
        const hasExpected = Object.prototype.hasOwnProperty.call(body, "expected") && body.expected !== undefined;
        if (hasExpected) {
          if (body.expected !== null && typeof body.expected !== "string") {
            sendJson(res, 400, { error: "expected must be string or null" });
            return;
          }
          let exists = false;
          let current = "";
          try {
            current = await fs.promises.readFile(target, "utf8");
            exists = true;
          } catch (err) {
            if (err?.code !== "ENOENT") throw err;
          }
          if (body.expected === null && exists) {
            sendJson(res, 409, { error: "writeTextFile stale snapshot: expected null, file exists", code: "ECAS" });
            return;
          }
          if (typeof body.expected === "string" && (!exists || current !== body.expected)) {
            sendJson(res, 409, { error: "writeTextFile stale snapshot: content mismatch", code: "ECAS" });
            return;
          }
        }
        const content = String(body.content ?? "");
        const dir = path.dirname(target);
        const isAuthFile = isGatewayAuthCurlFile(path.basename(target));
        if (isAuthFile) {
          const authCheck = validateGatewayAuthCurlContent(content);
          if (!authCheck.ok) {
            sendJson(res, 403, { error: authCheck.reason });
            return;
          }
        }
        await fs.promises.mkdir(dir, { recursive: true });
        const tmp = path.join(dir, `.${path.basename(target)}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`);
        try {
          await fs.promises.writeFile(tmp, content, isAuthFile ? { encoding: "utf8", mode: 0o600 } : "utf8");
          if (isAuthFile) {
            await fs.promises.chmod(tmp, 0o600);
          }
          await fs.promises.rename(tmp, target);
        } catch (err) {
          await fs.promises.rm(tmp, { force: true }).catch(() => {});
          throw err;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/api/exec") {
        if (!requireToken(req, res)) return;
        const body = await readJsonBody(req);
        const check = validateExecRequest(body.cmd, body.args, body.opts, { modDir, appHome });
        if (check.kind === "blocked") {
          sendJson(res, 403, { error: check.reason, code: 1, stdout: "", stderr: check.reason });
          return;
        }
        if (check.kind === "read_providers" || check.kind === "read_gateway") {
          try {
            const raw = await fs.promises.readFile(resolveMagpieConfigPath(check.file), "utf8");
            sendJson(res, 200, { code: 0, stdout: raw, stderr: "" });
          } catch (err) {
            const errCode = typeof err?.code === "string" ? err.code : "";
            if (errCode === "ENOENT" || errCode === "ENOTDIR") {
              sendJson(res, 200, { code: 3, stdout: "", stderr: "" });
            } else {
              sendJson(res, 200, { code: 1, stdout: "", stderr: String(err?.message || err) });
            }
          }
          return;
        }
        if (check.kind === "spawn_detached") {
          const result = await runDetachedCommand(check.bin, check.args);
          sendJson(res, 200, result);
          return;
        }
        if (check.kind === "update_routing_mod") {
          try {
            const result = await syncModImpl({
              repo: check.repo,
              ref: `v${check.version}`,
              dest: modDir,
              requireChecksum: true,
            });
            sendJson(res, 200, {
              code: 0,
              stdout: `Updated herdr-magpie to v${result?.version || check.version}\n`,
              stderr: "",
            });
          } catch (err) {
            sendJson(res, 200, {
              code: 1,
              stdout: "",
              stderr: `${err?.message || err}\n`,
            });
          }
          return;
        }
        if (check.bin === "curl") {
          for (let i = 0; i < check.args.length; i += 1) {
            const a = check.args[i];
            if (a === "--") break;
            let cfgPath = "";
            if (a === "-K" || a === "--config") cfgPath = check.args[i + 1] || "";
            else if (a.startsWith("--config=")) cfgPath = a.slice("--config=".length);
            if (!cfgPath) continue;
            try {
              const cfgRaw = await fs.promises.readFile(cfgPath, "utf8");
              const cfgCheck = validateGatewayAuthCurlContent(cfgRaw);
              if (!cfgCheck.ok) {
                sendJson(res, 403, { error: cfgCheck.reason, code: 1, stdout: "", stderr: cfgCheck.reason });
                return;
              }
            } catch (err) {
              if (err?.code !== "ENOENT") {
                const reason = `Failed to verify curl config: ${err?.message || err}`;
                sendJson(res, 403, { error: reason, code: 1, stdout: "", stderr: reason });
                return;
              }
            }
          }
        }
        const abortController = new AbortController();
        const onResClose = () => {
          if (!res.writableEnded) abortController.abort();
        };
        res.on("close", onResClose);
        const timeout = body?.opts?.timeout || 30000;
        let result;
        try {
          result = await runSpawnedCommand(check.bin, check.args, timeout, abortController.signal);
        } finally {
          res.off("close", onResClose);
        }
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST" && pathname === "/api/shared") {
        if (!requireToken(req, res)) return;
        const body = await readJsonBody(req);
        const key = String(body.key || "").trim();
        if (!key) {
          sendJson(res, 400, { error: "Missing key" });
          return;
        }
        if (key === "routing.status") {
          lastClientSharedAt = Date.now();
        }
        shared.set(key, body.value ?? null);
        broadcastEvent("shared", { key, value: body.value ?? null });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/api/notify") {
        if (!requireToken(req, res)) return;
        const body = await readJsonBody(req);
        notifySeq += 1;
        lastNotify = {
          seq: notifySeq,
          title: String(body.title || ""),
          body: String(body.body || ""),
          level: String(body.level || "info"),
          ts: Date.now(),
        };
        recentNotifies.push(lastNotify);
        if (recentNotifies.length > 20) recentNotifies.shift();
        broadcastEvent("notify", lastNotify);
        sendJson(res, 200, { ok: true, seq: notifySeq });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, { error: String(err?.message || err) });
    }
  });

  return {
    server,
    sessionToken,
    bootId,
    modDir,
    appHome,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(requestedPort, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      if (statusProbe && !probeTimer) {
        probeMagpieOnce().catch(() => {});
        probeTimer = setInterval(() => {
          probeMagpieOnce().catch(() => {});
        }, probeIntervalMs);
        probeTimer.unref?.();
      }
      if (!sidebarPruneTimer) {
        const pruneMs = Math.min(5000, Math.max(250, Math.floor(sidebarClientTtlMs / 2)));
        sidebarPruneTimer = setInterval(() => {
          if (sidebarClients.size > 0) syncSidebarActive();
        }, pruneMs);
        sidebarPruneTimer.unref?.();
      }
      const addr = server.address();
      return typeof addr === "object" && addr ? { host: addr.address, port: addr.port } : { host, port: requestedPort };
    },
    async close() {
      serverAbort.abort();
      clearTimeout(reloadTimer);
      if (probeTimer) {
        clearInterval(probeTimer);
        probeTimer = null;
      }
      if (sidebarPruneTimer) {
        clearInterval(sidebarPruneTimer);
        sidebarPruneTimer = null;
      }
      if (watcher) {
        try { watcher.close(); } catch (_) { /* ignore */ }
      }
      for (const client of sseClients) {
        try { client.end(); } catch (_) { /* ignore */ }
      }
      sseClients.clear();
      sidebarClients.clear();
      lastBroadcastSidebarActive = false;
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
