import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const exec = promisify(execFile);
const bundleId = 'org.alma-magpie.FloatingPanel';
const cache = join(homedir(), 'Library', 'Caches', bundleId);
const pendingBuilds = new Map();

function buildPlist(bundleVersion) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Magpie</string>
<key>CFBundleIdentifier</key><string>${bundleId}</string>
<key>CFBundleName</key><string>Magpie</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>${bundleVersion}</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
<key>CFBundleDocumentTypes</key><array><dict>
<key>CFBundleTypeName</key><string>Magpie panel request</string>
<key>CFBundleTypeExtensions</key><array><string>magpiepanel</string></array>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>LSHandlerRank</key><string>Alternate</string>
</dict></array>
</dict></plist>`;
}

const VALID_ACTIONS = new Set(['show', 'toggle', 'close']);

export function makePanelRequest(baseUrl, { width, height, action, resetFrame } = {}) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/') {
    throw new Error('Floating Magpie requires the root URL of a local HTTP bridge.');
  }
  if (action !== undefined && !VALID_ACTIONS.has(action)) {
    throw new Error(`Unsupported floating panel action: ${action}`);
  }
  const request = { url: url.href };
  if (Number.isFinite(width) && width > 0) request.width = Math.round(width);
  if (Number.isFinite(height) && height > 0) request.height = Math.round(height);
  if (action && action !== 'show') request.action = action;
  if (resetFrame === true) request.resetFrame = true;
  return request;
}

async function panelSource() {
  try { return await readFile(new URL('./FloatingPanel.swift', import.meta.url)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return readFile(new URL('../native/FloatingPanel.swift', import.meta.url));
}

async function pruneOldBuilds(cacheDir, keepDigest) {
  try {
    const entries = await readdir(cacheDir);
    await Promise.all(
      entries
        .filter((name) => /^[0-9a-f]{16}$/i.test(name) && name !== keepDigest)
        .map((name) => rm(join(cacheDir, name), { recursive: true, force: true }).catch(() => {}))
    );
  } catch { /* ignore cache cleanup errors */ }
}

async function buildFloatingPanelOnce(cacheDir) {
  const source = await panelSource();
  const basePlist = buildPlist('1');
  const digest = createHash('sha256').update(source).update(basePlist).update(process.arch).digest('hex').slice(0, 16);
  const build = join(cacheDir, digest);
  const app = join(build, 'Magpie.app');
  await mkdir(build, { recursive: true, mode: 0o700 });
  try {
    await access(join(app, 'Contents', 'MacOS', 'Magpie'));
    return { app, digest };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const temp = await mkdtemp(join(build, '.build-'));
  try {
    const contents = join(temp, 'Magpie.app', 'Contents');
    await mkdir(join(contents, 'MacOS'), { recursive: true });
    const input = join(temp, 'FloatingPanel.swift');
    await writeFile(input, source);
    await writeFile(join(contents, 'Info.plist'), buildPlist(digest));
    try {
      await exec('/usr/bin/xcrun', ['--sdk', 'macosx', 'swiftc', input, '-o', join(contents, 'MacOS', 'Magpie')], { timeout: 180000 });
      await exec('/usr/bin/codesign', ['--force', '--sign', '-', join(temp, 'Magpie.app')]);
    } catch (error) {
      throw new Error(`Could not build the floating Magpie panel. Install Xcode Command Line Tools (xcode-select --install) and retry. ${error.stderr || error.message}`);
    }
    try { await rename(join(temp, 'Magpie.app'), app); }
    catch (error) { if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error; }
    await pruneOldBuilds(cacheDir, digest);
    return { app, digest };
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export async function buildFloatingPanel(cacheDir = cache) {
  let job = pendingBuilds.get(cacheDir);
  if (!job) {
    job = buildFloatingPanelOnce(cacheDir).finally(() => {
      if (pendingBuilds.get(cacheDir) === job) pendingBuilds.delete(cacheDir);
    });
    pendingBuilds.set(cacheDir, job);
  }
  return (await job).app;
}

async function listRunningPanels() {
  if (process.platform !== 'darwin') return [];
  try {
    const { stdout } = await exec('/usr/bin/pgrep', ['-lf', `${bundleId}/`], { timeout: 2000 });
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const space = line.indexOf(' ');
        const pid = Number(space > 0 ? line.slice(0, space) : line);
        const match = line.match(new RegExp(`${bundleId}/([0-9a-f]{16})/Magpie\\.app/`, 'i'));
        return { pid, digest: match?.[1] || '' };
      })
      .filter((item) => Number.isInteger(item.pid) && item.pid > 0);
  } catch {
    return [];
  }
}

export async function isFloatingPanelRunning() {
  const running = await listRunningPanels();
  return running.length > 0;
}

async function stopStalePanels(keepDigest) {
  const running = await listRunningPanels();
  const stale = running.filter((p) => !keepDigest || p.digest !== keepDigest);
  if (!stale.length) return;
  for (const item of stale) {
    try { process.kill(item.pid, 'SIGTERM'); } catch { /* already exited */ }
  }
  for (let i = 0; i < 15; i += 1) {
    const left = (await listRunningPanels()).filter((p) => !keepDigest || p.digest !== keepDigest);
    if (!left.length) return;
    await delay(80);
  }
}

export async function openFloatingPanel(baseUrl, dimensions = {}) {
  if (process.platform !== 'darwin') throw new Error('The floating Magpie panel requires macOS.');
  const request = makePanelRequest(baseUrl, dimensions);
  const running = await listRunningPanels();
  if (request.action === 'close' && running.length === 0) return;

  const app = await buildFloatingPanel();
  const appDigestMatch = app.match(/\/([0-9a-f]{16})\/Magpie\.app$/i);
  const currentDigest = appDigestMatch?.[1] || '';
  if (request.action !== 'close') {
    await stopStalePanels(currentDigest);
  }

  const folder = join(cache, 'requests');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, `${randomUUID()}.magpiepanel`);
  await writeFile(file, JSON.stringify(request), { mode: 0o600, flag: 'wx' });
  try {
    await exec('/usr/bin/open', ['-g', '-a', app, file], { timeout: 15000 });
    for (let check = 0; check < 100; check++) {
      try { await access(file); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      await delay(100);
    }
    throw new Error('Magpie did not acknowledge the floating window request within 10 seconds.');
  } finally { await rm(file, { force: true }); }
}
