import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PathBuilder, View, div, h_flex, v_flex, image, mountView, paint_path, patchOne, svg } from "../src/web/gpui-kit.mjs";
import { Scrollbar } from "../src/web/gpui-base.mjs";
import * as herdrShim from "../src/web/herdr.mjs";
import { createTestModDir } from "./fixture.mjs";

test("PathBuilder converts GPUI cubic_bezier_to(to, c1, c2) to valid SVG cubic path commands", () => {
  const built = PathBuilder.stroke(2.5)
    .move_to(10, 20)
    .cubic_bezier_to(100, 80, 55, 20, 55, 80)
    .line_to(120, 80)
    .build();
  assert.equal(built.width, 2.5);
  assert.equal(built.d, "M 10 20 C 55 20, 55 80, 100 80 L 120 80");

  const vp = paint_path(built, "#34d399").absolute().inset_0().__vnodeData;
  assert.equal(vp.kind, "paint_path");
  assert.equal(vp.pathData.d, built.d);
  assert.equal(vp.pathData.color, "#34d399");
});

test("mods/routing/main.js executes cleanly against the GPUI shim and renders demo.json tree", async (t) => {
  const modDir = createTestModDir(t);
  const src = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  const appHome = path.dirname(path.dirname(modDir));

  globalThis.__shimTestHost = {
    "gpui-kit": { View, div, svg, image, PathBuilder },
    "gpui-base": { h_flex, v_flex, Scrollbar },
    herdr: {
      theme: () => ({
        surface: "#181b20",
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
      settings: () => ({ zoom: 1 }),
      appHome: () => appHome,
      readTextFile: async (p) => {
        if (p.endsWith("config.json")) return JSON.stringify({ demo: true });
        return fs.readFileSync(p, "utf8");
      },
      notify: () => {},
      setShared: () => null,
      window: () => ({ platform: "macos" }),
    },
  };

  const store = new Map();
  globalThis.__shimTestStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };

  const body = 'const localStorage = globalThis.__shimTestStorage;\n'
    + src.replace(/^([ \t]*)import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["'];?/gm,
      (_a, indent, names, from) => {
        const mapped = names.split(",").map((n) => {
          const m = /^\s*([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)\s*$/.exec(n);
          return m ? `${m[1]}: ${m[2]}` : n;
        }).join(",");
        return `${indent}const {${mapped}} = globalThis.__shimTestHost[${JSON.stringify(from)}];`;
      });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-shim-"));
  const modFile = path.join(tmpDir, "main.mjs");
  fs.writeFileSync(modFile, body);

  try {
    const Routing = (await import(pathToFileURL(modFile).href)).default;
    const view = new Routing();
    const cx = {
      notify: () => {},
      stop_propagation: () => {},
      sleep: async () => {},
      spawn: () => {},
      timer: { every: () => 0, after: () => 0 },
    };
    view.init({}, cx);
    await view.initTarget(cx);
    assert.equal(view.demo, true);
    assert.equal(view.loaded, true);

    const rendered = view.render(cx);
    const data = rendered.__vnodeData;
    assert.equal(data.__vnode, true);
    assert.ok(data.children.length > 0);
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

test("herdr.mjs exports window() without shadowing global __ALMA_MAGPIE_BOOT__", () => {
  const prev = globalThis.__ALMA_MAGPIE_BOOT__;
  globalThis.__ALMA_MAGPIE_BOOT__ = { appHome: "/tmp/herdr-home", token: "tok123" };
  try {
    assert.equal(herdrShim.appHome(), "/tmp/herdr-home");
    assert.deepEqual(herdrShim.window(), { platform: "macos" });
  } finally {
    if (prev === undefined) delete globalThis.__ALMA_MAGPIE_BOOT__;
    else globalThis.__ALMA_MAGPIE_BOOT__ = prev;
  }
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
