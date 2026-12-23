import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  isLoopbackHostHeader,
  isLoopbackOrigin,
  rewriteModImports,
  validateExecRequest,
  validateReadFilePath,
  validateWriteFilePath,
} from "../src/host-guard.mjs";
import { createBridgeServer } from "../src/server.mjs";
import { getLaunchAgentInfoAsync, resolveNodeBinary, resolveNodeBinaryAsync } from "../src/service-manager.mjs";
import { computeFileSha256, syncRoutingMod } from "../src/mod-sync.mjs";
import { createTestModDir } from "./fixture.mjs";

test("rewriteModImports transforms real mods/routing/main.js host imports cleanly", (t) => {
  const modDir = createTestModDir(t);
  const src = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  const out = rewriteModImports(src);
  assert.match(out, /from "\/shim\/gpui-kit\.mjs"/);
  assert.match(out, /from "\/shim\/gpui-base\.mjs"/);
  assert.match(out, /from "\/shim\/herdr\.mjs"/);
  assert.equal(/from\s+["'](gpui-kit|gpui-base|herdr)["']/.test(out), false);

  const modularEntry = [
    'import { View, div } from "gpui-kit";',
    'import { theme, props } from "herdr";',
    'import {',
    '  DEFAULT_BASE_URL,',
    '  rgba,',
    '} from "./utils.js";',
    'export default class Routing extends View {}',
  ].join("\n");
  const rewrittenEntry = rewriteModImports(modularEntry, { relPath: "main.js", isEntry: true });
  assert.match(rewrittenEntry, /from "\/mod\/utils\.js"/);

  const siblingMod = 'import { InputState } from "gpui-base";\nimport { rgba } from "./utils.js";\nexport const x = 1;';
  const rewrittenSibling = rewriteModImports(siblingMod, { relPath: "gateway.js", isEntry: false });
  assert.match(rewrittenSibling, /from "\/shim\/gpui-base\.mjs"/);
  assert.match(rewrittenSibling, /from "\/mod\/utils\.js"/);

  assert.throws(
    () => rewriteModImports('import { x } from "../outside.js";', { relPath: "gateway.js", isEntry: false }),
    /Unsupported host import/
  );
});

test("validateReadFilePath and validateWriteFilePath scope access to modDir and config.json", (t) => {
  const modDir = createTestModDir(t);
  const home = path.dirname(path.dirname(modDir));
  assert.equal(validateReadFilePath(`${home}/mods/routing/demo.json`, modDir, home), path.resolve(modDir, "demo.json"));
  assert.equal(validateReadFilePath(`/virtual-home/mods/routing/config.json`, modDir, "/virtual-home"), path.resolve(modDir, "config.json"));
  assert.throws(() => validateReadFilePath(`${modDir}/../outside.txt`, modDir, home), /Access denied/);
  assert.throws(() => validateReadFilePath("/etc/passwd", modDir, home), /Access denied/);

  assert.equal(validateWriteFilePath(`${home}/mods/routing/config.json`, modDir, home), path.resolve(modDir, "config.json"));
  assert.equal(validateWriteFilePath(`${home}/mods/routing/config.json.bak`, modDir, home), path.resolve(modDir, "config.json.bak"));
  assert.equal(validateWriteFilePath(`${home}/mods/routing/.gw-auth.curl`, modDir, home), path.resolve(modDir, ".gw-auth.curl"));
  assert.equal(validateWriteFilePath(`${home}/mods/routing/.gw-auth-url-1.curl`, modDir, home), path.resolve(modDir, ".gw-auth-url-1.curl"));
  assert.equal(validateReadFilePath(`${home}/data/routing/.gw-auth-url-1.curl`, modDir, home), path.resolve(home, "data", "routing", ".gw-auth-url-1.curl"));
  assert.equal(validateWriteFilePath(`${home}/data/routing/.gw-auth-url-1.curl`, modDir, home), path.resolve(home, "data", "routing", ".gw-auth-url-1.curl"));
  assert.equal(validateReadFilePath("/virtual-home/data/routing/.gw-auth.curl", modDir, "/virtual-home"), path.resolve("/virtual-home", "data", "routing", ".gw-auth.curl"));
  assert.throws(() => validateReadFilePath(`${home}/data/routing/other.txt`, modDir, home), /Access denied/);
  assert.throws(() => validateWriteFilePath(`${home}/data/routing/other.txt`, modDir, home), /Access denied/);
  assert.throws(() => validateWriteFilePath(`${home}/data/routing/sub/.gw-auth-url-1.curl`, modDir, home), /Access denied/);
  assert.throws(() => validateWriteFilePath(`${home}/data/routing/../.gw-auth-url-1.curl`, modDir, home), /Access denied/);
  assert.throws(() => validateWriteFilePath(`${home}/mods/routing/main.js`, modDir, home), /Access denied/);
  assert.throws(() => validateWriteFilePath(`${home}/mods/routing/sub/config.json`, modDir, home), /Access denied/);
  assert.throws(() => validateWriteFilePath(`${home}/mods/routing/sub/.gw-auth-url-1.curl`, modDir, home), /Access denied/);
  assert.throws(() => validateWriteFilePath(`${home}/mods/routing/../.gw-auth-url-1.curl`, modDir, home), /Access denied/);
});

test("validateExecRequest allows expected curl/magpie calls and blocks injection", (t) => {
  const modDir = createTestModDir(t);
  const home = path.dirname(path.dirname(modDir));
  const traceCurl = validateExecRequest("curl", [
    "-g", "--proto", "=http,https", "-sS", "--max-time", "35",
    "-w", "\n__HM_HTTP_STATUS__:%{http_code}", "--",
    "http://127.0.0.1:3425/v1/magpie/trace?after=0",
  ]);
  assert.equal(traceCurl.kind, "spawn");
  assert.equal(traceCurl.bin, "curl");

  const refreshPost = validateExecRequest("curl", [
    "-g", "--proto", "=http,https", "-sS",
    "-K", "/virtual-home/mods/routing/.gw-auth-url-1.curl",
    "-X", "POST", "--request=GET", "--max-time", "20", "--",
    "https://gw.example.com/v1/magpie/quotas/refresh",
  ], {}, { modDir, appHome: "/virtual-home" });
  assert.equal(refreshPost.kind, "spawn");
  assert.equal(
    refreshPost.args[refreshPost.args.indexOf("-K") + 1],
    path.resolve(modDir, ".gw-auth-url-1.curl"),
  );

  const eqConfig = validateExecRequest("curl", [
    `--config=${home}/mods/routing/.gw-auth.curl`,
    "https://gw.example.com/v1/magpie/trace?after=0",
  ], {}, { modDir, appHome: home });
  assert.equal(eqConfig.kind, "spawn");
  assert.equal(eqConfig.args[0], `--config=${path.resolve(modDir, ".gw-auth.curl")}`);

  const dataAuthConfig = validateExecRequest("curl", [
    "-K", `${home}/data/routing/.gw-auth-url-1.curl`,
    "https://gw.example.com/v1/magpie/trace?after=0",
  ], {}, { modDir, appHome: home });
  assert.equal(dataAuthConfig.kind, "spawn");
  assert.equal(dataAuthConfig.args[1], path.resolve(home, "data", "routing", ".gw-auth-url-1.curl"));
  assert.equal(validateExecRequest("curl", ["-K", `${home}/data/routing/config.json`, "https://example.com"], {}, { modDir, appHome: home }).kind, "blocked");

  assert.equal(validateExecRequest("curl", ["-X", "DELETE", "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["--request=PUT", "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["-K", `${home}/mods/routing/.gw-auth-url-1.curl`, "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["-K", `${home}/mods/routing/config.json`, "https://example.com"], {}, { modDir, appHome: home }).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["-K", "-", "https://example.com"], {}, { modDir, appHome: home }).kind, "blocked");

  const ghCurl = validateExecRequest("curl", [
    "-fsSLI", "--proto", "=https", "--proto-redir", "=https",
    "--max-time", "10", "-o", "/dev/null", "-w", "%{url_effective}", "--",
    "https://github.com/dorokuma/herdr-magpie/releases/latest",
  ]);
  assert.equal(ghCurl.kind, "spawn");

  assert.equal(
    validateExecRequest("curl", ["--proto", "=file", "http://127.0.0.1:3425/v1/magpie/trace"]).kind,
    "blocked"
  );
  assert.equal(
    validateExecRequest("curl", ["-w", "%output{/tmp/evil}ok", "http://127.0.0.1:3425/v1/magpie/trace"]).kind,
    "blocked"
  );
  assert.equal(
    validateExecRequest("curl", ["-sS", "http://127.0.0.1:3425/v1/magpie/trace"], { on: "remote-box" }).kind,
    "blocked"
  );

  const providersSh = validateExecRequest("sh", [
    "-c",
    'if [ -n "$XDG_CONFIG_HOME" ]; then cat "$XDG_CONFIG_HOME/magpie/providers.json" 2>/dev/null; else cat ~/.config/magpie/providers.json 2>/dev/null; fi || true',
  ]);
  assert.equal(providersSh.kind, "read_providers");
  assert.equal(providersSh.file, "providers.json");

  const gatewayPr5Sh = validateExecRequest("sh", [
    "-c",
    'if [ -n "$XDG_CONFIG_HOME" ] && [ "${XDG_CONFIG_HOME#/}" != "$XDG_CONFIG_HOME" ]; then p="$XDG_CONFIG_HOME/magpie/gateway.json"; dir="$XDG_CONFIG_HOME/magpie"; root="$XDG_CONFIG_HOME"; parent=""; elif [ -n "$HOME" ] && [ "${HOME#/}" != "$HOME" ]; then p="$HOME/.config/magpie/gateway.json"; dir="$HOME/.config/magpie"; root="$HOME/.config"; parent="$HOME"; else exit 1; fi; if [ -e "$p" ] || [ -L "$p" ]; then cat "$p"; elif [ -d "$dir" ] && [ -x "$dir" ]; then exit 3; elif [ -d "$root" ] && [ -x "$root" ] && [ ! -e "$dir" ] && [ ! -L "$dir" ]; then exit 3; elif [ -n "$parent" ] && [ -d "$parent" ] && [ -x "$parent" ] && [ ! -e "$root" ] && [ ! -L "$root" ]; then exit 3; else exit 1; fi',
  ]);
  assert.equal(gatewayPr5Sh.kind, "read_gateway");
  assert.equal(gatewayPr5Sh.file, "gateway.json");

  const detachedTray = validateExecRequest("sh", [
    "-c",
    'PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; command -v magpie >/dev/null 2>&1 || { echo "magpie not found on PATH" >&2; exit 127; }; nohup magpie tray </dev/null >/dev/null 2>&1 &',
  ]);
  assert.equal(detachedTray.kind, "spawn_detached");
  assert.deepEqual(detachedTray.args, ["tray"]);

  const sampleModUpdateScript = [
    "set -eu",
    "H='/tmp/herdr-home'",
    "V='0.8.0'",
    'U="https://github.com/dorokuma/herdr-magpie/releases/download/v$V/herdr-magpie-$V.tar.gz"',
    'T=$(mktemp -d)',
    'get 120 "$T/pkg.tgz" "$U"',
    'get 20 "$T/pkg.sha256" "$U.sha256"',
    '[ -n "$WANT" ] && [ "$WANT" = "$GOT" ] || { echo "checksum mismatch" >&2; exit 1; }',
  ].join("\n");
  const modUpdate = validateExecRequest("sh", ["-c", sampleModUpdateScript]);
  assert.deepEqual(modUpdate, {
    kind: "update_routing_mod",
    repo: "dorokuma/herdr-magpie",
    version: "0.8.0",
  });
  assert.equal(
    validateExecRequest("sh", ["-c", sampleModUpdateScript.replace("dorokuma/herdr-magpie", "evil/repo")]).kind,
    "blocked"
  );
  assert.equal(
    validateExecRequest("sh", ["-c", sampleModUpdateScript.replace("V='0.8.0'", "V='0.8.0;id'")]).kind,
    "blocked"
  );

  const magpieCli = validateExecRequest("sh", [
    "-c",
    'PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH" magpie \'codex\' \'effort\' \'medium\'',
  ]);
  assert.equal(magpieCli.kind, "spawn");
  assert.deepEqual(magpieCli.args, ["codex", "effort", "medium"]);

  assert.equal(validateExecRequest("sh", ["-c", 'PATH="/usr/bin" magpie profiles; rm -rf /']).kind, "blocked");
  assert.equal(validateExecRequest("sh", ["-c", "cat /etc/passwd"]).kind, "blocked");
  assert.equal(validateExecRequest("sh", ["-c", "cat /etc/passwd # magpie/gateway.json"]).kind, "blocked");
  assert.equal(validateExecRequest("sh", ["-c", 'p="$XDG_CONFIG_HOME/magpie/gateway.json"; cat "$p"; id']).kind, "blocked");
  assert.equal(validateExecRequest("sh", ["-c", 'PATH="$HOME/.local/bin:$PATH"; command -v magpie >/dev/null 2>&1 || { echo "magpie not found on PATH" >&2; exit 127; }; nohup magpie tray </dev/null >/dev/null 2>&1 & id']).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["-o", "/tmp/evil", "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["-o/tmp/evil", "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["--output=/tmp/evil", "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["-K/etc/passwd", "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["--config=/etc/passwd", "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["-d@secrets.txt", "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["-w", "@/etc/passwd", "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["--max-time", "notanumber", "https://example.com"]).kind, "blocked");
  assert.equal(validateExecRequest("curl", ["file:///etc/passwd"]).kind, "blocked");
  assert.equal(validateExecRequest("bash", ["-c", "id"]).kind, "blocked");

  assert.equal(isLoopbackHostHeader("127.0.0.1:3426"), true);
  assert.equal(isLoopbackHostHeader("localhost:3426"), true);
  assert.equal(isLoopbackHostHeader("evil.com"), false);

  assert.equal(isLoopbackOrigin("http://127.0.0.1:3426"), true);
  assert.equal(isLoopbackOrigin("http://localhost"), true);
  assert.equal(isLoopbackOrigin("http://[::1]:3426"), true);
  assert.equal(isLoopbackOrigin("https://evil.com"), false);
  assert.equal(isLoopbackOrigin("null"), false);
});

test("bridge HTTP server serves mod assets, enforces CSRF token, and streams shared status over SSE", async (t) => {
  const modDir = createTestModDir(t);
  const bridge = createBridgeServer({ port: 0, modDir, demo: true });
  const addr = await bridge.listen();
  const base = `http://${addr.host}:${addr.port}`;
  try {
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get("cross-origin-resource-policy"), "same-origin");
    const html = await htmlRes.text();
    assert.ok(html.includes(bridge.sessionToken));
    assert.ok(html.includes(bridge.bootId));

    const badOrigin = await fetch(`${base}/api/status`, { headers: { Origin: "https://evil.com" } });
    assert.equal(badOrigin.status, 403);

    const badPct = await fetch(`${base}/assets/mods/routing/%E0%A4%A`);
    assert.equal(badPct.status, 400);

    const modRes = await fetch(`${base}/mod/main.js`);
    assert.equal(modRes.status, 200);
    assert.match(await modRes.text(), /from "\/shim\/gpui-kit\.mjs"/);

    const svgRes = await fetch(`${base}/assets/mods/routing/icons/magpie.svg`);
    assert.equal(svgRes.status, 200);
    assert.match(await svgRes.text(), /<svg/);

    const pngRes = await fetch(`${base}/assets/mods/routing/icons/codex-color.png`);
    assert.equal(pngRes.status, 200);

    const badShared = await fetch(`${base}/api/shared`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "routing.status", value: { active: 1 } }),
    });
    assert.equal(badShared.status, 403);

    // Connect SSE, publish shared status and burst alerts with token, verify events arrive in order
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${base}/api/events`, { signal: sseAbort.signal });
    const reader = sseRes.body.getReader();
    const dec = new TextDecoder();
    const firstChunk = dec.decode((await reader.read()).value);
    assert.match(firstChunk, /event: init/);
    assert.ok(firstChunk.includes(bridge.bootId));

    const okShared = await fetch(`${base}/api/shared`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Alma-Magpie-Token": bridge.sessionToken,
      },
      body: JSON.stringify({ key: "routing.status", value: { active: 2, lowQuota: true } }),
    });
    assert.equal(okShared.status, 200);

    const secondChunk = dec.decode((await reader.read()).value);
    assert.match(secondChunk, /event: shared/);

    const n1 = await fetch(`${base}/api/notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ title: "Magpie", body: "Alert 1", level: "warning" }),
    });
    const n2 = await fetch(`${base}/api/notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ title: "Magpie", body: "Alert 2", level: "error" }),
    });
    assert.equal((await n1.json()).seq, 1);
    assert.equal((await n2.json()).seq, 2);

    let notifyBuf = "";
    while (!notifyBuf.includes("Alert 2")) {
      const { value, done } = await reader.read();
      if (done) break;
      notifyBuf += dec.decode(value);
    }
    assert.ok(notifyBuf.includes('"seq":1') && notifyBuf.includes('"seq":2'));
    sseAbort.abort();

    const statusRes = await fetch(`${base}/api/status`);
    assert.equal(statusRes.headers.get("cross-origin-resource-policy"), "same-origin");
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.bootId, bridge.bootId);
    assert.equal(typeof statusJson.modVersion, "string");
    let expectedModVersion = "";
    try { expectedModVersion = fs.readFileSync(path.join(modDir, "VERSION"), "utf8").trim(); } catch {}
    assert.equal(statusJson.modVersion, expectedModVersion);
    assert.equal(statusJson.notifySeq, 2);
    assert.deepEqual(statusJson.shared["routing.status"], { active: 2, lowQuota: true });

    const tmpPath = path.join(bridge.appHome, "mods", "routing", "config.json");
    const cfgRes = await fetch(`${base}/api/readfile`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Alma-Magpie-Token": bridge.sessionToken,
      },
      body: JSON.stringify({ path: tmpPath, demoOverride: true }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgBody = await cfgRes.json();
    assert.equal(JSON.parse(cfgBody.content).demo, true);
  } finally {
    await bridge.close();
  }
});

test("resolveNodeBinary and async helpers avoid Alma.app bundled runtimes and syncRoutingMod verifies release checksums", async (t) => {
  const prev = process.env.ALMA_MAGPIE_NODE;
  process.env.ALMA_MAGPIE_NODE = "/Applications/Alma.app/Contents/MacOS/Alma";
  try {
    const nodeBin = resolveNodeBinary();
    const asyncNodeBin = await resolveNodeBinaryAsync();
    assert.equal(nodeBin.includes("Alma.app/Contents/"), false);
    assert.equal(asyncNodeBin.includes("Alma.app/Contents/"), false);
    const agentInfo = await getLaunchAgentInfoAsync();
    assert.equal(typeof agentInfo.installed, "boolean");
    assert.equal(typeof agentInfo.loaded, "boolean");
  } finally {
    if (prev === undefined) delete process.env.ALMA_MAGPIE_NODE;
    else process.env.ALMA_MAGPIE_NODE = prev;
  }

  await assert.rejects(() => syncRoutingMod({ repo: "https://evil.com/mod" }), /Invalid --repo/);
  await assert.rejects(() => syncRoutingMod({ repo: "bad;cmd" }), /Invalid --repo/);

  // Create a real release tarball + sha256 fixture and verify verified sync & mismatch rejection
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-sync-fixture-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const srcRoot = path.join(work, "herdr-magpie-0.8.0");
  const modSrc = path.join(srcRoot, "mods", "routing");
  fs.mkdirSync(modSrc, { recursive: true });
  fs.writeFileSync(path.join(modSrc, "main.js"), "// v0.8.0 routing mod\n");
  fs.writeFileSync(path.join(modSrc, "VERSION"), "0.8.0\n");
  fs.writeFileSync(path.join(modSrc, "config.json"), JSON.stringify({ baseUrl: "http://127.0.0.1:9999" }));

  const releaseTgz = path.join(work, "herdr-magpie-0.8.0.tar.gz");
  execFileSync("tar", ["-czf", releaseTgz, "-C", work, "herdr-magpie-0.8.0"]);
  const goodSha = computeFileSha256(releaseTgz);
  let servedSha = `${goodSha}  herdr-magpie-0.8.0.tar.gz\n`;

  const mockExecFile = async (bin, args) => {
    if (bin === "curl") {
      assert.ok(args.includes("--proto") && args.includes("=https") && args.includes("--proto-redir") && args.includes("--"),
        `curl call must enforce HTTPS and -- delimiter: ${args.join(" ")}`);
      if (args.includes("-w") && args.includes("%{url_effective}")) {
        return { stdout: "https://github.com/dorokuma/herdr-magpie/releases/tag/v0.8.0", stderr: "" };
      }
      const outIdx = args.indexOf("-o");
      const outFile = outIdx >= 0 ? args[outIdx + 1] : "";
      const url = args.at(-1) || "";
      if (url.endsWith("herdr-magpie-0.8.0.tar.gz.sha256")) {
        fs.writeFileSync(outFile, servedSha);
        return { stdout: "", stderr: "" };
      }
      if (url.endsWith("herdr-magpie-0.8.0.tar.gz")) {
        fs.copyFileSync(releaseTgz, outFile);
        return { stdout: "", stderr: "" };
      }
      throw new Error(`Unexpected curl URL: ${url}`);
    }
    if (bin === "tar") {
      const stdout = execFileSync("tar", args, { encoding: "utf8" });
      return { stdout, stderr: "" };
    }
    throw new Error(`Unexpected bin: ${bin}`);
  };

  const destDir = path.join(work, "dest", "mods", "routing");
  fs.mkdirSync(destDir, { recursive: true });
  fs.writeFileSync(path.join(destDir, "config.json"), JSON.stringify({ baseUrl: "http://127.0.0.1:3425" }));
  fs.writeFileSync(path.join(destDir, "main.js"), "// old main\n");

  const okRes = await syncRoutingMod({
    ref: "latest",
    dest: destDir,
    requireChecksum: true,
    execFileFn: mockExecFile,
  });
  assert.equal(okRes.verified, true);
  assert.equal(okRes.version, "0.8.0");
  assert.equal(okRes.ref, "v0.8.0");
  assert.equal(fs.readFileSync(path.join(destDir, "main.js"), "utf8"), "// v0.8.0 routing mod\n");
  assert.equal(JSON.parse(fs.readFileSync(path.join(destDir, "config.json"), "utf8")).baseUrl, "http://127.0.0.1:3425");

  // Even when destination has no config.json, a rogue config.json inside the archive is never written
  const noCfgDest = path.join(work, "nocfg", "mods", "routing");
  await syncRoutingMod({ ref: "v0.8.0", dest: noCfgDest, requireChecksum: true, execFileFn: mockExecFile });
  assert.equal(fs.existsSync(path.join(noCfgDest, "config.json")), false, "rogue config.json must never be installed");

  // Shared Herdr home sync updates tabs-routing and merges layouts/Magpie.json while keeping custom injections
  const herdrRoot = path.join(work, "shared-herdr");
  fs.mkdirSync(path.join(herdrRoot, "mods", "routing"), { recursive: true });
  fs.mkdirSync(path.join(herdrRoot, "mods", "tabs-routing"), { recursive: true });
  fs.mkdirSync(path.join(herdrRoot, "layouts"), { recursive: true });
  fs.writeFileSync(path.join(herdrRoot, "mods", "tabs-routing", "main.js"), "// old tabs\n");
  fs.writeFileSync(path.join(herdrRoot, "layouts", "Magpie.json"), JSON.stringify({
    cloned_from: { name: "Old" },
    link_handlers: ["loupe"],
    children: [{ id: "sheet", children: [{ id: "panel" }, { id: "loupe" }] }],
  }));
  const tabsSrc = path.join(srcRoot, "mods", "tabs-routing");
  const layoutsSrc = path.join(srcRoot, "layouts");
  fs.mkdirSync(tabsSrc, { recursive: true });
  fs.mkdirSync(layoutsSrc, { recursive: true });
  fs.writeFileSync(path.join(tabsSrc, "main.js"), "// v0.8.0 tabs\n");
  fs.writeFileSync(path.join(modSrc, "layout-merge.js"), 'export function mergeLayoutMagpie(oldDoc, newDoc) { return { ...newDoc, link_handlers: oldDoc.link_handlers || [] }; }\n');
  fs.writeFileSync(path.join(layoutsSrc, "Magpie.json"), JSON.stringify({ cloned_from: { name: "New" }, children: [{ id: "sheet", children: [{ id: "panel" }] }] }));
  execFileSync("tar", ["-czf", releaseTgz, "-C", work, "herdr-magpie-0.8.0"]);
  servedSha = `${computeFileSha256(releaseTgz)}  herdr-magpie-0.8.0.tar.gz\n`;
  await syncRoutingMod({
    ref: "v0.8.0",
    dest: path.join(herdrRoot, "mods", "routing"),
    requireChecksum: true,
    execFileFn: mockExecFile,
  });
  assert.equal(fs.readFileSync(path.join(herdrRoot, "mods", "tabs-routing", "main.js"), "utf8"), "// v0.8.0 tabs\n");
  const mergedLayout = JSON.parse(fs.readFileSync(path.join(herdrRoot, "layouts", "Magpie.json"), "utf8"));
  assert.deepEqual(mergedLayout.cloned_from, { name: "New" });
  assert.deepEqual(mergedLayout.link_handlers, ["loupe"]);

  // Reject symlink entries even when checksum matches
  const evilDir = path.join(work, "evil", "herdr-magpie-0.8.0", "mods", "routing");
  fs.mkdirSync(evilDir, { recursive: true });
  fs.writeFileSync(path.join(evilDir, "main.js"), "// evil\n");
  fs.symlinkSync("/etc/passwd", path.join(evilDir, "leak.js"));
  execFileSync("tar", ["-czf", releaseTgz, "-C", path.join(work, "evil"), "herdr-magpie-0.8.0"]);
  servedSha = `${computeFileSha256(releaseTgz)}  herdr-magpie-0.8.0.tar.gz\n`;
  await assert.rejects(
    () => syncRoutingMod({ ref: "v0.8.0", dest: destDir, requireChecksum: true, execFileFn: mockExecFile }),
    /link\/special/i
  );

  // Reject checksum mismatch
  servedSha = `${"0".repeat(64)}  herdr-magpie-0.8.0.tar.gz\n`;
  fs.writeFileSync(path.join(destDir, "main.js"), "// untouched main\n");
  await assert.rejects(
    () => syncRoutingMod({ ref: "v0.8.0", dest: destDir, requireChecksum: false, execFileFn: mockExecFile }),
    /Checksum mismatch/
  );
  assert.equal(fs.readFileSync(path.join(destDir, "main.js"), "utf8"), "// untouched main\n");
});

test("/api/readfile returns 404 ENOENT for missing config.json in live mode and overrides when demoOverride is set", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-readfile-"));
  const modDir = path.join(home, "mods", "routing");
  fs.mkdirSync(modDir, { recursive: true });
  fs.writeFileSync(path.join(modDir, "main.js"), 'import { View } from "gpui-kit"; import { appHome } from "herdr"; export default class Routing extends View {}');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const bridge = createBridgeServer({ port: 0, modDir, demo: false, statusProbe: false });
  const addr = await bridge.listen();
  const base = `http://${addr.host}:${addr.port}`;
  try {
    const missingRes = await fetch(`${base}/api/readfile`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Alma-Magpie-Token": bridge.sessionToken,
      },
      body: JSON.stringify({ path: path.join(modDir, "config.json") }),
    });
    assert.equal(missingRes.status, 404);
    const missingBody = await missingRes.json();
    assert.equal(missingBody.code, "ENOENT");

    const demoRes = await fetch(`${base}/api/readfile`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Alma-Magpie-Token": bridge.sessionToken,
      },
      body: JSON.stringify({ path: path.join(modDir, "config.json"), demoOverride: true }),
    });
    assert.equal(demoRes.status, 200);
    assert.equal(JSON.parse((await demoRes.json()).content).demo, true);

    // Sibling /mod/*.js serving + traversal guard
    fs.writeFileSync(path.join(modDir, "utils.js"), 'import { div } from "gpui-kit";\nexport const VAL = 42;\n');
    const utilRes = await fetch(`${base}/mod/utils.js`);
    assert.equal(utilRes.status, 200);
    assert.match(await utilRes.text(), /from "\/shim\/gpui-kit\.mjs"/);
    const badMod = await fetch(`${base}/mod/..%2Fpackage.json`);
    assert.equal(badMod.status, 403);

    // /api/writefile CAS semantics on config.json and denial on non-config files
    const cfgPath = path.join(modDir, "config.json");
    const badWrite = await fetch(`${base}/api/writefile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: path.join(modDir, "main.js"), content: "// evil", expected: null }),
    });
    assert.equal(badWrite.status, 403);

    const createRes = await fetch(`${base}/api/writefile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: cfgPath, content: '{"activeGateway":"local"}\n', expected: null }),
    });
    assert.equal(createRes.status, 200);
    assert.equal(fs.readFileSync(cfgPath, "utf8"), '{"activeGateway":"local"}\n');

    const staleRes = await fetch(`${base}/api/writefile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: cfgPath, content: '{"activeGateway":"x"}\n', expected: null }),
    });
    assert.equal(staleRes.status, 409);

    const casUpdateRes = await fetch(`${base}/api/writefile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({
        path: cfgPath,
        content: '{"activeGateway":"gw-1"}\n',
        expected: '{"activeGateway":"local"}\n',
      }),
    });
    assert.equal(casUpdateRes.status, 200);
    assert.equal(fs.readFileSync(cfgPath, "utf8"), '{"activeGateway":"gw-1"}\n');
  } finally {
    await bridge.close();
  }
});

test("/api/exec read_gateway distinguishes ok (0), missing (3), and unreadable (1)", async (t) => {
  const modDir = createTestModDir(t);
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-xdg-"));
  const magpieDir = path.join(xdg, "magpie");
  const gatewayPath = path.join(magpieDir, "gateway.json");
  fs.mkdirSync(magpieDir, { recursive: true });
  const prevXdg = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = xdg;
  t.after(() => {
    try { fs.chmodSync(gatewayPath, 0o600); } catch { /* ignore */ }
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
    fs.rmSync(xdg, { recursive: true, force: true });
  });

  const bridge = createBridgeServer({ port: 0, modDir, demo: true, statusProbe: false });
  const addr = await bridge.listen();
  const base = `http://${addr.host}:${addr.port}`;
  const gatewayScript = 'if [ -n "$XDG_CONFIG_HOME" ] && [ "${XDG_CONFIG_HOME#/}" != "$XDG_CONFIG_HOME" ]; then p="$XDG_CONFIG_HOME/magpie/gateway.json"; dir="$XDG_CONFIG_HOME/magpie"; root="$XDG_CONFIG_HOME"; parent=""; else exit 1; fi; if [ -e "$p" ] || [ -L "$p" ]; then cat "$p"; elif [ -d "$dir" ] && [ -x "$dir" ]; then exit 3; else exit 1; fi';
  const callReadGateway = async () => {
    const res = await fetch(`${base}/api/exec`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Alma-Magpie-Token": bridge.sessionToken,
      },
      body: JSON.stringify({ cmd: "sh", args: ["-c", gatewayScript] }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };

  try {
    const missing = await callReadGateway();
    assert.equal(missing.code, 3);
    assert.equal(missing.stdout, "");

    fs.writeFileSync(gatewayPath, JSON.stringify({ url: "http://127.0.0.1:4425" }));
    const present = await callReadGateway();
    assert.equal(present.code, 0);
    assert.equal(JSON.parse(present.stdout).url, "http://127.0.0.1:4425");

    if (typeof process.getuid === "function" && process.getuid() !== 0) {
      fs.chmodSync(gatewayPath, 0o000);
      const unreadable = await callReadGateway();
      assert.equal(unreadable.code, 1);
      fs.chmodSync(gatewayPath, 0o600);
    }
  } finally {
    await bridge.close();
  }
});

test("bridge server probes Magpie trace & kept quotas autonomously and yields to browser updates", async (t) => {
  const modDir = createTestModDir(t);
  const quotaUrls = [];
  const mockMagpie = http.createServer((req, res) => {
    if (req.url?.startsWith("/v1/magpie/trace")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        object: "trace",
        seq: 10,
        routes: [
          { id: "r1", done: true, status: 502 },
          { id: "r2", done: false },
          { id: "r3", done: false },
        ],
      }));
      return;
    }
    if (req.url?.startsWith("/v1/magpie/quotas")) {
      quotaUrls.push(req.url);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        object: "list",
        data: [{ id: "codex-1", windows: [{ name: "5 hours", remaining: 5 }] }],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockMagpie.listen(0, "127.0.0.1", resolve));
  const mockAddr = mockMagpie.address();
  const magpieBaseUrl = `http://127.0.0.1:${mockAddr.port}`;
  let mockClosed = false;
  t.after(async () => {
    if (!mockClosed) {
      await new Promise((resolve) => mockMagpie.close(() => resolve()));
    }
  });

  const bridge = createBridgeServer({
    port: 0,
    modDir,
    demo: false,
    statusProbe: true,
    magpieBaseUrl,
    probeIntervalMs: 200,
    quotaProbeIntervalMs: 500,
  });
  const addr = await bridge.listen();
  const base = `http://${addr.host}:${addr.port}`;

  const waitForStatus = async (pred) => {
    for (let i = 0; i < 60; i += 1) {
      const s = await (await fetch(`${base}/api/status`)).json();
      const rs = s.shared?.["routing.status"];
      if (rs && pred(rs)) return rs;
      await delay(50);
    }
    assert.fail("Timed out waiting for routing.status transition");
  };

  try {
    const liveStatus = await waitForStatus((rs) => rs.offline === false && rs.active === 2);
    assert.deepEqual(liveStatus, { offline: false, active: 2, recentErr: true, lowQuota: true });
    assert.ok(quotaUrls.some((u) => u === "/v1/magpie/quotas?kept=1"));

    await new Promise((resolve) => mockMagpie.close(() => resolve()));
    mockClosed = true;

    const offlineStatus = await waitForStatus((rs) => rs.offline === true);
    assert.deepEqual(offlineStatus, { offline: true, active: 0, recentErr: false, lowQuota: false });

    const override = { offline: false, active: 9, recentErr: false, lowQuota: false };
    const postRes = await fetch(`${base}/api/shared`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Alma-Magpie-Token": bridge.sessionToken,
      },
      body: JSON.stringify({ key: "routing.status", value: override }),
    });
    assert.equal(postRes.status, 200);
    await delay(450);
    const heldStatus = (await (await fetch(`${base}/api/status`)).json()).shared?.["routing.status"];
    assert.deepEqual(heldStatus, override);
  } finally {
    await bridge.close();
  }
});

test("/api/exec update_routing_mod delegates verified release update and reports exit status", async (t) => {
  const modDir = createTestModDir(t);
  const calls = [];
  let shouldFail = false;
  const bridge = createBridgeServer({
    port: 0,
    modDir,
    demo: true,
    statusProbe: false,
    syncRoutingMod: async (opts) => {
      calls.push(opts);
      if (shouldFail) throw new Error("checksum mismatch");
      return { repo: opts.repo, ref: opts.ref, destDir: opts.dest, version: "0.8.0", verified: true };
    },
  });
  const addr = await bridge.listen();
  const base = `http://${addr.host}:${addr.port}`;
  const updateScript = [
    "set -eu",
    `H='${bridge.appHome}'`,
    "V='0.8.0'",
    'U="https://github.com/dorokuma/herdr-magpie/releases/download/v$V/herdr-magpie-$V.tar.gz"',
    'T=$(mktemp -d)',
    'get 120 "$T/pkg.tgz" "$U"',
    'get 20 "$T/pkg.sha256" "$U.sha256"',
    '[ -n "$WANT" ] && [ "$WANT" = "$GOT" ] || { echo "checksum mismatch" >&2; exit 1; }',
  ].join("\n");

  try {
    const okRes = await fetch(`${base}/api/exec`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Alma-Magpie-Token": bridge.sessionToken,
      },
      body: JSON.stringify({ cmd: "sh", args: ["-c", updateScript] }),
    });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.code, 0);
    assert.match(okBody.stdout, /Updated herdr-magpie to v0\.8\.0/);
    assert.deepEqual(calls[0], {
      repo: "dorokuma/herdr-magpie",
      ref: "v0.8.0",
      dest: modDir,
      requireChecksum: true,
    });

    shouldFail = true;
    const failRes = await fetch(`${base}/api/exec`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Alma-Magpie-Token": bridge.sessionToken,
      },
      body: JSON.stringify({ cmd: "sh", args: ["-c", updateScript] }),
    });
    assert.equal(failRes.status, 200);
    const failBody = await failRes.json();
    assert.equal(failBody.code, 1);
    assert.match(failBody.stderr, /checksum mismatch/);
  } finally {
    await bridge.close();
  }
});

test("bridge server tracks sidebar client lifecycle via SSE and /api/client-state", async (t) => {
  const modDir = createTestModDir(t);
  const bridge = createBridgeServer({ port: 0, modDir, demo: true, statusProbe: false });
  const addr = await bridge.listen();
  const base = `http://${addr.host}:${addr.port}`;

  const dec = new TextDecoder();
  const openSse = async (query = "") => {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/events${query}`, { signal: ctrl.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    return {
      ctrl,
      reader,
      async readUntil(pred) {
        let buf = "";
        for (let i = 0; i < 20; i += 1) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          if (pred(buf)) return buf;
        }
        assert.fail(`Timed out waiting for SSE chunk, saw: ${buf}`);
      },
      async close() {
        ctrl.abort();
        try { await reader.cancel(); } catch {}
      },
    };
  };

  const postClientState = (body, token = bridge.sessionToken) => fetch(`${base}/api/client-state`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { "X-Alma-Magpie-Token": token } : {}),
    },
    body: JSON.stringify(body),
  });

  try {
    const initialStatus = await (await fetch(`${base}/api/status`)).json();
    assert.equal(initialStatus.sidebarActive, false);

    // Observer SSE client (plugin) starts with sidebarActive: false
    const observer = await openSse();
    t.after(() => observer.close());
    const initChunk = await observer.readUntil((s) => s.includes("event: init"));
    assert.match(initChunk, /"sidebarActive":false/);

    // Token enforcement on /api/client-state
    const unauth = await postClientState({ clientId: "s1", kind: "sidebar", visible: true }, "");
    assert.equal(unauth.status, 403);

    // Floating client must never flip sidebarActive to true
    const floatingSse = await openSse("?kind=floating&clientId=f1&visible=1");
    t.after(() => floatingSse.close());
    await floatingSse.readUntil((s) => s.includes("event: init"));
    assert.equal((await (await fetch(`${base}/api/status`)).json()).sidebarActive, false);

    // Sidebar client connecting visibly WITH valid token flips sidebarActive -> true and broadcasts event: sidebar
    const spoofedSidebar = await openSse("?kind=sidebar&clientId=spoof&visible=1");
    t.after(() => spoofedSidebar.close());
    await spoofedSidebar.readUntil((s) => s.includes("event: init"));
    assert.equal((await (await fetch(`${base}/api/status`)).json()).sidebarActive, false);

    const sidebar1 = await openSse(`?kind=sidebar&clientId=s1&visible=1&token=${encodeURIComponent(bridge.sessionToken)}`);
    t.after(() => sidebar1.close());
    await sidebar1.readUntil((s) => s.includes("event: init"));
    const onChunk = await observer.readUntil((s) => s.includes("event: sidebar") && s.includes('"active":true'));
    assert.match(onChunk, /"active":true/);
    assert.equal((await (await fetch(`${base}/api/status`)).json()).sidebarActive, true);

    // Toggling visibility false -> broadcasts active: false; back to true -> active: true
    assert.equal((await (await postClientState({ clientId: "s1", kind: "sidebar", visible: false })).json()).sidebarActive, false);
    await observer.readUntil((s) => s.includes("event: sidebar") && s.includes('"active":false'));
    assert.equal((await (await postClientState({ clientId: "s1", kind: "sidebar", visible: true })).json()).sidebarActive, true);
    await observer.readUntil((s) => s.includes("event: sidebar") && s.includes('"active":true'));

    // Multi-client: s1 becomes hidden while s2 stays visible -> stays true until s2 closes
    assert.equal((await (await postClientState({ clientId: "s1", kind: "sidebar", visible: false })).json()).sidebarActive, false);
    await observer.readUntil((s) => s.includes("event: sidebar") && s.includes('"active":false'));

    const sidebar2 = await openSse(`?kind=sidebar&clientId=s2&visible=1&token=${encodeURIComponent(bridge.sessionToken)}`);
    t.after(() => sidebar2.close());
    await sidebar2.readUntil((s) => s.includes("event: init"));
    await observer.readUntil((s) => s.includes("event: sidebar") && s.includes('"active":true'));

    await sidebar2.close();
    await observer.readUntil((s) => s.includes("event: sidebar") && s.includes('"active":false'));
    assert.equal((await (await fetch(`${base}/api/status`)).json()).sidebarActive, false);

    // s1 becomes visible again, then disconnects -> drops immediately to false
    assert.equal((await (await postClientState({ clientId: "s1", kind: "sidebar", visible: true })).json()).sidebarActive, true);
    await observer.readUntil((s) => s.includes("event: sidebar") && s.includes('"active":true'));

    await sidebar1.close();
    await observer.readUntil((s) => s.includes("event: sidebar") && s.includes('"active":false'));
    assert.equal((await (await fetch(`${base}/api/status`)).json()).sidebarActive, false);
  } finally {
    await bridge.close();
  }
});

test("v0.17.0 parity: writefile enforces 0600 + CAS on .gw-auth files and probe falls back on 403 / skips aside windows", async (t) => {
  const appHome = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-parity-"));
  const modDir = path.join(appHome, "mods", "routing");
  fs.mkdirSync(modDir, { recursive: true });
  fs.writeFileSync(path.join(modDir, "main.js"), 'import { View } from "gpui-kit"; import { appHome } from "herdr"; export default class Routing extends View {}');
  t.after(() => fs.rmSync(appHome, { recursive: true, force: true }));
  let serveTrace = false;
  const mockMagpie = http.createServer((req, res) => {
    if (req.url?.startsWith("/v1/magpie/trace")) {
      res.writeHead(serveTrace ? 200 : 403, { "Content-Type": "application/json" });
      res.end(serveTrace ? JSON.stringify({ object: "trace", routes: [] }) : JSON.stringify({ error: "forbidden" }));
      return;
    }
    if (req.url === "/v1/magpie/route-events/snapshot") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        cursor: "2",
        routes: [
          { id: "a1", done: true, status: 500 },
          { id: "a2", done: false },
        ],
      }));
      return;
    }
    if (req.url?.startsWith("/v1/magpie/quotas")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        object: "list",
        data: [
          {
            id: "copilot-1",
            windows: [
              { name: "Chat requests", remaining: 0, aside: true },
              { name: "Premium requests", remaining: 80 },
            ],
          },
        ],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockMagpie.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => mockMagpie.close(() => resolve())));
  const mockAddr = mockMagpie.address();
  const bridge = createBridgeServer({
    port: 0,
    modDir,
    demo: false,
    statusProbe: true,
    magpieBaseUrl: `http://127.0.0.1:${mockAddr.port}`,
    probeIntervalMs: 150,
    quotaProbeIntervalMs: 300,
  });
  const addr = await bridge.listen();
  const base = `http://${addr.host}:${addr.port}`;
  try {
    // 1. writefile writes .gw-auth-test.curl with mode 0o600 and enforces CAS
    const authPath = `${appHome}/mods/routing/.gw-auth-test.curl`;
    const w1 = await fetch(`${base}/api/writefile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: authPath, content: 'header = "Authorization: Bearer tok1"\n', expected: null }),
    });
    assert.equal(w1.status, 200);
    const st = fs.statSync(path.join(modDir, ".gw-auth-test.curl"));
    assert.equal(st.mode & 0o777, 0o600, ".gw-auth file gets 0600 permissions");

    const wConflict = await fetch(`${base}/api/writefile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: authPath, content: "overwrite", expected: null }),
    });
    assert.equal(wConflict.status, 409);

    // 1b. v0.17.1+ data/routing/.gw-auth-*.curl supports write/read (0600 + CAS) and disallowed read returns 403
    const dataAuthPath = `${appHome}/data/routing/.gw-auth-url-1.curl`;
    const dw = await fetch(`${base}/api/writefile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: dataAuthPath, content: 'header = "Authorization: Bearer tok2"\n', expected: null }),
    });
    assert.equal(dw.status, 200);
    const dst = fs.statSync(path.join(appHome, "data", "routing", ".gw-auth-url-1.curl"));
    assert.equal(dst.mode & 0o777, 0o600, "data/routing .gw-auth file gets 0600 permissions");
    const dr = await fetch(`${base}/api/readfile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: dataAuthPath }),
    });
    assert.equal(dr.status, 200);
    assert.equal((await dr.json()).content, 'header = "Authorization: Bearer tok2"\n');
    const badRead = await fetch(`${base}/api/readfile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: `${appHome}/data/routing/secret.txt` }),
    });
    assert.equal(badRead.status, 403, "disallowed /api/readfile path returns 403 instead of 500");

    // 2. probe fallback on trace 403 -> /v1/magpie/route-events/snapshot, skipping aside windows in lowQuota
    let rs = null;
    for (let i = 0; i < 60; i += 1) {
      const s = await (await fetch(`${base}/api/status`)).json();
      if (s.shared?.["routing.status"]?.offline === false) {
        rs = s.shared["routing.status"];
        break;
      }
      await delay(50);
    }
    assert.deepEqual(rs, { offline: false, active: 1, recentErr: true, lowQuota: false });
  } finally {
    await bridge.close();
    serveTrace = false;
  }
});

test("v0.8.4 security: .gw-auth rejects arbitrary curl directives, /api/events checks Sec-Fetch-Site/cap/TTL, /api/exec aborts on disconnect", async (t) => {
  const appHome = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-sec-084-"));
  const modDir = path.join(appHome, "mods", "routing");
  fs.mkdirSync(path.join(appHome, "data", "routing"), { recursive: true });
  fs.mkdirSync(modDir, { recursive: true });
  fs.writeFileSync(path.join(modDir, "main.js"), 'import { View } from "gpui-kit"; export default class Routing extends View {}');
  t.after(() => fs.rmSync(appHome, { recursive: true, force: true }));

  // Slow mock gateway so /api/exec curl long-poll stays open until aborted
  let slowReqClosed = false;
  const slowServer = http.createServer((req, res) => {
    if (req.url?.startsWith("/v1/magpie/trace")) {
      req.on("close", () => { slowReqClosed = true; });
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"object":"trace","routes":[]}');
        }
      }, 5000);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => slowServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => slowServer.close(() => resolve())));
  const slowPort = slowServer.address().port;

  const bridge = createBridgeServer({
    port: 0,
    modDir,
    demo: false,
    statusProbe: false,
    maxSseClients: 4,
    sidebarClientTtlMs: 1000,
  });
  const addr = await bridge.listen();
  const base = `http://${addr.host}:${addr.port}`;
  const openCtrls = [];
  t.after(() => { for (const c of openCtrls) c.abort(); });

  try {
    // 1. Arbitrary directives rejected on /api/writefile
    const authFile = `${appHome}/data/routing/.gw-auth-bad.curl`;
    const badWrite = await fetch(`${base}/api/writefile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: authFile, content: 'output = "/tmp/pwn"\nheader = "Authorization: Bearer x"\n' }),
    });
    assert.equal(badWrite.status, 403);

    // 2. Empty wipe and valid Bearer header accepted on /api/writefile
    const okWrite = await fetch(`${base}/api/writefile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: authFile, content: 'header = "Authorization: Bearer good-tok"\n' }),
    });
    assert.equal(okWrite.status, 200);
    const wipeWrite = await fetch(`${base}/api/writefile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ path: authFile, content: "" }),
    });
    assert.equal(wipeWrite.status, 200);

    // 3. Defense-in-depth: pre-tampered .gw-auth file rejected by /api/exec
    fs.writeFileSync(path.join(appHome, "data", "routing", ".gw-auth-tampered.curl"), 'url = "http://127.0.0.1:1/"\n', { mode: 0o600 });
    const badExec = await fetch(`${base}/api/exec`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({
        cmd: "curl",
        args: ["-sS", "-K", `${appHome}/data/routing/.gw-auth-tampered.curl`, "--", `http://127.0.0.1:${slowPort}/v1/magpie/trace`],
      }),
    });
    assert.equal(badExec.status, 403);

    // 4. Cross-site Sec-Fetch-Site rejected on /api/events
    const crossSite = await fetch(`${base}/api/events`, { headers: { "Sec-Fetch-Site": "cross-site" } });
    assert.equal(crossSite.status, 403);

    // 5. Socket-less sidebarClients TTL automatically expires via background prune timer
    const postState = await fetch(`${base}/api/client-state`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      body: JSON.stringify({ clientId: "orphan-1", kind: "sidebar", visible: true }),
    });
    assert.equal((await postState.json()).sidebarActive, true);
    const obsCtrl = new AbortController();
    openCtrls.push(obsCtrl);
    const obsRes = await fetch(`${base}/api/events`, { signal: obsCtrl.signal });
    const reader = obsRes.body.getReader();
    const dec = new TextDecoder();
    let seenFalse = false;
    const deadline = Date.now() + 3000;
    let buf = "";
    while (Date.now() < deadline && !seenFalse) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      if (buf.includes("event: sidebar") && buf.includes('"active":false')) seenFalse = true;
    }
    assert.equal(seenFalse, true, "orphan socket-less sidebar entry must expire automatically");
    obsCtrl.abort();
    await reader.cancel().catch(() => {});

    // 6. SSE connection cap returns 429
    const streams = [];
    for (let i = 0; i < 4; i += 1) {
      const c = new AbortController();
      openCtrls.push(c);
      const r = await fetch(`${base}/api/events`, { signal: c.signal });
      assert.equal(r.status, 200);
      streams.push(r);
    }
    const capped = await fetch(`${base}/api/events`);
    assert.equal(capped.status, 429);
    for (const c of openCtrls) c.abort();

    // 7. /api/exec aborts child curl when HTTP response disconnects (res.on("close"))
    const execCtrl = new AbortController();
    const execPromise = fetch(`${base}/api/exec`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Alma-Magpie-Token": bridge.sessionToken },
      signal: execCtrl.signal,
      body: JSON.stringify({
        cmd: "curl",
        args: ["-sS", "--max-time", "10", "--", `http://127.0.0.1:${slowPort}/v1/magpie/trace`],
      }),
    }).catch(() => null);
    await delay(200);
    execCtrl.abort();
    await execPromise;
    let closedInTime = false;
    for (let i = 0; i < 20; i += 1) {
      if (slowReqClosed) { closedInTime = true; break; }
      await delay(50);
    }
    assert.equal(closedInTime, true, "POST /api/exec must abort spawned curl promptly on client disconnect");
  } finally {
    await bridge.close();
  }
});

test("v0.8.4 probeMagpieOnce supports multi-gateway config.json and loopback/HTTPS Bearer auth only", async (t) => {
  const modDir = createTestModDir(t);
  let seenAuth = null;
  const mockGw = http.createServer((req, res) => {
    seenAuth = req.headers.authorization || "";
    if (req.url?.startsWith("/v1/magpie/trace")) {
      res.writeHead(seenAuth === "Bearer gw-secret" ? 200 : 401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "trace", routes: [{ id: "r1", done: false }] }));
      return;
    }
    if (req.url?.startsWith("/v1/magpie/quotas")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => mockGw.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => mockGw.close(() => resolve())));
  const gwPort = mockGw.address().port;

  fs.writeFileSync(path.join(modDir, "config.json"), JSON.stringify({
    activeGatewayId: "gw-auth",
    gateways: [
      { id: "local", name: "Local" },
      { id: "gw-auth", name: "AuthGW", baseUrl: `http://127.0.0.1:${gwPort}`, apiKey: "gw-secret" },
    ],
  }));

  const bridge = createBridgeServer({ port: 0, modDir, demo: false, statusProbe: true, probeIntervalMs: 200 });
  const addr = await bridge.listen();
  const base = `http://${addr.host}:${addr.port}`;
  try {
    let rs = null;
    for (let i = 0; i < 40; i += 1) {
      const s = await (await fetch(`${base}/api/status`)).json();
      if (s.shared?.["routing.status"]?.offline === false) {
        rs = s.shared["routing.status"];
        break;
      }
      await delay(50);
    }
    assert.equal(seenAuth, "Bearer gw-secret");
    assert.deepEqual(rs, { offline: false, active: 1, recentErr: false, lowQuota: false });
  } finally {
    await bridge.close();
  }
});
