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
const DOCK_MARKER_RE = /^\s*e\d+\s+AXButton "(?:Focus mode \(full-width preview\)|Picture in Picture — float this browser tab on top so you can watch it anywhere|专注模式[^"]*|画中画[^"]*)"(?:\s+\[[^\]]+\])*\s*$/m;
const DOCK_DISABLED_RE = /^\s*e\d+\s+AXButton "(?:Focus mode \(full-width preview\)|Picture in Picture — float this browser tab on top so you can watch it anywhere|专注模式[^"]*|画中画[^"]*)"(?=[^\n]*\[disabled\])(?:\s+\[[^\]]+\])*\s*$/m;
const TOOLBAR_ANCHOR_RE = /^\s*e\d+\s+AXButton "(?:Focus mode \(full-width preview\)|Picture in Picture — float this browser tab on top so you can watch it anywhere|Open in Browser|Add the whole page as a reference|专注模式[^"]*|画中画[^"]*|在浏览器中打开[^"]*)"(?:\s+\[[^\]]+\])*\s*$/;
const ADDRESS_FIELD_RE = /^\s*(e\d+)\s+AXTextField(?:\s+(.*))?$/;
const NO_IAB_RE = /no in-app browser/i;
const JSON_PIP_MARKER_RE = /^(?:Focus mode \(full-width preview\)|Picture in Picture — float this browser tab on top so you can watch it anywhere|专注模式|画中画)/;
const JSON_LOADED_BTN_RE = /^(?:Refresh|Open in Browser|刷新|在浏览器中打开)/;
const HERDR_WS_DESC_RE = /·\s+((?:~\/|\/)[^\n]+)/;
const HERDR_VIEW_TITLES = new Set([
  'This Mac',
  '这台 Mac',
  'This computer',
  '这台电脑',
  'Boards',
  '看板',
  'Open Simulator',
  '打开模拟器',
  'Run dev server',
]);

const dockVisible = tree => DOCK_MARKER_RE.test(tree);
const dockDisabled = tree => DOCK_DISABLED_RE.test(tree);

export function findBlankBrowserInElements(elements, targetUrl = null) {
  if (!Array.isArray(elements) || elements.length === 0) return null;
  let anchorIdx = -1;
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    if (
      el &&
      el.role === 'AXButton' &&
      el.enabled === false &&
      JSON_PIP_MARKER_RE.test(String(el.title || ''))
    ) {
      anchorIdx = i;
      break;
    }
  }
  if (anchorIdx < 0) return null;

  let bestField = null;
  let bestDist = Infinity;
  for (let j = 0; j < elements.length; j += 1) {
    const dist = Math.abs(j - anchorIdx);
    if (dist > 6) continue;
    const el = elements[j];
    if (!el) continue;
    if (
      el.role === 'AXButton' &&
      el.enabled === true &&
      JSON_LOADED_BTN_RE.test(String(el.title || ''))
    ) {
      return null;
    }
    if (el.role === 'AXTextField' && el.ref && dist < bestDist) {
      bestDist = dist;
      bestField = el;
    }
  }
  if (!bestField || bestField.enabled === false || bestField.focused === true) return null;
  const currentVal = String(bestField.value ?? '').trim();
  if (currentVal && !(targetUrl && addressBarMatchesTarget(currentVal, targetUrl))) {
    return null;
  }

  let workspaceKey = '';
  let isHerdrView = false;
  for (const el of elements) {
    if (!el || el.role !== 'AXButton') continue;
    const descMatch = String(el.description || '').match(HERDR_WS_DESC_RE);
    if (descMatch?.[1]) {
      workspaceKey = `herdr:${descMatch[1].trim()}`;
      break;
    }
    if (HERDR_VIEW_TITLES.has(String(el.title || ''))) {
      isHerdrView = true;
    }
  }
  if (!workspaceKey) {
    workspaceKey = isHerdrView ? 'herdr:default' : 'native-chat';
  }
  return { ref: bestField.ref, workspaceKey };
}

export async function inspectBlankBrowserDock({
  almaApiUrl = 'http://127.0.0.1:23001',
  fetchImpl = globalThis.fetch,
  requireActive = true,
  targetUrl = null,
} = {}) {
  const base = String(almaApiUrl || 'http://127.0.0.1:23001').replace(/\/+$/, '');
  const appsRes = await fetchImpl(`${base}/api/computer-use/apps`, {
    signal: AbortSignal.timeout(1000),
  });
  if (!appsRes?.ok) {
    throw new Error(`Alma computer-use apps returned HTTP ${appsRes?.status ?? 'error'}`);
  }
  const appsData = await appsRes.json();
  const apps = Array.isArray(appsData?.apps) ? appsData.apps : [];
  const almaApp = apps.find((app) => app && app.bundle === 'com.yetone.alma');
  if (!almaApp) return { status: 'app_missing' };
  if (requireActive && !almaApp.active) return { status: 'inactive', pid: almaApp.pid };

  const snapRes = await fetchImpl(`${base}/api/computer-use/snap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bundle: 'com.yetone.alma', depth: 1 }),
    signal: AbortSignal.timeout(1500),
  });
  if (!snapRes?.ok) {
    throw new Error(`Alma computer-use snap returned HTTP ${snapRes?.status ?? 'error'}`);
  }
  const snapData = await snapRes.json();
  const found = findBlankBrowserInElements(snapData?.elements, targetUrl);
  if (!found) return { status: 'not_blank', pid: almaApp.pid };
  return { status: 'blank', ref: found.ref, workspaceKey: found.workspaceKey, pid: almaApp.pid };
}

export async function fillBlankBrowserDock(
  baseUrl,
  { almaApiUrl, fetchImpl, run, requireActive = true, attemptedKeys } = {}
) {
  const url = new URL(baseUrl);
  url.searchParams.delete('pip');
  const probe = await inspectBlankBrowserDock({
    almaApiUrl,
    fetchImpl,
    requireActive,
    targetUrl: url,
  });
  if (probe.status !== 'blank') {
    return { navigated: false, reason: probe.status };
  }
  if (attemptedKeys?.has(probe.workspaceKey)) {
    return { navigated: false, reason: 'already_attempted', workspaceKey: probe.workspaceKey };
  }
  const bin = almaExecutable();
  run ??= async (args, opts = {}) => (
    await exec(bin, args, { timeout: opts.timeout ?? 5000, maxBuffer: 4 * 1024 * 1024 })
  ).stdout;

  let iabOk = false;
  try {
    const iabOut = await run(['iab', 'goto', url.href]);
    if (!NO_IAB_RE.test(String(iabOut || ''))) {
      await run(['iab', 'pip', 'hide']).catch(() => {});
      const post = await inspectBlankBrowserDock({
        almaApiUrl,
        fetchImpl,
        requireActive: false,
        targetUrl: url,
      }).catch(() => null);
      if (!post || post.status === 'not_blank') {
        iabOk = true;
      }
    }
  } catch { /* fall back to AX address bar */ }

  if (iabOk) {
    return { navigated: true, workspaceKey: probe.workspaceKey, ref: probe.ref, via: 'iab' };
  }

  try {
    await navigateViaAddressBar(run, probe.ref, url.href, { pid: probe.pid });
  } catch (err) {
    if (err && typeof err === 'object') err.workspaceKey = probe.workspaceKey;
    throw err;
  }
  return { navigated: true, workspaceKey: probe.workspaceKey, ref: probe.ref, via: 'ax' };
}

export function findAddressBar(tree) {
  const lines = String(tree || '').split(/\r?\n/);
  const anchors = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (TOOLBAR_ANCHOR_RE.test(lines[i])) anchors.push(i);
  }
  if (!anchors.length) return null;
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/\[disabled\]/i.test(line)) continue;
    const match = line.match(ADDRESS_FIELD_RE);
    if (!match) continue;
    let dist = Infinity;
    for (const a of anchors) {
      const d = Math.abs(i - a);
      if (d < dist) dist = d;
    }
    if (dist <= 6 && dist < bestDist) {
      bestDist = dist;
      const tail = (match[2] || '').replace(/\s+\[[^\]]+\]/g, '').trim();
      const valMatch = tail.match(/=\s*"([^"]*)"/);
      best = { ref: match[1], value: valMatch ? valMatch[1] : '' };
    }
  }
  return best;
}

function addressBarMatchesTarget(value, targetUrl) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return false;
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    const parsed = new URL(candidate);
    if (parsed.origin !== targetUrl.origin) return false;
    if (targetUrl.searchParams.get('demo') === '1' && parsed.searchParams.get('demo') !== '1') {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function navigateViaAddressBar(run, ref, href, opts = {}) {
  await run(['cu', 'click', ref, '--no-cursor'], { timeout: 2500 });
  await run(['cu', 'type', ref, href, '--no-cursor'], { timeout: 2500 });
  await run(['cu', 'click', ref, '--no-cursor'], { timeout: 2500 });
  const keyArgs = ['cu', 'press_key', 'Return', ...(opts.pid ? [`--pid=${opts.pid}`] : [])];
  await run(keyArgs, { timeout: 2500 });
}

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

export async function isSidebarOpen(baseUrl, run) {
  let origin;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    return false;
  }
  const bin = almaExecutable();
  run ??= async (args, opts = {}) => (
    await exec(bin, args, { timeout: opts.timeout ?? 2000, maxBuffer: 4 * 1024 * 1024 })
  ).stdout;
  const expression = `location.origin === ${JSON.stringify(origin)} && !!document.getElementById("magpie-viewport")`;
  try {
    const [tree, pageMatch] = await Promise.all([
      run(readToolbar, { timeout: 1500 }),
      run(['iab', 'eval', expression], { timeout: 1500 }).catch(() => 'false'),
    ]);
    return dockVisible(tree) && String(pageMatch || '').trim() === 'true';
  } catch {
    return false;
  }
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
    try { size = await cache.get(); } catch { /* First launch on this Mac. */ }
    const panelOpts = {
      ...(validSize(size) ? size : {}),
      ...(action && action !== 'show' ? { action } : {}),
      ...(resetFrame === true ? { resetFrame: true } : {}),
    };
    await openPanel(url.href, panelOpts);
    return;
  }
  const { docked, tree } = await revealDock(run);
  const addressBar = docked ? findAddressBar(tree) : null;

  let iabOut = '';
  let iabError = null;
  try {
    iabOut = await run(['iab', 'goto', url.href]);
  } catch (err) {
    iabError = err;
  }
  const iabFailed = Boolean(iabError) || NO_IAB_RE.test(String(iabOut || ''));

  if (iabFailed) {
    if (docked) {
      let bar = addressBar;
      if (!bar) {
        try {
          bar = findAddressBar(await run(readToolbar, { timeout: 2500 }));
        } catch { /* ignore */ }
      }
      if (bar) {
        await navigateViaAddressBar(run, bar.ref, url.href);
        return;
      }
    }
    if (iabError) throw iabError;
    throw new Error(String(iabOut || '').trim() || 'No in-app browser open.');
  }

  if (docked) {
    let pipHideFailed = false;
    try {
      const pipOut = await run(['iab', 'pip', 'hide']);
      if (NO_IAB_RE.test(String(pipOut || ''))) pipHideFailed = true;
    } catch {
      pipHideFailed = true;
    }
    const measured = await measureDock(run, url.origin, cache);
    if (addressBar && (pipHideFailed || dockDisabled(tree) || (addressBar.value && !addressBarMatchesTarget(addressBar.value, url)))) {
      try {
        const postTree = await run(readToolbar, { timeout: 2500 });
        const postBar = findAddressBar(postTree);
        if (postBar && (dockDisabled(postTree) || (Boolean(postBar.value) && !addressBarMatchesTarget(postBar.value, url)) || (pipHideFailed && !measured))) {
          await navigateViaAddressBar(run, postBar.ref, url.href);
        }
      } catch { /* Keep iab goto result if post-check snap fails. */ }
    }
  } else {
    return 'Opened Magpie in Alma. If the sidebar is closed, click the floating preview to dock it.';
  }
}

async function revealDock(run) {
  // IAB floats the tab if the sidebar is closed. Reveal the Browser control first.
  try {
    const tree = await run(readToolbar, { timeout: 2500 });
    if (dockVisible(tree)) return { docked: true, tree };
    const buttons = [...tree.matchAll(/^\s*(e\d+)\s+AXButton "(?:Browser|浏览器)"(?:\s+\[[^\]]+\])*\s*$/gm)];
    if (buttons.length !== 1) return { docked: false, tree };
    await run(['cu', 'click', buttons[0][1], '--strategy=ax'], { timeout: 2500 });
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await delay(150);
      const nextTree = await run(readToolbar, { timeout: 2500 });
      if (dockVisible(nextTree)) return { docked: true, tree: nextTree };
    }
  } catch { /* Navigation still works when the Accessibility helper is unavailable. */ }
  return { docked: false, tree: '' };
}
