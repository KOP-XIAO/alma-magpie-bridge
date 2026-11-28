import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const defaultCache = join(homedir(), 'Library', 'Caches', 'org.alma-magpie.MenuPicker');
let pending;

async function readPickerSource() {
  try { return await readFile(new URL('./MenuPicker.swift', import.meta.url)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return readFile(new URL('../native/MenuPicker.swift', import.meta.url));
}

export async function buildMenuPicker(cacheDir = defaultCache) {
  const source = await readPickerSource();
  const digest = createHash('sha256').update(source).update(process.arch).digest('hex').slice(0, 16);
  const directory = join(cacheDir, digest);
  const executable = join(directory, 'MagpieMenu');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try { await access(executable); return executable; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const staging = await mkdtemp(join(directory, '.build-'));
  try {
    const input = join(staging, 'MenuPicker.swift');
    const output = join(staging, 'MagpieMenu');
    await writeFile(input, source);
    try {
      await exec('/usr/bin/xcrun', ['--sdk', 'macosx', 'swiftc', input, '-o', output], { timeout: 180000 });
    } catch (error) {
      throw new Error(`Could not build the Magpie chooser. Install Xcode Command Line Tools (xcode-select --install) and retry. ${error.stderr || error.message}`);
    }
    await rename(output, executable);
    return executable;
  } finally { await rm(staging, { recursive: true, force: true }); }
}

async function showMenu(signal) {
  if (signal?.aborted) return null;
  if (process.platform !== 'darwin') throw new Error('The Magpie chooser requires macOS.');
  const executable = await buildMenuPicker();
  if (signal?.aborted) return null;
  let stdout;
  try { ({ stdout } = await exec(executable, [], { signal })); }
  catch (error) {
    if (signal?.aborted) return null;
    throw new Error(`Could not open the Magpie chooser. ${error.stderr || error.message}`);
  }
  switch (stdout.trim()) {
    case '': return null;
    case 'sidebar': return 'sidebar';
    case 'floating': return 'floating';
    default: throw new Error('The Magpie chooser returned an unknown selection.');
  }
}

export function pickMagpieView({ signal } = {}) {
  pending ??= showMenu(signal).finally(() => { pending = undefined; });
  return pending;
}
