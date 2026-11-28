import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const exec = promisify(execFile);
const bundleId = 'org.alma-magpie.FloatingPanel';
const cache = join(homedir(), 'Library', 'Caches', bundleId);
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Magpie</string>
<key>CFBundleIdentifier</key><string>${bundleId}</string>
<key>CFBundleName</key><string>Magpie</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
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

export function makePanelRequest(baseUrl, { width, height } = {}) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/') {
    throw new Error('Floating Magpie requires the root URL of a local HTTP bridge.');
  }
  const request = { url: url.href };
  if (Number.isFinite(width) && width > 0) request.width = Math.round(width);
  if (Number.isFinite(height) && height > 0) request.height = Math.round(height);
  return request;
}

async function panelSource() {
  try { return await readFile(new URL('./FloatingPanel.swift', import.meta.url)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return readFile(new URL('../native/FloatingPanel.swift', import.meta.url));
}

export async function buildFloatingPanel(cacheDir = cache) {
  const source = await panelSource();
  const digest = createHash('sha256').update(source).update(plist).update(process.arch).digest('hex').slice(0, 16);
  const build = join(cacheDir, digest);
  const app = join(build, 'Magpie.app');
  await mkdir(build, { recursive: true, mode: 0o700 });
  try { await access(join(app, 'Contents', 'MacOS', 'Magpie')); return app; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temp = await mkdtemp(join(build, '.build-'));
  try {
    const contents = join(temp, 'Magpie.app', 'Contents');
    await mkdir(join(contents, 'MacOS'), { recursive: true });
    const input = join(temp, 'FloatingPanel.swift');
    await writeFile(input, source);
    await writeFile(join(contents, 'Info.plist'), plist);
    try {
      await exec('/usr/bin/xcrun', ['--sdk', 'macosx', 'swiftc', input, '-o', join(contents, 'MacOS', 'Magpie')], { timeout: 180000 });
      await exec('/usr/bin/codesign', ['--force', '--sign', '-', join(temp, 'Magpie.app')]);
    } catch (error) {
      throw new Error(`Could not build the floating Magpie panel. Install Xcode Command Line Tools (xcode-select --install) and retry. ${error.stderr || error.message}`);
    }
    try { await rename(join(temp, 'Magpie.app'), app); }
    catch (error) { if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error; }
    return app;
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export async function openFloatingPanel(baseUrl, dimensions) {
  if (process.platform !== 'darwin') throw new Error('The floating Magpie panel requires macOS.');
  const request = makePanelRequest(baseUrl, dimensions);
  const app = await buildFloatingPanel();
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
