import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const exec = promisify(execFile);
const readToolbar = ['cu', 'snap', 'com.yetone.alma', '--depth=6', '--all'];
const dockVisible = tree => /^\s*e\d+\s+AXButton "(?:Focus mode \(full-width preview\)|Picture in Picture — float this browser tab on top so you can watch it anywhere|专注模式[^"]*|画中画[^"]*)"\s*$/m.test(tree);

function almaExecutable() {
  if (process.env.ALMA_BIN) return process.env.ALMA_BIN;
  for (const bin of [join(homedir(), '.local/bin/alma'), '/opt/homebrew/bin/alma', '/usr/local/bin/alma']) {
    try { accessSync(bin, constants.X_OK); return bin; } catch { /* Try next installation. */ }
  }
  return 'alma';
}

async function loadFloatingPanelModule() {
  const target = new URL('./floating-panel.mjs', import.meta.url);
  let mtime = '0';
  try { mtime = String(Math.round(statSync(target).mtimeMs)); } catch { /* ignore */ }
  const v = new URL(import.meta.url).searchParams.get('v') || '';
  const cacheKey = v ? `${v}-${mtime}` : mtime;
  return import(`./floating-panel.mjs?v=${encodeURIComponent(cacheKey)}`);
}

// An offscreen Alma webview can report desktop dimensions. Only measure a
// visible, docked Magpie page whose origin matches the requested bridge.
const sizeDir = join(homedir(), 'Library', 'Caches', 'alma-magpie-bridge');
const sizeFile = join(sizeDir, 'last-dock.json');
const sizeCache = {
  async get() { return JSON.parse(await readFile(sizeFile, 'utf8')); },
  async put(size) {
    await mkdir(sizeDir, { recursive: true });
    const tmp = `${sizeFile}.${randomUUID()}`;
    await writeFile(tmp, JSON.stringify(size), { mode: 0o600 });
    await rename(tmp, sizeFile);
  },
};

function validSize(size) {
  return Number.isSafeInteger(size?.width) && size.width > 0 &&
    Number.isSafeInteger(size?.height) && size.height > 0;
}

async function measureDock(run, origin, cache) {
  const expression = `location.origin === ${JSON.stringify(origin)} && !!document.getElementById("magpie-viewport") && ({width:innerWidth,height:innerHeight})`;
  try {
    const size = JSON.parse(await run(['iab', 'eval', expression]));
    if (validSize(size)) {
      try { await cache.put(size); } catch { /* Sizing still works without a disk cache. */ }
      return size;
    }
  } catch { /* The tab may have been closed or switched. */ }
}

export async function openPreview(baseUrl, { pip = false, demo = false, action, resetFrame } = {}, run, services = {}) {
  const url = new URL(baseUrl);
  if (demo) url.searchParams.set('demo', '1');
  url.searchParams.delete('pip'); // The standalone webview lays out at its actual size.
  const bin = almaExecutable();
  run ??= async (args, opts = {}) => (
    await exec(bin, args, { timeout: opts.timeout ?? 5000, maxBuffer: 4 * 1024 * 1024 })
  ).stdout;
  const cache = services.cache ?? sizeCache;
  if (pip) {
    const openPanel = services.openPanel ?? (await loadFloatingPanelModule()).openFloatingPanel;
    if (action === 'close') {
      await openPanel(url.href, { action: 'close' });
      return;
    }
    let size;
    try {
      // Bound AX tree sniffing sharply so large Alma menus cannot stall opening the float.
      if (dockVisible(await run(readToolbar, { timeout: 1200 }))) size = await measureDock(run, url.origin, cache);
    } catch { /* The independent window also works when Alma isn't running. */ }
    if (!size) {
      try { size = await cache.get(); } catch { /* First launch on this Mac. */ }
    }
    const panelOpts = {
      ...(validSize(size) ? size : {}),
      ...(action && action !== 'show' ? { action } : {}),
      ...(resetFrame === true ? { resetFrame: true } : {}),
    };
    await openPanel(url.href, panelOpts);
    return;
  }
  const docked = await revealDock(run);
  await run(['iab', 'goto', url.href]);
  if (docked) {
    await run(['iab', 'pip', 'hide']);
    await measureDock(run, url.origin, cache);
  } else {
    return 'Opened Magpie in Alma. If the sidebar is closed, click the floating preview to dock it.';
  }
}

async function revealDock(run) {
  // IAB floats the tab if the sidebar is closed. Reveal the Browser control first.
  try {
    const tree = await run(readToolbar);
    if (dockVisible(tree)) return true;
    const buttons = [...tree.matchAll(/^\s*(e\d+)\s+AXButton "(?:Browser|浏览器)"\s*$/gm)];
    if (buttons.length !== 1) return false;
    await run(['cu', 'click', buttons[0][1], '--strategy=ax']);
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await delay(150);
      if (dockVisible(await run(readToolbar))) return true;
    }
  } catch { /* Navigation still works when the Accessibility helper is unavailable. */ }
  return false;
}
