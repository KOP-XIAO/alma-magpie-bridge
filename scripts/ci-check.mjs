#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function runStep(label, bin, args) {
  console.log(`\n==> ${label}`);
  const res = spawnSync(bin, args, { cwd: ROOT, stdio: "inherit" });
  if (res.status !== 0) {
    throw new Error(`${label} failed with exit code ${res.status ?? 1}`);
  }
}

// 1. Version sync & hot-reload import hygiene
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "alma-plugin", "manifest.json"), "utf8"));
if (pkg.version !== manifest.version) {
  throw new Error(`Version mismatch: package.json=${pkg.version}, manifest.json=${manifest.version}`);
}
for (const name of fs.readdirSync(path.join(ROOT, "alma-plugin"))) {
  if (!name.endsWith(".js") && !name.endsWith(".mjs")) continue;
  const src = fs.readFileSync(path.join(ROOT, "alma-plugin", name), "utf8");
  if (/\?v=0\./.test(src)) {
    throw new Error(`Hardcoded static ?v=0.* tag found in alma-plugin/${name}`);
  }
}
console.log(`==> Version & import hygiene OK (v${pkg.version})`);

// 2. Node test suite
runStep("Node test suite", process.execPath, ["--test", "tests/*.test.mjs"]);

// 3. macOS Swift static typecheck
if (process.platform === "darwin") {
  runStep("Swift typecheck: FloatingPanel.swift", "xcrun", [
    "--sdk", "macosx", "swiftc", "-typecheck", path.join(ROOT, "native", "FloatingPanel.swift"),
  ]);
  runStep("Swift typecheck: MenuPicker.swift", "xcrun", [
    "--sdk", "macosx", "swiftc", "-typecheck", path.join(ROOT, "native", "MenuPicker.swift"),
  ]);
}
