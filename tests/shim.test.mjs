import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as gpuiKit from "../src/web/gpui-kit.mjs";
import { PathBuilder, View, div, h_flex, v_flex, image, installBrowserStageLayout, mountView, paint_path, patchEntity, patchOne, svg } from "../src/web/gpui-kit.mjs";
import * as gpuiBase from "../src/web/gpui-base.mjs";
import { Input, InputState, ScrollHandle, Scrollbar } from "../src/web/gpui-base.mjs";
import * as herdrShim from "../src/web/herdr.mjs";
import { createTestModDir } from "./fixture.mjs";

const MULTI_IMPORT_RE = /^([ \t]*)import\s+\{([\s\S]*?)\}\s+from\s+["']([^"']+)["'];?/gm;

async function loadModTreeForShimTest(modDir, hostKey, storageKey) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-shim-"));
  fs.writeFileSync(path.join(tmpDir, "package.json"), '{"type":"module"}\n');
  const queue = ["main.js"];
  const visited = new Set();
  while (queue.length) {
    const rel = queue.shift();
    if (visited.has(rel)) continue;
    visited.add(rel);
    const raw = fs.readFileSync(path.join(modDir, rel), "utf8");
    const relImports = [];
    const body = raw.replace(MULTI_IMPORT_RE, (all, indent, names, from) => {
      if (from.startsWith("./")) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), from));
        if (!visited.has(target)) queue.push(target);
        relImports.push(all.trim());
        return "";
      }
      const mapped = names.split(",").map((n) => {
        const m = /^\s*([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)\s*$/.exec(n);
        return m ? `${m[1]}: ${m[2]}` : n;
      }).join(",");
      return `${indent}const {${mapped}} = globalThis[${JSON.stringify(hostKey)}][${JSON.stringify(from)}];`;
    });
    const header = [
      ...relImports,
      `const localStorage = globalThis[${JSON.stringify(storageKey)}];`,
    ].join("\n") + "\n";
    const dest = path.join(tmpDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, header + body);
  }
  const Routing = (await import(pathToFileURL(path.join(tmpDir, "main.js")).href)).default;
  return { Routing, tmpDir };
}

test("PathBuilder converts GPUI cubic_bezier_to(to, c1, c2) to valid SVG cubic path commands", () => {
  const built = PathBuilder.stroke(2.5)
    .move_to(10, 20)
    .cubic_bezier_to(100, 80, 55, 20, 55, 80)
    .line_to(120, 80)
    .build();
  assert.equal(built.mode, "stroke");
  assert.equal(built.width, 2.5);
  assert.equal(built.d, "M 10 20 C 55 20, 55 80, 100 80 L 120 80");

  const vp = paint_path(built, "#34d399").absolute().inset_0().__vnodeData;
  assert.equal(vp.kind, "paint_path");
  assert.equal(vp.pathData.mode, "stroke");
  assert.equal(vp.pathData.d, built.d);
  assert.equal(vp.pathData.color, "#34d399");

  const filled = PathBuilder.fill()
    .add_polygon([[0, 0], [10, 2], [10, 8], [0, 10]], true)
    .build();
  assert.equal(filled.mode, "fill");
  assert.equal(filled.d, "M 0 0 L 10 2 L 10 8 L 0 10 Z");
  const openPoly = PathBuilder.fill().add_polygon([[1, 2], [NaN, 4], [5, 6]], false).build();
  assert.equal(openPoly.d, "M 1 2 L 5 6");

  // Reused <svg data-kind="paint_path"> node switches cleanly between fill and stroke modes
  const doc = makeMockDoc();
  const fillDom = patchOne(null, paint_path(filled, "#5e95d7"), {}, doc, null);
  const pathEl = fillDom.firstElementChild;
  assert.equal(pathEl.getAttribute("fill"), "#5e95d7");
  assert.equal(pathEl.getAttribute("stroke"), "none");
  assert.equal(pathEl.getAttribute("stroke-width"), null);

  const strokeDom = patchOne(fillDom, paint_path(built, "#34d399"), {}, doc, null);
  assert.equal(strokeDom, fillDom);
  assert.equal(pathEl.getAttribute("fill"), "none");
  assert.equal(pathEl.getAttribute("stroke"), "#34d399");
  assert.equal(pathEl.getAttribute("stroke-width"), "2.5");

  patchOne(strokeDom, paint_path(filled, "#eab308"), {}, doc, null);
  assert.equal(pathEl.getAttribute("fill"), "#eab308");
  assert.equal(pathEl.getAttribute("stroke"), "none");
  assert.equal(pathEl.getAttribute("stroke-width"), null);
});

test("mods/routing/main.js executes cleanly against the GPUI shim and renders demo.json tree", async (t) => {
  const modDir = createTestModDir(t);
  const appHome = path.dirname(path.dirname(modDir));

  globalThis.__shimTestHost = {
    "gpui-kit": { View, div, svg, image, PathBuilder },
    "gpui-base": { h_flex, v_flex, Scrollbar, ScrollHandle, Input, InputState },
    herdr: {
      theme: () => ({
        background: "#14161a",
        surface: "#181b20",
        popover: "#181b20",
        canvas: "#111317",
        raised: "#1e2229",
        selected: "#29303d",
        hover: "#242933",
        border: "#2a2f3a",
        foreground: "#eceef2",
        muted: "#9ca3b3",
        dim: "#6b7280",
        accent: "#5e95d7",
        blocked: "#d4b06a",
      }),
      exec: async () => ({ code: 0, stdout: "" }),
      hc: async () => ({ code: 0, stdout: '{"machines":[]}', stderr: "" }),
      settings: () => ({ zoom: 1 }),
      appHome: () => appHome,
      readTextFile: async (p) => {
        if (p.endsWith("config.json")) return JSON.stringify({ demo: true });
        return fs.readFileSync(p, "utf8");
      },
      writeTextFile: async () => null,
      notify: () => {},
      shared: () => undefined,
      setShared: () => null,
      checking: () => false,
      layout: () => ({ type: "pane", content: { mod: "routing" }, hidden: false }),
      props: () => ({}),
      window: () => ({ platform: "macos", visible: true, active: true }),
    },
  };

  const store = new Map();
  globalThis.__shimTestStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };

  const { Routing, tmpDir } = await loadModTreeForShimTest(modDir, "__shimTestHost", "__shimTestStorage");

  try {
    const view = new Routing();
    const cx = {
      notify: () => {},
      stop_propagation: () => {},
      sleep: async () => {},
      spawn: () => {},
      focus_handle: () => ({ focus() {}, is_focused() { return false; }, release() {} }),
      timer: { every: () => ({ cancel() {} }), after: () => ({ cancel() {} }) },
    };
    view.init({}, cx);
    await view.initTarget(cx);
    assert.equal(view.demo, true);
    assert.equal(view.loaded, true);

    const rendered = view.render(cx);
    const data = rendered.__vnodeData;
    assert.equal(data.__vnode, true);
    assert.ok(data.children.length > 0);
    view.close?.();
  } finally {
    delete globalThis.__shimTestHost;
    delete globalThis.__shimTestStorage;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function makeMockDoc() {
  class MockStyle {
    constructor() { this._map = {}; }
    setProperty(k, v) { this._map[k] = v; }
    getPropertyValue(k) { return this._map[k] || ""; }
    removeProperty(k) { delete this._map[k]; }
  }
  class MockEl {
    constructor(tag) {
      this.nodeType = 1;
      this.nodeName = tag.toUpperCase();
      this.attrs = {};
      this.style = new MockStyle();
      this.childNodes = [];
      this.parentNode = null;
      this.scrollTop = 0;
      this.listeners = {};
    }
    set id(v) { this.attrs.id = v; }
    get id() { return this.attrs.id || ""; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 600 }; }
    get firstElementChild() { return this.childNodes.find((c) => c.nodeType === 1) || null; }
    appendChild(node) { return this.insertBefore(node, null); }
    replaceChild(next, prev) {
      const idx = this.childNodes.indexOf(prev);
      if (idx >= 0) {
        prev.parentNode = null;
        next.parentNode = this;
        this.childNodes[idx] = next;
      }
      return prev;
    }
    focus() {}
    blur() {}
    insertBefore(node, ref) {
      if (node.parentNode) {
        const oldIdx = node.parentNode.childNodes.indexOf(node);
        if (oldIdx >= 0) node.parentNode.childNodes.splice(oldIdx, 1);
      }
      node.parentNode = this;
      if (!ref) this.childNodes.push(node);
      else {
        const idx = this.childNodes.indexOf(ref);
        if (idx >= 0) this.childNodes.splice(idx, 0, node);
        else this.childNodes.push(node);
      }
      return node;
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
      this.parentNode = null;
    }
  }
  return {
    createElement: (tag) => new MockEl(tag),
    createElementNS: (_ns, tag) => new MockEl(tag),
    createTextNode: (txt) => ({ nodeType: 3, nodeValue: txt, remove() {} }),
    getElementById: () => null,
  };
}

test("patchOne preserves keyed DOM identity and scrollTop across updates", () => {
  const doc = makeMockDoc();
  const buildTree = (count) => v_flex().id("root")
    .child(v_flex().id("requests-list").overflow_y_scrollbar()
      .children(Array.from({ length: count }, (_, i) => div().id(`row-${i}`).child(`Item ${i}`))));

  const el1 = patchOne(null, buildTree(3), { notify: () => {} }, doc, null);
  const listEl = el1.childNodes[0];
  listEl.scrollTop = 140;

  const el2 = patchOne(el1, buildTree(4), { notify: () => {} }, doc, null);
  assert.equal(el2, el1);
  assert.equal(el2.childNodes[0], listEl);
  assert.equal(listEl.scrollTop, 140);
  assert.equal(listEl.childNodes.length, 4);
});

test("rerenders retain tooltip position and release a removed hover target", () => {
  const doc = makeMockDoc();
  const tip = doc.createElement("div");
  const classes = new Set();
  tip.classList = { add: c => classes.add(c), remove: c => classes.delete(c) };
  doc.documentElement = { clientWidth: 800, clientHeight: 1200 };
  doc.getElementById = id => id === "gpui-tooltip" ? tip : null;
  const container = { replaceChildren: el => { container.root = el; } };
  let label = "Remaining quota";
  let visible = true;
  const mounted = mountView(container, () => div().child(visible ? div().id("provider").tooltip(label) : null), {}, doc);
  mounted.renderOnce();
  const chip = container.root.childNodes[0];
  Object.defineProperty(chip, "isConnected", { get: () => Boolean(chip.parentNode) });
  // Moving before entering or with an uninitialized pointer must not throw.
  chip.listeners.pointermove[0]({ clientX: 100, clientY: 100 });
  chip.listeners.pointerenter[0]({ clientX: 180, clientY: 300 });
  assert.equal(tip.style.top, "314px");
  label = "Quota updated";
  mounted.renderOnce();
  assert.equal(tip.textContent, label);
  assert.equal(tip.style.top, "314px");
  assert.equal(tip.style.left, "190px");
  visible = false;
  mounted.renderOnce();
  assert.equal(classes.has("visible"), false);
});

test("herdr.mjs exports window(), checking(), props(), hc(), writeTextFile(), and layout() matching document.hidden", async () => {
  const prev = globalThis.__ALMA_MAGPIE_BOOT__;
  const hadDoc = "document" in globalThis;
  const prevDoc = globalThis.document;
  globalThis.__ALMA_MAGPIE_BOOT__ = { appHome: "/tmp/herdr-home", token: "tok123" };
  try {
    assert.equal(herdrShim.appHome(), "/tmp/herdr-home");
    assert.deepEqual(herdrShim.window(), { platform: "macos", visible: true, active: true });
    assert.equal(herdrShim.checking(), false);
    assert.deepEqual(herdrShim.props(), {});
    assert.deepEqual(await herdrShim.hc(["machine", "ls", "--json"]), { code: 0, stdout: '{"machines":[]}', stderr: "" });
    assert.deepEqual(herdrShim.layout(), {
      type: "pane",
      content: { mod: "routing" },
      hidden: false,
    });

    globalThis.document = { hidden: false, hasFocus: () => false };
    assert.deepEqual(herdrShim.window(), { platform: "macos", visible: true, active: true });
    assert.equal(herdrShim.layout().hidden, false);

    globalThis.document = { hidden: true, hasFocus: () => true };
    assert.deepEqual(herdrShim.window(), { platform: "macos", visible: false, active: false });
    assert.equal(herdrShim.layout().hidden, true);
  } finally {
    if (hadDoc) globalThis.document = prevDoc;
    else delete globalThis.document;
    if (prev === undefined) delete globalThis.__ALMA_MAGPIE_BOOT__;
    else globalThis.__ALMA_MAGPIE_BOOT__ = prev;
  }
});

test("herdr.mjs readTextFile preserves structured ENOENT error code on 404", async (t) => {
  const prev = globalThis.__ALMA_MAGPIE_BOOT__;
  globalThis.__ALMA_MAGPIE_BOOT__ = { appHome: "/tmp/herdr-home", token: "tok123" };
  t.mock.method(globalThis, "fetch", async () => Response.json(
    { error: "ENOENT: no such file or directory", code: "ENOENT" },
    { status: 404 }
  ));
  try {
    await assert.rejects(
      () => herdrShim.readTextFile("/tmp/herdr-home/mods/routing/config.json"),
      (err) => err instanceof Error && err.code === "ENOENT"
    );
  } finally {
    if (prev === undefined) delete globalThis.__ALMA_MAGPIE_BOOT__;
    else globalThis.__ALMA_MAGPIE_BOOT__ = prev;
  }
});

test("shim modules export every symbol imported by herdr-magpie routing mod", (t) => {
  const hostMap = {
    "gpui-kit": gpuiKit,
    "gpui-base": gpuiBase,
    herdr: herdrShim,
  };
  const candidateDirs = [
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "herdr-magpie", "mods", "routing"),
    createTestModDir(t),
  ];
  const checkedPaths = [];
  for (const modDir of candidateDirs) {
    if (!fs.existsSync(modDir)) continue;
    for (const entry of fs.readdirSync(modDir)) {
      if (!entry.endsWith(".js")) continue;
      const modPath = path.join(modDir, entry);
      checkedPaths.push(modPath);
      const src = fs.readFileSync(modPath, "utf8");
      const re = /^\s*import\s+\{([\s\S]*?)\}\s+from\s+["']([^"']+)["'];?/gm;
      let m;
      while ((m = re.exec(src)) !== null) {
        if (m[2].startsWith("./")) continue;
        const modExports = hostMap[m[2]];
        assert.ok(modExports, `Unexpected host module ${m[2]} in ${modPath}`);
        for (const part of m[1].split(",")) {
          const cleaned = part.trim();
          if (!cleaned) continue;
          const origName = cleaned.split(/\s+as\s+/)[0].trim();
          assert.ok(origName in modExports, `${modPath} imports missing symbol "${origName}" from "${m[2]}"`);
        }
      }
    }
  }
  assert.ok(checkedPaths.length > 0);
});

test("Scrollbar spacer is pointer-transparent and annotateSemanticRoles tags rows and quota titles", () => {
  const sb = Scrollbar.vertical("quota-body").__vnodeData;
  assert.equal(sb.className, "gpui-scrollbar");
  assert.equal(sb.style.pointerEvents, "none");

  const doc = makeMockDoc();
  const tree = v_flex().id("root")
    .child(h_flex().id("quota-prov-hdr-codex")
      .child(div().child("▾"))
      .child(div().flex_1().child("Codex")))
    .child(h_flex()
      .child(div().child("codex"))
      .child(div().child("→"))
      .child(div().child("acct-1"))
      .child(div().border(1).bg("#111").child("gpt-5"))
      .child(div().flex_1())
      .child(div().id("req-dot-42"))
      .child(div().child("12:34:56")));

  const root = patchOne(null, tree, { notify: () => {} }, doc, null);
  const provHdr = root.childNodes[0];
  assert.equal(provHdr.childNodes[1].getAttribute("data-magpie-role"), "quota-title");

  const reqHdr = root.childNodes[1];
  assert.equal(reqHdr.getAttribute("data-magpie-role"), "req-header");
  assert.equal(reqHdr.childNodes[0].getAttribute("data-magpie-role"), "req-agent");
  assert.equal(reqHdr.childNodes[2].getAttribute("data-magpie-role"), "req-account");
  assert.equal(reqHdr.childNodes[3].getAttribute("data-magpie-role"), "req-badge");
  assert.equal(reqHdr.childNodes[6].getAttribute("data-magpie-role"), "req-time");
});

test("gpui-kit preserves sub-11px text sizes, builds transitions, and forwards cx.open_url in events", () => {
  const small = div().text_size(9.5).__vnodeData;
  assert.equal(small.style.fontSize, "9.5px");
  assert.equal(div().text_size(9).__vnodeData.style.fontSize, "9px");

  const animated = div()
    .transition("opacity", { duration: 150 })
    .transition("bg", { duration: 200, easing: "linear" })
    .__vnodeData;
  assert.equal(animated.style.transition, "opacity 150ms ease, background-color 200ms linear");

  const opened = [];
  const doc = makeMockDoc();
  const node = div().id("release-link").on_click((_e, cx2) => {
    cx2.open_url("https://github.com/dorokuma/herdr-magpie/releases");
  });
  const el = patchOne(null, node, { notify: () => {}, open_url: (u) => opened.push(u) }, doc, null);
  el.listeners.click[0]({ button: 0, clientX: 5, clientY: 5, detail: 1, stopPropagation() {}, preventDefault() {} });
  assert.deepEqual(opened, ["https://github.com/dorokuma/herdr-magpie/releases"]);
});

test("modular v0.16.7 progressive brand hover, StageView entity, gateway form inputs, and release notes link work through the shim", async () => {
  const siblingMod = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..", "..", "herdr-magpie", "mods", "routing", "main.js"
  );
  if (!fs.existsSync(siblingMod)) return;

  const modDir = path.dirname(siblingMod);
  const appHome = path.dirname(path.dirname(modDir));
  const store = new Map();
  globalThis.__shimTestStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  globalThis.__shimTestHost = {
    "gpui-kit": { View, div, svg, image, PathBuilder },
    "gpui-base": { h_flex, v_flex, Scrollbar, ScrollHandle, Input, InputState },
    herdr: {
      theme: () => ({
        background: "#f6f7f9", surface: "#f6f7f9", popover: "#ffffff", canvas: "#ffffff", raised: "#eef0f4",
        selected: "#dde6f5", hover: "#e7ebf1", border: "#d8dee6",
        foreground: "#171a21", muted: "#586070", dim: "#626d7e",
        accent: "#2d6cdf", blocked: "#c08428",
      }),
      exec: async () => ({ code: 0, stdout: "" }),
      hc: async () => ({ code: 0, stdout: '{"machines":[]}', stderr: "" }),
      settings: () => ({ zoom: 1 }),
      appHome: () => appHome,
      readTextFile: async (p) => {
        if (p.endsWith("config.json")) return JSON.stringify({ demo: true });
        return fs.readFileSync(p, "utf8");
      },
      writeTextFile: async () => null,
      notify: () => {},
      shared: () => undefined,
      setShared: () => null,
      window: () => ({ platform: "macos", visible: true, active: true }),
      checking: () => false,
      layout: () => ({ type: "pane", content: { mod: "routing" }, hidden: false }),
      props: () => ({}),
    },
  };

  const { Routing, tmpDir } = await loadModTreeForShimTest(modDir, "__shimTestHost", "__shimTestStorage");

  try {
    const view = new Routing();
    const afterTasks = [];
    const openedUrls = [];
    const cx = {
      notify: () => {},
      stop_propagation: () => {},
      open_url: (u) => openedUrls.push(u),
      write_to_clipboard: () => {},
      focus_handle: () => ({ focus() {}, is_focused() { return false; }, release() {} }),
      new(ViewClass, initProps = {}) {
        const inst = new ViewClass();
        const ent = {
          __gpuiEntity: true,
          view: inst,
          props: initProps,
          _cx: cx,
          set_props(next) { inst.update?.(next, cx); },
          release() { inst.close?.(); },
        };
        inst.init?.(initProps, cx);
        return ent;
      },
      sleep: async () => {},
      spawn: () => {},
      timer: {
        every: () => ({ cancel() {} }),
        after: (ms, fn) => {
          const task = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } };
          afterTasks.push(task);
          return task;
        },
      },
    };
    view.init({}, cx);
    await view.initTarget(cx);
    assert.ok(view._stageEntity?.__gpuiEntity, "StageView child entity should mount via cx.new");
    view.demo = false;
    view.configReady = true;
    view.modVersion = "0.16.7";
    view.relNotes = { items: [{ version: "0.16.7", notes: ["Modular routing"] }], fetchedAt: Date.now(), triedAt: Date.now(), fails: 0 };

    view.hoverBrand("title", true, cx);
    assert.equal(view.brandStage, "ver");
    view.hoverBrand("slot", true, cx);
    assert.equal(view.brandStage, "pill");

    const cardTask = afterTasks.find((t) => t.ms === 250);
    assert.ok(cardTask);
    cardTask.fn(cx);
    assert.equal(view.brandStage, "card");

    const findVNode = (vn, id) => {
      const d = vn?.__vnodeData || vn;
      if (!d || typeof d !== "object") return null;
      if (d.id === id) return d;
      for (const c of d.children || []) {
        const hit = findVNode(c, id);
        if (hit) return hit;
      }
      return null;
    };

    const tree = view.render(cx);
    const notesLink = findVNode(tree, "brand-notes-link");
    assert.ok(notesLink?.events?.click);
    notesLink.events.click({ stop_propagation() {} }, cx);
    assert.deepEqual(openedUrls, ["https://github.com/dorokuma/herdr-magpie/releases"]);

    // Verify retained StageView entity + gateway popover Input render cleanly to DOM
    const doc = makeMockDoc();
    view.toggleGatewayMenu(cx);
    view.openAddGatewayForm(cx);
    const domRoot = patchOne(null, view.render(cx), cx, doc, null);
    assert.ok(domRoot);
    assert.equal(patchEntity(view._stageEntity), true);

    // Ensure StageView and StageAnimView render cleanly with zero errors across all 3 styles
    for (const style of ["stream", "magpie", "minimal"]) {
      view.stageStyle = style;
      view._stageEntity.view.render(cx);
      assert.equal(view._stageRenderError || null, null, `${style} stage static render error`);
      if (view._stageAnimEntity) {
        view._stageAnimEntity.view.render(cx);
        assert.equal(view._stageAnimRenderError || null, null, `${style} stage anim render error`);
      }
    }

    view.hoverBrand("slot", false, cx);
    view.hoverBrand("title", false, cx);
    const leaveTask = afterTasks.find((t) => t.ms === 180);
    assert.ok(leaveTask);
    view.resetBrandZone();
    assert.equal(leaveTask.cancelled, true);
    view.close?.();
  } finally {
    delete globalThis.__shimTestHost;
    delete globalThis.__shimTestStorage;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("installBrowserStageLayout measures accurately and uses water-filling fair share on narrow viewports", () => {
  const mkView = (accounts) => ({
    size: { width: 246 },
    accounts,
    agents: [{ id: "codex" }],
    estTextW(str, px) { return Math.ceil(String(str).length * px * 0.65); },
    acctPillLayout(W, agentW = 76) {
      const BORDER = 2, PAD_X = 5, SEP_GAP = 4, SEP_W = 1, DIVIDER_W = 9;
      const ax = W < 280 ? 2 : 5;
      const minSky = Math.max(48, Math.round(W * 0.18));
      const maxAcctW = Math.min(280, Math.max(92, W - 2 * ax - agentW - minSky));
      const rows = this.accounts.map((a) => ({
        a,
        name: a.name,
        model: a.model || "",
        nameW: this.estTextW(a.name, 11, true),
        modelW: a.model ? this.estTextW(a.model, 9.5, false) : 0,
        fullNeed: 140,
        rowNameMax: 40,
        rowModelMax: 57,
        nameTxt: "Chat…",
        modelTxt: a.model || "",
      }));
      const pillW = Math.max(64, Math.min(maxAcctW, 140));
      const sx = Math.max(ax + agentW + minSky, W - ax - pillW);
      const acctW = Math.max(64, Math.min(pillW, W - ax - sx));
      return { BORDER, PAD_X, SEP_GAP, SEP_W, DIVIDER_W, ax, agentW, minSky, maxAcctW, pillW: acctW, sx, acctW, sky: sx - (ax + agentW), rows };
    },
  });

  // Realistic SF Pro Text widths
  const sfMeasure = (str, px) => {
    const widths = {
      "ChatGPT|11": 43,
      "gpt-6.2-astra|9.5": 54,
      "MyLongRelaySite|11": 88,
      "gpt-6.1-sol|9.5": 48,
      "SoloSeat|11": 48,
    };
    return widths[`${str}|${px}`] ?? Math.ceil(String(str).length * px * 0.52);
  };

  // 1. Narrow W=246: maxAcctW = 246 - 4 - 76 - 48 = 118. ChatGPT (43) + gpt-6.2-astra (54) + 21 chrome = 118 -> full fit!
  const v246 = installBrowserStageLayout(mkView([{ key: "c1", name: "ChatGPT", model: "gpt-6.2-astra" }]), sfMeasure);
  const lay246 = v246.acctPillLayout(246, 76);
  assert.equal(lay246.acctW, 118);
  assert.equal(lay246.rows[0].rowNameMax, 43);
  assert.equal(lay246.rows[0].rowModelMax, 54);
  assert.equal(lay246.rows[0].nameTxt, "ChatGPT");
  assert.equal(lay246.rows[0].modelTxt, "gpt-6.2-astra");

  // 2. Ultra-narrow W=220: maxAcctW = 220 - 4 - 76 - 48 = 92; rowInnerW = 71; halfModel=36, halfName=35
  // Both nameW(43) > 35 and modelW(54) > 36 -> balanced water-filling 35 / 36, full strings for native .truncate()
  const lay220 = v246.acctPillLayout(220, 76);
  assert.equal(lay220.acctW, 92);
  assert.equal(lay220.rows[0].rowNameMax, 35);
  assert.equal(lay220.rows[0].rowModelMax, 36);
  assert.equal(lay220.rows[0].nameTxt, "ChatGPT");
  assert.equal(lay220.rows[0].modelTxt, "gpt-6.2-astra");

  // 3. Long custom relay + shorter model at W=270 (maxAcctW=141, rowInnerW=120, halfModel=60, halfName=60):
  // modelW(48) <= 60 -> model gets exact 48 and long relay absorbs remaining 72!
  const vRelay = installBrowserStageLayout(mkView([
    { key: "r1", name: "MyLongRelaySite", model: "gpt-6.1-sol" },
    { key: "s1", name: "SoloSeat", model: "" },
  ]), sfMeasure);
  const layRelay = vRelay.acctPillLayout(270, 76);
  assert.equal(layRelay.rows[0].rowModelMax, 48);
  assert.equal(layRelay.rows[0].rowNameMax, layRelay.acctW - 21 - 48);
  assert.equal(layRelay.rows[0].nameTxt, "MyLongRelaySite");
  assert.equal(layRelay.rows[1].rowModelMax, 0);
  assert.equal(layRelay.rows[1].nameTxt, "SoloSeat");
  assert.equal(layRelay.rows[1].modelTxt, "");
});

test("src/web/index.html aligns theme pill with alerts toggle and styles overlays", () => {
  const htmlPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "web", "index.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  assert.equal(/#refresh-all\s*\{[^}]*margin-right/i.test(html), false);
  assert.match(html, /#toggle-alerts\s*\{[^}]*margin-right:\s*46px/i);
  assert.match(html, /#agent-hover-card[\s\S]*#acct-hover-card[\s\S]*pointer-events:\s*none/i);
  assert.match(html, /#magpie-viewport:has\(#quota-hover-card,\s*#agent-hover-card,\s*#acct-hover-card,\s*#brand-notes-card\)\s+#gpui-tooltip/);
  assert.match(html, /#brand-notes-zone\s*\{[^}]*z-index:\s*\d+/i);
  assert.match(html, /#stage\s+\[id\^="acct-plan-"\]\s*\{[^}]*pointer-events:\s*none/i);
  assert.match(html, /\[data-magpie-role="req-time"\][\s\S]*font-variant-numeric:\s*tabular-nums/i);
});

test("gpui-kit.mjs supports font_family and font_weight builder methods", () => {
  const doc = makeMockDoc();
  const container = { replaceChildren: el => { container.root = el; } };
  const mounted = mountView(container, () =>
    div().id("req-time-1").font_family("JetBrains Mono").font_weight(500).child("10:31:14"), {}, doc);
  mounted.renderOnce();
  assert.match(container.root.style.fontFamily, /^"JetBrains Mono"/);
  assert.equal(container.root.style.fontWeight, "500");
});

test("patchOne clears stroke-linecap/linejoin on stroke->fill and disconnects nested ResizeObservers on removal", () => {
  const doc = makeMockDoc();
  const strokePath = PathBuilder.stroke(2).move_to(0, 0).line_to(10, 10).build();
  const fillPath = PathBuilder.fill().add_polygon([[0, 0], [10, 0], [5, 10]], true).build();
  const el = patchOne(null, paint_path(strokePath, "#112233"), {}, doc, null);
  const pathEl = el.firstElementChild;
  assert.equal(pathEl.getAttribute("stroke-linecap"), "round");
  assert.equal(pathEl.getAttribute("stroke-linejoin"), "round");
  patchOne(el, paint_path(fillPath, "#445566"), {}, doc, null);
  assert.equal(pathEl.getAttribute("stroke-linecap"), null);
  assert.equal(pathEl.getAttribute("stroke-linejoin"), null);

  let disconnected = 0;
  const parent = patchOne(null, v_flex().id("root").child(
    v_flex().id("stage-card").child(div().id("stage").child("ok")),
  ), {}, doc, null);
  const stageEl = parent.childNodes[0].childNodes[0];
  stageEl.__gpuiResizeObserver = { disconnect() { disconnected += 1; } };
  patchOne(parent, v_flex().id("root"), {}, doc, null);
  assert.equal(disconnected, 1);
  assert.equal(stageEl.__gpuiResizeObserver, undefined);
});
