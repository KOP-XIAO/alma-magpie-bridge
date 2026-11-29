import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isLoopbackHostHeader,
  isLoopbackOrigin,
  resolveMagpieProvidersPath,
  resolveModLocation,
  rewriteModImports,
  validateExecRequest,
  validateReadFilePath,
} from "./host-guard.mjs";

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

function runSpawnedCommand(bin, args, timeoutMs, abortSignal) {
  return new Promise((resolve) => {
    const home = os.homedir();
    const extraPath = [
      path.join(home, ".local", "bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      process.env.PATH || "/usr/bin:/bin",
    ].join(":");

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
    let totalBytes = 0;
    const maxBytes = 8 * 1024 * 1024;

    const finish = (code, extraErr = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (abortSignal) abortSignal.removeEventListener("abort", onAbort);
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8") + extraErr;
      resolve({ code: code ?? 1, stdout, stderr });
    };

    const onAbort = () => {
      try { child.kill("SIGTERM"); } catch (_) { /* ignore */ }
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
      try { child.kill("SIGTERM"); } catch (_) { /* ignore */ }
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
  const sessionToken = crypto.randomBytes(32).toString("hex");
  const bootId = crypto.randomUUID();

  const shared = new Map();
  const sseClients = new Set();
  const recentNotifies = [];
  let notifySeq = 0;
  let lastNotify = null;
  let watcher = null;
  let reloadTimer = null;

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

  try {
    if (fs.existsSync(modDir)) {
      watcher = fs.watch(modDir, (_eventType, filename) => {
        if (filename && !/^(main\.js|demo\.json|config\.json|VERSION)$/i.test(String(filename))) return;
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

      if (req.method === "GET" && pathname === "/mod/main.js") {
        const raw = await fs.promises.readFile(path.join(modDir, "main.js"), "utf8");
        const rewritten = rewriteModImports(raw);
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
          shared: Object.fromEntries(shared.entries()),
          lastNotify,
          notifySeq,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/events") {
        const modVersion = await readModVersionFile(modDir);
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
          shared: Object.fromEntries(shared.entries()),
          lastNotify,
          notifySeq,
          modDir,
          modVersion,
          demo,
        })}\n\n`);
        sseClients.add(res);
        const ka = setInterval(() => {
          try { res.write(": keepalive\n\n"); } catch (_) { clearInterval(ka); }
        }, 20000);
        req.on("close", () => {
          clearInterval(ka);
          sseClients.delete(res);
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/readfile") {
        if (!requireToken(req, res)) return;
        const body = await readJsonBody(req);
        const target = validateReadFilePath(body.path, modDir, appHome);
        const isConfigJson = path.basename(target) === "config.json";
        let existing = "";
        try {
          existing = await fs.promises.readFile(target, "utf8");
        } catch (err) {
          if (isConfigJson && !demo && !body.demoOverride && !magpieBaseUrl) {
            sendJson(res, 200, { exists: false, content: "" });
            return;
          }
          if (!(isConfigJson && (demo || body.demoOverride || magpieBaseUrl))) {
            sendJson(res, 404, { error: err?.code || "ENOENT" });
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

      if (req.method === "POST" && pathname === "/api/exec") {
        if (!requireToken(req, res)) return;
        const body = await readJsonBody(req);
        const check = validateExecRequest(body.cmd, body.args);
        if (check.kind === "blocked") {
          sendJson(res, 403, { error: check.reason, code: 1, stdout: "", stderr: check.reason });
          return;
        }
        if (check.kind === "read_providers") {
          try {
            const raw = await fs.promises.readFile(resolveMagpieProvidersPath(), "utf8");
            sendJson(res, 200, { code: 0, stdout: raw, stderr: "" });
          } catch (_) {
            sendJson(res, 200, { code: 0, stdout: "", stderr: "" });
          }
          return;
        }
        const abortController = new AbortController();
        req.on("close", () => {
          if (!res.writableEnded) abortController.abort();
        });
        const timeout = body?.opts?.timeout || 30000;
        const result = await runSpawnedCommand(check.bin, check.args, timeout, abortController.signal);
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
      const addr = server.address();
      return typeof addr === "object" && addr ? { host: addr.address, port: addr.port } : { host, port: requestedPort };
    },
    async close() {
      clearTimeout(reloadTimer);
      if (watcher) {
        try { watcher.close(); } catch (_) { /* ignore */ }
      }
      for (const client of sseClients) {
        try { client.end(); } catch (_) { /* ignore */ }
      }
      sseClients.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
