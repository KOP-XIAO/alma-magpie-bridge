import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ALLOWED_HOST_IMPORTS = {
  "gpui-kit": "/shim/gpui-kit.mjs",
  "gpui-base": "/shim/gpui-base.mjs",
  herdr: "/shim/herdr.mjs",
};

const ALLOWED_REWRITTEN_HOSTS = new Set(Object.values(ALLOWED_HOST_IMPORTS));
const STATIC_IMPORT_RE = /^([ \t]*)import\s+([^;"']+?)\s+from\s+["']([^"']+)["'];?/gm;

/**
 * Resolve candidate directories containing `mods/routing/main.js`.
 */
export function resolveModLocation(overrideDir) {
  const candidates = [];
  if (overrideDir) {
    candidates.push(path.resolve(overrideDir));
  }
  if (process.env.MAGPIE_MOD_DIR) {
    candidates.push(path.resolve(process.env.MAGPIE_MOD_DIR));
  }
  if (process.env.HERDR_APP_HOME) {
    candidates.push(path.join(path.resolve(process.env.HERDR_APP_HOME), "mods", "routing"));
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && path.isAbsolute(xdg)) {
    candidates.push(path.join(xdg, "herdr-app", "mods", "routing"));
  }
  const home = os.homedir();
  candidates.push(path.join(home, ".config", "herdr-app", "mods", "routing"));
  candidates.push(path.join(home, ".config", "alma-magpie-bridge", "mods", "routing"));

  for (const dir of candidates) {
    const mainJs = path.join(dir, "main.js");
    if (fs.existsSync(mainJs)) {
      const appHome = path.basename(dir) === "routing" && path.basename(path.dirname(dir)) === "mods"
        ? path.dirname(path.dirname(dir))
        : dir;
      return { modDir: dir, appHome };
    }
  }
  const fallback = candidates[0] || path.join(home, ".config", "herdr-app", "mods", "routing");
  return {
    modDir: fallback,
    appHome: path.dirname(path.dirname(fallback)),
  };
}

function normalizeRelativeModImport(from, relPath) {
  if (!from.startsWith("./") || !from.endsWith(".js") || /[\0\\]/.test(from)) {
    return null;
  }
  const baseDir = path.posix.dirname(String(relPath || "main.js").replace(/\\/g, "/"));
  const joined = baseDir === "." ? from : path.posix.join(baseDir, from);
  const norm = path.posix.normalize(joined);
  if (!norm || norm.startsWith("../") || norm.startsWith("/") || norm.includes("..")) {
    return null;
  }
  if (!/^[A-Za-z0-9._/-]+\.js$/.test(norm)) {
    return null;
  }
  return `/mod/${norm}`;
}

/**
 * Rewrite herdr host ES module imports into browser shim URLs and relative
 * sibling `./*.js` imports into `/mod/*.js`, keeping all mod logic untouched.
 */
export function rewriteModImports(source, { relPath = "main.js", isEntry } = {}) {
  const entry = isEntry !== undefined ? Boolean(isEntry) : (String(relPath || "main.js") === "main.js");
  const seen = [];
  const out = String(source || "").replace(STATIC_IMPORT_RE, (full, indent, clause, from) => {
    if (/(?:^|\n)\s*import\b/.test(clause)) {
      throw new Error(`Unexpected import statement syntax near: "${from}"`);
    }
    seen.push(from);
    const mapped = ALLOWED_HOST_IMPORTS[from] || normalizeRelativeModImport(from, relPath);
    if (!mapped) {
      throw new Error(`Unsupported host import in mod: "${from}"`);
    }
    return `${indent}import ${clause} from ${JSON.stringify(mapped)};`;
  });

  const bareImport = /^\s*import\s+["']([^"']+)["']/m.exec(out);
  if (bareImport) {
    throw new Error(`Unexpected import statement remaining after rewrite: "${bareImport[1]}"`);
  }
  const checkRe = /^\s*import\s+[^;"']+?\s+from\s+["']([^"']+)["']/gm;
  let m;
  while ((m = checkRe.exec(out)) !== null) {
    const spec = m[1];
    if (!ALLOWED_REWRITTEN_HOSTS.has(spec) && !/^\/mod\/[A-Za-z0-9._/-]+\.js$/.test(spec)) {
      throw new Error(`Unexpected import statement remaining after rewrite: "${spec}"`);
    }
  }
  if (entry && (!seen.includes("herdr") || !seen.includes("gpui-kit"))) {
    throw new Error("Source file does not look like a herdr gpui-kit mod");
  }
  return out;
}

function resolveDataRoutingDir(modDir, appHome) {
  const baseHome = appHome
    ? path.resolve(appHome)
    : path.dirname(path.dirname(path.resolve(modDir)));
  return path.resolve(baseHome, "data", "routing");
}

function isTopLevelAuthInDir(resolved, dir) {
  return path.dirname(resolved) === dir && isGatewayAuthCurlFile(path.basename(resolved));
}

/**
 * Restrict readTextFile access strictly to files inside the resolved modDir
 * or top-level `.gw-auth*.curl` files inside `<appHome>/data/routing/`.
 */
export function validateReadFilePath(rawPath, modDir, appHome) {
  const input = String(rawPath || "").trim();
  if (!input) {
    throw new Error("Empty file path");
  }
  const baseMod = path.resolve(modDir);
  const resolved = path.isAbsolute(input)
    ? path.resolve(input)
    : path.resolve(appHome || baseMod, input);

  const rel = path.relative(baseMod, resolved);
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    // Allow logical "<appHome>/mods/routing/<file>" even when modDir lives elsewhere (e.g. repo checkout)
    if (appHome) {
      const virtualModPrefix = `${path.resolve(appHome, "mods", "routing")}${path.sep}`;
      if (resolved.startsWith(virtualModPrefix)) {
        const subRel = resolved.slice(virtualModPrefix.length);
        const mapped = path.resolve(baseMod, subRel);
        const mappedRel = path.relative(baseMod, mapped);
        if (mappedRel && !mappedRel.startsWith("..") && !path.isAbsolute(mappedRel)) {
          return mapped;
        }
      }
    }
    if (isTopLevelAuthInDir(resolved, resolveDataRoutingDir(modDir, appHome))) {
      return resolved;
    }
    throw new Error(`Access denied outside routing mod directory: ${rawPath}`);
  }
  return resolved;
}

const ALLOWED_WRITABLE_MOD_FILES = new Set(["config.json", "config.json.bak"]);

/**
 * Permit only top-level `.gw-auth.curl` / `.gw-auth-<id>.curl` files staged by
 * herdr-magpie >= v0.17.0 for `curl -K` Bearer authentication.
 */
export function isGatewayAuthCurlFile(fileName) {
  const name = String(fileName || "");
  return name === ".gw-auth.curl" || /^\.gw-auth-[A-Za-z0-9._-]{1,64}\.curl$/.test(name);
}

/**
 * Restrict `.gw-auth*.curl` content strictly to either an empty wipe or a single
 * `header = "Authorization: Bearer ..."` directive so callers cannot sneak
 * arbitrary curl config flags (`output`, `data`, `url`, `proto`) past `-K`.
 */
export function validateGatewayAuthCurlContent(content) {
  const raw = String(content ?? "");
  if (raw.trim() === "") return { ok: true };
  if (/^header = "Authorization: Bearer (?:[^"\\\r\n]|\\[\\"]){1,4096}"\r?\n?$/.test(raw)) {
    return { ok: true };
  }
  return { ok: false, reason: "Invalid gateway auth curl config content" };
}

/**
 * Restrict writeTextFile access strictly to top-level config.json / config.json.bak
 * or `.gw-auth*.curl` auth files inside modDir or `<appHome>/data/routing/`.
 */
export function validateWriteFilePath(rawPath, modDir, appHome) {
  const target = validateReadFilePath(rawPath, modDir, appHome);
  const baseMod = path.resolve(modDir);
  const fileName = path.basename(target);
  const inModDir = path.dirname(target) === baseMod
    && (ALLOWED_WRITABLE_MOD_FILES.has(fileName) || isGatewayAuthCurlFile(fileName));
  const inDataDir = isTopLevelAuthInDir(target, resolveDataRoutingDir(modDir, appHome));
  if (!inModDir && !inDataDir) {
    throw new Error(`Access denied for write outside routing config.json: ${rawPath}`);
  }
  return target;
}

/**
 * Parse a shell-quoted `PATH="..." magpie 'arg1' 'arg2'` command generated by
 * herdr-magpie's shellQuote() helper without invoking /bin/sh.
 */
function parseSafeMagpieShellCommand(script) {
  const s = String(script || "").trim();
  const prefix = /^PATH="(?:\$HOME|\$PATH|[A-Za-z0-9_./:-])*"\s+magpie(?:\s+(.*))?$/.exec(s);
  if (!prefix) return null;
  const tail = (prefix[1] || "").trim();
  const parsedArgs = [];
  let i = 0;
  while (i < tail.length) {
    while (i < tail.length && tail[i] === " ") i += 1;
    if (i >= tail.length) break;
    if (tail[i] === "'") {
      i += 1;
      let val = "";
      let closed = false;
      while (i < tail.length) {
        if (tail[i] === "'") {
          if (tail.slice(i, i + 4) === "'\\''") {
            val += "'";
            i += 4;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        val += tail[i];
        i += 1;
      }
      if (!closed) return null;
      parsedArgs.push(val);
    } else {
      let token = "";
      while (i < tail.length && tail[i] !== " ") {
        if (/[;"$`|&<>()\\\n\r]/.test(tail[i])) return null;
        token += tail[i];
        i += 1;
      }
      parsedArgs.push(token);
    }
  }
  return parsedArgs;
}

/**
 * Locate the magpie executable cleanly without requiring a login shell.
 */
export function resolveMagpieBinary() {
  const home = os.homedir();
  const candidates = [
    process.env.MAGPIE_BIN,
    path.join(home, ".local", "bin", "magpie"),
    "/opt/homebrew/bin/magpie",
    "/usr/local/bin/magpie",
  ].filter(Boolean);
  for (const bin of candidates) {
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      return bin;
    } catch (_) { /* continue */ }
  }
  return "magpie";
}

const ALLOWED_MAGPIE_CONFIG_FILES = new Set(["providers.json", "gateway.json"]);

function stripSafeKeywordPrefix(stmt) {
  let s = stmt.trim();
  for (;;) {
    const m = /^(?:if|elif|then|else)\s+(.*)$/.exec(s);
    if (!m) return s;
    s = m[1].trim();
  }
}

function isSafeBracketExpr(expr) {
  const parts = expr.split(/\s*(?:&&|\|\|)\s*/);
  for (const part of parts) {
    if (!/^\[[^`;><|&\r\n]+\]$/.test(part.trim())) {
      return false;
    }
  }
  return true;
}

function matchMagpieConfigRead(script) {
  const s = String(script || "").trim();
  if (!s || /[\r\n\0`]|\$\(|\.\./.test(s) || /(?:^|\s)#/.test(s)) {
    return null;
  }
  const refsProviders = s.includes("magpie/providers.json");
  const refsGateway = s.includes("magpie/gateway.json");
  if (refsProviders === refsGateway) {
    return null;
  }
  const file = refsGateway ? "gateway.json" : "providers.json";
  const allowedCatTargets = new Set([
    '"$p"',
    "$p",
    `"$XDG_CONFIG_HOME/magpie/${file}"`,
    `"$HOME/.config/magpie/${file}"`,
    `~/.config/magpie/${file}`,
  ]);
  const allowedAssignments = new Set([
    `p="$XDG_CONFIG_HOME/magpie/${file}"`,
    `p="$HOME/.config/magpie/${file}"`,
    'dir="$XDG_CONFIG_HOME/magpie"',
    'dir="$HOME/.config/magpie"',
    'root="$XDG_CONFIG_HOME"',
    'root="$HOME/.config"',
    'parent=""',
    'parent="$HOME"',
  ]);

  let sawCat = false;
  for (const rawClause of s.split(";")) {
    const withoutTailTrue = rawClause.replace(/\s*\|\|\s*true\s*$/, "").trim();
    if (!withoutTailTrue) continue;
    const stmt = stripSafeKeywordPrefix(withoutTailTrue);
    if (!stmt || stmt === "fi" || stmt === "true") continue;
    if (stmt === "exit 1" || stmt === "exit 3") continue;
    if (allowedAssignments.has(stmt)) continue;
    if (isSafeBracketExpr(stmt)) continue;
    const catMatch = /^cat\s+(\S+)(?:\s+2>\/dev\/null)?$/.exec(stmt);
    if (catMatch && allowedCatTargets.has(catMatch[1])) {
      sawCat = true;
      continue;
    }
    return null;
  }
  if (!sawCat) return null;
  return {
    kind: file === "gateway.json" ? "read_gateway" : "read_providers",
    file,
  };
}

function isSafeDetachedMagpieTray(script) {
  const s = String(script || "").trim();
  const re = /^PATH="(?:\$HOME|\$PATH|[A-Za-z0-9_./:-])+"\s*;\s*command -v magpie\s+>\/dev\/null\s+2>&1\s*\|\|\s*\{\s*echo\s+"[^"\r\n`$\\]+"\s*>&2\s*;\s*exit\s+127\s*;?\s*\}\s*;\s*nohup\s+magpie\s+tray\s+<\/dev\/null\s+>\/dev\/null\s+2>&1\s*&$/;
  return re.test(s);
}

function matchModReleaseUpdateScript(script) {
  const s = String(script || "");
  if (!s.startsWith("set -eu\n")) return null;
  const vm = /^V='(\d+\.\d+\.\d+)'$/m.exec(s);
  if (!vm) return null;
  const hasUrl = /^U="https:\/\/github\.com\/dorokuma\/herdr-magpie\/releases\/download\/v\$V\/herdr-magpie-\$V\.tar\.gz"$/m.test(s);
  const hasTarFetch = s.includes('get 120 "$T/pkg.tgz" "$U"');
  const hasShaFetch = s.includes('get 20 "$T/pkg.sha256" "$U.sha256"');
  const hasChecksumGuard = s.includes("checksum mismatch");
  if (!hasUrl || !hasTarFetch || !hasShaFetch || !hasChecksumGuard) return null;
  return {
    kind: "update_routing_mod",
    repo: "dorokuma/herdr-magpie",
    version: vm[1],
  };
}

/**
 * Validate and normalize an exec(cmd, args, opts) call coming from the mod.
 * Returns one of:
 *   - { kind: "spawn", bin, args }
 *   - { kind: "spawn_detached", bin, args }
 *   - { kind: "read_providers", file: "providers.json" }
 *   - { kind: "read_gateway", file: "gateway.json" }
 *   - { kind: "update_routing_mod", repo, version }
 *   - { kind: "blocked", reason }
 */
export function validateExecRequest(cmd, args = [], opts = {}, context = {}) {
  const binary = String(cmd || "").trim();
  const list = Array.isArray(args) ? args.map((x) => String(x)) : [];

  if (opts && typeof opts === "object" && opts.on) {
    return {
      kind: "blocked",
      reason: "Remote Herdr host tunneling (opts.on) is not available in Alma Bridge; use Direct URL instead.",
    };
  }

  if (binary === "curl") {
    const safeLongFlags = new Set(["--silent", "--show-error", "--fail", "--location", "--head", "--globoff"]);
    const isSafeProto = (val) => typeof val === "string" && /^=(?:https?|http,https|https,http)$/i.test(val.trim());
    const resolveAllowedCurlConfig = (cfgPath) => {
      if (!context?.modDir) {
        return { ok: false, reason: `Disallowed curl config without modDir: ${cfgPath}` };
      }
      const raw = String(cfgPath ?? "").trim();
      if (!raw || raw === "-") {
        return { ok: false, reason: `Disallowed curl config target: ${cfgPath}` };
      }
      let resolvedCfg;
      try {
        resolvedCfg = validateWriteFilePath(raw, context.modDir, context.appHome);
      } catch (_) {
        return { ok: false, reason: `Disallowed curl config path: ${cfgPath}` };
      }
      if (!isGatewayAuthCurlFile(path.basename(resolvedCfg))) {
        return { ok: false, reason: `Disallowed curl config file: ${cfgPath}` };
      }
      return { ok: true, resolvedCfg };
    };
    const normalizedArgs = [...list];
    let urlCount = 0;
    let afterDoubleDash = false;
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      if (!afterDoubleDash && a === "--") {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash) {
        if (a === "-X" || a === "--request") {
          const method = list[++i];
          const upper = String(method || "").trim().toUpperCase();
          if (upper !== "GET" && upper !== "POST") {
            return { kind: "blocked", reason: `Disallowed curl HTTP method: ${method}` };
          }
          continue;
        }
        if (a.startsWith("--request=")) {
          const method = a.slice("--request=".length).trim().toUpperCase();
          if (method !== "GET" && method !== "POST") {
            return { kind: "blocked", reason: `Disallowed curl HTTP method: ${a}` };
          }
          continue;
        }
        if (a === "-K" || a === "--config") {
          const cfgPath = list[++i];
          if (cfgPath === undefined) {
            return { kind: "blocked", reason: `Missing value for ${a}` };
          }
          const checkCfg = resolveAllowedCurlConfig(cfgPath);
          if (!checkCfg.ok) {
            return { kind: "blocked", reason: checkCfg.reason };
          }
          normalizedArgs[i] = checkCfg.resolvedCfg;
          continue;
        }
        if (a.startsWith("--config=")) {
          const cfgPath = a.slice("--config=".length);
          const checkCfg = resolveAllowedCurlConfig(cfgPath);
          if (!checkCfg.ok) {
            return { kind: "blocked", reason: checkCfg.reason };
          }
          normalizedArgs[i] = `--config=${checkCfg.resolvedCfg}`;
          continue;
        }
        if (a === "-o" || a === "--output") {
          const target = list[++i];
          if (target !== "/dev/null" && target !== "NUL") {
            return { kind: "blocked", reason: `Disallowed curl output target: ${target}` };
          }
          continue;
        }
        if (a === "--max-time" || a === "--connect-timeout") {
          const secs = list[++i];
          if (secs === undefined || !/^\d+(?:\.\d+)?$/.test(secs)) {
            return { kind: "blocked", reason: `Invalid timeout value for ${a}: ${secs}` };
          }
          continue;
        }
        if (a === "--proto" || a === "--proto-redir") {
          const protoVal = list[++i];
          if (!isSafeProto(protoVal)) {
            return { kind: "blocked", reason: `Disallowed curl protocol spec for ${a}: ${protoVal}` };
          }
          continue;
        }
        if (a.startsWith("--proto=") || a.startsWith("--proto-redir=")) {
          const protoVal = a.slice(a.indexOf("=") + 1);
          if (!isSafeProto(protoVal)) {
            return { kind: "blocked", reason: `Disallowed curl protocol spec: ${a}` };
          }
          continue;
        }
        if (a === "-w" || a === "--write-out") {
          const fmt = list[++i];
          if (fmt === undefined || fmt.startsWith("@") || /file:\/\//i.test(fmt) || /\0|%output\s*\{/i.test(fmt)) {
            return { kind: "blocked", reason: `Disallowed curl write-out format: ${fmt}` };
          }
          continue;
        }
        if (a.startsWith("-")) {
          if (/^-[sSfLIig]+$/.test(a) || safeLongFlags.has(a)) {
            continue;
          }
          return { kind: "blocked", reason: `Disallowed curl flag: ${a}` };
        }
      }
      if (/^https?:\/\//i.test(a)) {
        let parsed;
        try { parsed = new URL(a); } catch (_) {
          return { kind: "blocked", reason: `Malformed URL: ${a}` };
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return { kind: "blocked", reason: `Disallowed URL scheme: ${parsed.protocol}` };
        }
        urlCount += 1;
        continue;
      }
      return { kind: "blocked", reason: `Disallowed curl operand: ${a}` };
    }
    if (urlCount === 0) {
      return { kind: "blocked", reason: "curl requires an explicit http(s) URL" };
    }
    return { kind: "spawn", bin: "curl", args: normalizedArgs };
  }

  if (binary === "magpie") {
    return { kind: "spawn", bin: resolveMagpieBinary(), args: list };
  }

  if (binary === "sh" && list[0] === "-c" && typeof list[1] === "string") {
    const script = list[1];
    const cfgRead = matchMagpieConfigRead(script);
    if (cfgRead) {
      return cfgRead;
    }
    if (isSafeDetachedMagpieTray(script)) {
      return { kind: "spawn_detached", bin: resolveMagpieBinary(), args: ["tray"] };
    }
    const modUpdate = matchModReleaseUpdateScript(script);
    if (modUpdate) {
      return modUpdate;
    }
    const magpieArgs = parseSafeMagpieShellCommand(script);
    if (magpieArgs) {
      return { kind: "spawn", bin: resolveMagpieBinary(), args: magpieArgs };
    }
    return { kind: "blocked", reason: "Arbitrary shell commands are disabled in alma-magpie-bridge" };
  }

  return { kind: "blocked", reason: `Executable not allowlisted: ${binary}` };
}

/**
 * Resolve Magpie's config files (providers.json / gateway.json) following exact XDG_CONFIG_HOME semantics.
 */
export function resolveMagpieConfigPath(filename) {
  const name = String(filename || "").trim();
  if (!ALLOWED_MAGPIE_CONFIG_FILES.has(name)) {
    throw new Error(`Disallowed Magpie config file: ${filename}`);
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && path.isAbsolute(xdg)) {
    return path.join(xdg, "magpie", name);
  }
  return path.join(os.homedir(), ".config", "magpie", name);
}

/**
 * Resolve Magpie's providers.json following the exact XDG_CONFIG_HOME semantics used by magpie.
 */
export function resolveMagpieProvidersPath() {
  return resolveMagpieConfigPath("providers.json");
}

export function isLoopbackHostHeader(hostHeader) {
  const h = String(hostHeader || "").trim().toLowerCase();
  if (!h) return false;
  return /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(h);
}

/**
 * Validate that an Origin header points to a loopback HTTP(S) origin.
 */
export function isLoopbackOrigin(originHeader) {
  const raw = String(originHeader || "").trim();
  if (!raw || raw.toLowerCase() === "null") return false;
  try {
    const url = new URL(raw);
    return (url.protocol === "http:" || url.protocol === "https:") &&
      ["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}
