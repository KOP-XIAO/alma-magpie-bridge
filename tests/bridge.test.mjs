import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isLoopbackHostHeader,
  isLoopbackOrigin,
  rewriteModImports,
  validateExecRequest,
  validateReadFilePath,
} from "../src/host-guard.mjs";
import { createBridgeServer } from "../src/server.mjs";
import { resolveNodeBinary } from "../src/service-manager.mjs";
import { syncRoutingMod } from "../src/mod-sync.mjs";
import { createTestModDir } from "./fixture.mjs";

test("rewriteModImports transforms real mods/routing/main.js host imports cleanly", (t) => {
  const modDir = createTestModDir(t);
  const src = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  const out = rewriteModImports(src);
  assert.match(out, /from "\/shim\/gpui-kit\.mjs"/);
  assert.match(out, /from "\/shim\/gpui-base\.mjs"/);
  assert.match(out, /from "\/shim\/herdr\.mjs"/);
  assert.equal(/from\s+["'](gpui-kit|gpui-base|herdr)["']/.test(out), false);
});

test("validateReadFilePath scopes reads to modDir and blocks directory traversal", (t) => {
  const modDir = createTestModDir(t);
  const home = path.dirname(path.dirname(modDir));
  assert.equal(validateReadFilePath(`${home}/mods/routing/demo.json`, modDir, home), path.resolve(modDir, "demo.json"));
  assert.equal(validateReadFilePath(`/virtual-home/mods/routing/config.json`, modDir, "/virtual-home"), path.resolve(modDir, "config.json"));
  assert.throws(() => validateReadFilePath(`${modDir}/../outside.txt`, modDir, home), /Access denied/);
  assert.throws(() => validateReadFilePath("/etc/passwd", modDir, home), /Access denied/);
});

test("validateExecRequest allows expected curl/magpie calls and blocks injection", () => {
  const traceCurl = validateExecRequest("curl", ["-sS", "--max-time", "35", "http://127.0.0.1:3425/v1/magpie/trace?after=0"]);
  assert.equal(traceCurl.kind, "spawn");
  assert.equal(traceCurl.bin, "curl");

  const ghCurl = validateExecRequest("curl", [
    "-fsSLI", "--max-time", "10", "-o", "/dev/null", "-w", "%{url_effective}",
    "https://github.com/dorokuma/herdr-magpie/releases/latest",
  ]);
  assert.equal(ghCurl.kind, "spawn");

  const providersSh = validateExecRequest("sh", [
    "-c",
    'if [ -n "$XDG_CONFIG_HOME" ]; then cat "$XDG_CONFIG_HOME/magpie/providers.json" 2>/dev/null; else cat ~/.config/magpie/providers.json 2>/dev/null; fi || true',
  ]);
  assert.equal(providersSh.kind, "read_providers");

  const magpieCli = validateExecRequest("sh", [
    "-c",
    'PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH" magpie \'codex\' \'effort\' \'medium\'',
  ]);
  assert.equal(magpieCli.kind, "spawn");
  assert.deepEqual(magpieCli.args, ["codex", "effort", "medium"]);

  assert.equal(validateExecRequest("sh", ["-c", 'PATH="/usr/bin" magpie profiles; rm -rf /']).kind, "blocked");
  assert.equal(validateExecRequest("sh", ["-c", "cat /etc/passwd"]).kind, "blocked");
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

test("resolveNodeBinary avoids Alma.app bundled runtimes and syncRoutingMod validates repo format", async () => {
  const prev = process.env.ALMA_MAGPIE_NODE;
  process.env.ALMA_MAGPIE_NODE = "/Applications/Alma.app/Contents/MacOS/Alma";
  try {
    const nodeBin = resolveNodeBinary();
    assert.equal(nodeBin.includes("Alma.app/Contents/"), false);
  } finally {
    if (prev === undefined) delete process.env.ALMA_MAGPIE_NODE;
    else process.env.ALMA_MAGPIE_NODE = prev;
  }

  await assert.rejects(() => syncRoutingMod({ repo: "https://evil.com/mod" }), /Invalid --repo/);
  await assert.rejects(() => syncRoutingMod({ repo: "bad;cmd" }), /Invalid --repo/);
});
