import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveModLocation } from "../src/host-guard.mjs";

const SYNTHETIC_MAIN_JS = `import { View, div, svg, image, PathBuilder } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { theme, exec, settings, appHome, readTextFile, notify, setShared, window as herdrWindow } from "herdr";

export default class Routing extends View {
  init(_props, cx) {
    this.demo = false;
    this.loaded = false;
    this.offline = "";
    cx?.spawn?.(async (cx2) => { await this.initTarget(cx2); });
  }
  async initTarget(cx) {
    try {
      const raw = await readTextFile(\`\${appHome()}/mods/routing/config.json\`);
      const cfg = raw ? JSON.parse(raw) : {};
      if (cfg.demo) {
        this.demo = true;
        const dRaw = await readTextFile(\`\${appHome()}/mods/routing/demo.json\`);
        this.demoData = JSON.parse(dRaw || "{}");
        this.loaded = true;
      }
    } catch (_) {}
    cx?.notify?.();
  }
  render() {
    const t = theme();
    const p = PathBuilder.stroke(2).move_to(0, 10).cubic_bezier_to(80, 30, 40, 10, 40, 30).build();
    return v_flex().id("root").size_full().bg(t.surface).text_color(t.foreground)
      .child(h_flex().gap(6).child(svg("mods/routing/icons/magpie.svg").size(14)).child("Magpie"))
      .child(window.paint_path(p, t.accent).absolute().inset_0())
      .child(Scrollbar.vertical("list"))
      .child(div().id("platform").child(herdrWindow().platform));
  }
}
`;

export function createTestModDir(t) {
  const { modDir } = resolveModLocation();
  try {
    fs.accessSync(path.join(modDir, "main.js"), fs.constants.R_OK);
    return modDir;
  } catch (_) { /* fall back to synthetic fixture when unreadable or absent */ }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "alma-magpie-fixture-"));
  const dir = path.join(home, "mods", "routing");
  const iconsDir = path.join(dir, "icons");
  fs.mkdirSync(iconsDir, { recursive: true });
  fs.writeFileSync(path.join(dir, "main.js"), SYNTHETIC_MAIN_JS);
  fs.writeFileSync(path.join(dir, "VERSION"), "0.6.1\n");
  fs.writeFileSync(path.join(dir, "demo.json"), JSON.stringify({ agents: [{ id: "codex" }], accounts: [] }));
  fs.writeFileSync(path.join(iconsDir, "magpie.svg"), '<svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="8" r="6"/></svg>');
  // Minimal 1x1 PNG
  fs.writeFileSync(path.join(iconsDir, "codex-color.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));
  t?.after?.(() => fs.rmSync(home, { recursive: true, force: true }));
  return dir;
}
