import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setImmediate as settle } from 'node:timers/promises';
import { activate } from '../alma-plugin/main.js';
import { createTestModDir } from './fixture.mjs';

const sample = (lastNotify, routing = {}) => Response.json({
  ok: true, lastNotify, shared: { 'routing.status': routing },
});
const alert = (ts, body = 'Alma → codex (499)', extra = {}) => ({
  ts, level: 'error', title: 'Magpie Request Failed', body, ...extra,
});

async function host(t, first, extraServices = {}) {
  const buttons = [];
  const chooseWindow = t.mock.fn(async () => null);
  const showWarning = t.mock.fn();
  const execute = t.mock.fn();
  const openPreview = t.mock.fn(async () => undefined);
  const isFloatingPanelRunning = t.mock.fn(async () => false);
  const exec = t.mock.fn(async () => ({ stdout: '', stderr: '' }));
  const syncRoutingMod = t.mock.fn(async () => ({ repo: 'dorokuma/herdr-magpie', ref: 'main', destDir: '/tmp/mod', version: '0.6.1' }));
  const interval = t.mock.method(globalThis, 'setInterval', () => undefined);
  const notifications = [];
  const commands = new Map();
  const settings = new Map();
  const responses = Array.isArray(first) ? [...first] : [first];
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    assert.ok(responses.length, 'unexpected status request');
    return responses.shift();
  });
  const context = {
    id: 'alma-magpie-bridge',
    settings: {
      get: (key, fallback) => settings.get(key) ?? fallback,
      update: async (key, val) => settings.set(key, val),
    },
    logger: { info() {}, warn() {} },
    commands: { execute, register(id, command) {
      const key = `${context.id}.${id}`;
      commands.set(key, command.handler);
      return { dispose: () => commands.delete(key) };
    } },
    ui: {
      createStatusBarItem(options) {
        const button = { ...options, show() { this.visible = true; }, dispose() { this.visible = false; } };
        buttons.push(button);
        return button;
      },
      showNotification(message, options) { notifications.push({ message, ...options }); },
      showWarning,
    },
  };
  const services = {
    manageBridge: false,
    openPreview,
    isFloatingPanelRunning,
    exec,
    syncRoutingMod,
    ...extraServices,
  };
  const plugin = await activate(context, chooseWindow, services);
  t.after(() => plugin.dispose());
  await settle();
  const tick = interval.mock.calls[0].arguments[0];
  const poll = response => { responses.push(response); return tick(); };
  return {
    plugin, buttons, commands, notifications, settings, tick, poll, responses,
    fetch, chooseWindow, showWarning, execute, openPreview, isFloatingPanelRunning, exec, syncRoutingMod,
  };
}

async function freeEphemeralPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test('first successful sample establishes the alert baseline and repeats stay silent', async t => {
  const h = await host(t, new Response(null, { status: 503 }));
  await h.poll(sample(alert('100'), { offline: true }));
  await h.poll(sample(alert(100)));
  assert.deepEqual(h.notifications, []);
  await h.poll(sample(alert(101)));
  await h.poll(sample(alert(101)));
  assert.deepEqual(h.notifications, [{ message: 'Magpie Request Failed: Alma → codex (499)', type: 'error' }]);
  await h.poll(sample(alert(101, 'Different request')));
  assert.equal(h.notifications.length, 2);
});

test('muting consumes alerts and malformed or older samples leave the cursor intact', async t => {
  const h = await host(t, sample(null));
  await h.poll(sample(alert(10)));
  h.settings.set('almaMagpie.notifications', false);
  await h.poll(sample(alert('20')));
  h.settings.set('almaMagpie.notifications', true);
  for (const ts of [20, null, 'bad', '  ', 9]) await h.poll(sample(alert(ts)));
  assert.equal(h.notifications.length, 1);
  await h.poll(sample(alert(21)));
  assert.equal(h.notifications.length, 2);
  h.settings.set('almaMagpie.bridgeUrl', 'http://localhost:9999');
  await h.poll(sample(alert(80)));
  assert.equal(h.notifications.length, 2);
});

test('overlapping scheduled polls share one request and a disposed plugin ignores late results', async t => {
  const h = await host(t, sample(null));
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const a = h.poll(slow);
  const b = h.tick();
  await settle();
  assert.equal(h.fetch.mock.callCount(), 2);
  const previousStatus = h.buttons[0].text;
  await h.plugin.dispose();
  assert.equal(h.fetch.mock.calls.at(-1).arguments[1].signal.aborted, true);
  release(sample(alert(10), { recentErr: true }));
  await Promise.all([a, b]);
  assert.equal(h.buttons[0].text, previousStatus);
  assert.deepEqual(h.notifications, []);
  assert.ok(h.buttons.every(button => !button.visible));
  assert.equal(h.commands.size, 0);
});

test('the single Magpie button dispatches native and extended choices directly without prefix mismatch', async t => {
  const h = await host(t, sample(null));
  assert.deepEqual(h.buttons.map(b => [b.text, b.visible, b.command]), [
    ['● Magpie', true, 'alma-magpie-bridge.almaMagpie.menu'],
  ]);
  for (const cmd of [
    'almaMagpie.open',
    'almaMagpie.pip',
    'almaMagpie.menu',
    'almaMagpie.checkUpdates',
    'almaMagpie.syncMod',
    'almaMagpie.toggleBackgroundService',
  ]) {
    assert.ok(h.commands.has(`alma-magpie-bridge.${cmd}`));
  }
  const menu = h.commands.get(h.buttons[0].command);
  for (const picked of ['sidebar', 'floating', 'close-floating', 'demo-floating', 'sync-mod', null, 'unrelated.command']) {
    h.chooseWindow.mock.mockImplementationOnce(async () => picked);
    await menu();
  }
  assert.equal(h.execute.mock.callCount(), 0);
  assert.deepEqual(
    h.openPreview.mock.calls.map(c => c.arguments[1]),
    [{}, { pip: true }, { pip: true, action: 'close' }, { pip: true, demo: true }]
  );
  assert.equal(h.syncRoutingMod.mock.callCount(), 1);
  assert.equal(h.showWarning.mock.callCount(), 0);
});

test('a failed native menu reports recovery and can be opened again', async t => {
  const h = await host(t, sample(null));
  const menu = h.commands.get(h.buttons[0].command);
  h.chooseWindow.mock.mockImplementationOnce(async () => { throw new Error('Missing native helper'); });
  await menu();
  assert.equal(h.openPreview.mock.callCount(), 0);
  assert.match(h.showWarning.mock.calls[0].arguments[0], /command palette.*Missing native helper/);
  h.chooseWindow.mock.mockImplementationOnce(async () => 'sidebar');
  await menu();
  assert.deepEqual(h.openPreview.mock.calls[0].arguments[1], {});
});

test('repeated clicks open one menu and a late choice after disposal is ignored', async t => {
  const h = await host(t, sample(null));
  const menu = h.commands.get(h.buttons[0].command);
  let finish;
  h.chooseWindow.mock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = menu();
  await menu();
  await settle();
  assert.equal(h.chooseWindow.mock.callCount(), 1);
  const { signal } = h.chooseWindow.mock.calls[0].arguments[0];
  assert.equal(signal.aborted, false);
  await h.plugin.dispose();
  assert.equal(signal.aborted, true);
  finish('floating');
  await pending;
  assert.equal(h.openPreview.mock.callCount(), 0);
});

test('SSE updates status immediately and sequential notifications deliver burst alerts without loss', async t => {
  const firstStatus = Response.json({
    ok: true,
    bootId: 'boot-1',
    lastNotify: null,
    shared: { 'routing.status': { active: 0 } },
  });
  let streamCtrl;
  const openStream = new Response(new ReadableStream({
    start(ctrl) {
      streamCtrl = ctrl;
      ctrl.enqueue(new TextEncoder().encode(
        `event: init\ndata: ${JSON.stringify({ ok: true, bootId: 'boot-1', shared: { 'routing.status': { active: 0 } }, lastNotify: alert(1, 'Initial silent', { seq: 1 }) })}\n\n`
      ));
    },
  }), { status: 200 });

  const h = await host(t, [firstStatus, openStream]);
  await settle();

  // While SSE is active, polling tick skips redundant /api/status fetches
  await h.tick();
  assert.equal(h.fetch.mock.callCount(), 2);

  streamCtrl.enqueue(new TextEncoder().encode([
    `event: shared\ndata: ${JSON.stringify({ key: 'routing.status', value: { active: 3 } })}\n\n`,
    `event: notify\ndata: ${JSON.stringify(alert(2, 'Burst 1', { seq: 2 }))}\n\n`,
    `event: notify\ndata: ${JSON.stringify(alert(2, 'Burst 2', { seq: 3 }))}\n\n`,
    `event: notify\ndata: ${JSON.stringify(alert(2, 'Duplicate seq', { seq: 3 }))}\n\n`,
  ].join('')));
  await settle();
  await settle();

  assert.equal(h.buttons[0].text, '◉ Magpie (3)');
  assert.deepEqual(h.notifications.map(n => n.message), [
    'Magpie Request Failed: Burst 1',
    'Magpie Request Failed: Burst 2',
  ]);
});

test('check-updates queries Alma plugin update API and triggers one-click update when available', async t => {
  const h = await host(t, sample(null));
  h.responses.push(
    Response.json({
      updates: [{ pluginId: 'alma-magpie-bridge', currentVersion: '0.4.0', latestVersion: '0.4.1' }],
    }),
    Response.json({ id: 'alma-magpie-bridge', version: '0.4.1' })
  );
  const menu = h.commands.get(h.buttons[0].command);
  h.chooseWindow.mock.mockImplementationOnce(async () => 'check-updates');
  await menu();
  assert.equal(h.fetch.mock.calls[1].arguments[0], 'http://localhost:23001/api/plugins/updates');
  assert.equal(h.fetch.mock.calls[2].arguments[0], 'http://localhost:23001/api/plugins/alma-magpie-bridge/update');
  assert.equal(h.fetch.mock.calls[2].arguments[1].method, 'POST');
  assert.deepEqual(h.notifications.map(n => n.message), [
    'Updating Alma Magpie Bridge (0.4.0 → 0.4.1)…',
    'Updated Alma Magpie Bridge to v0.4.1.',
  ]);
});

test('embedded bridge starts automatically when no external server exists and frees its port on dispose', async t => {
  const modDir = createTestModDir(t);
  const appHome = path.dirname(path.dirname(modDir));
  const port = await freeEphemeralPort();
  const settings = new Map([['almaMagpie.bridgeUrl', `http://127.0.0.1:${port}`]]);
  const context = {
    id: 'alma-magpie-bridge',
    settings: { get: (k, f) => settings.get(k) ?? f },
    logger: { info() {}, warn() {} },
    commands: { register: () => ({ dispose() {} }) },
    ui: {
      createStatusBarItem: () => ({ show() {}, dispose() {} }),
      showNotification() {},
      showWarning() {},
    },
  };
  const plugin = await activate(context, async () => null, {
    sse: false,
    manageBridge: true,
    resolveModLocation: () => ({ modDir, appHome }),
  });
  const res = await fetch(`http://127.0.0.1:${port}/api/status`);
  assert.equal(res.status, 200);
  const status = await res.json();
  assert.equal(status.ok, true);

  await plugin.dispose();
  await assert.rejects(() => fetch(`http://127.0.0.1:${port}/api/status`));
});

test('default menu uses Alma native ui.showQuickPick with unified branding and full actions', async t => {
  const quickPickCalls = [];
  const openPreview = t.mock.fn(async () => undefined);
  let floatingOpen = false;
  let nextPick;
  const commands = new Map();
  t.mock.method(globalThis, 'setInterval', () => undefined);
  t.mock.method(globalThis, 'fetch', async () => sample(null));
  const context = {
    id: 'alma-magpie-bridge',
    settings: { get: (_k, f) => f },
    logger: { info() {}, warn() {} },
    commands: {
      register(id, cmd) {
        const key = `${context.id}.${id}`;
        commands.set(key, cmd.handler);
        return { dispose: () => commands.delete(key) };
      },
    },
    ui: {
      createStatusBarItem: (opts) => ({ ...opts, show() {}, dispose() {} }),
      showNotification() {},
      showWarning() {},
      showQuickPick: async (items, opts) => {
        quickPickCalls.push({ items, opts });
        return nextPick;
      },
    },
  };
  const plugin = await activate(context, undefined, {
    manageBridge: false,
    openPreview,
    isFloatingPanelRunning: async () => floatingOpen,
  });
  t.after(() => plugin.dispose());
  await settle();

  const menu = commands.get('alma-magpie-bridge.almaMagpie.menu');
  nextPick = { value: 'floating' };
  await menu();
  assert.equal(quickPickCalls[0].opts.title, 'Alma Magpie Bridge');
  assert.deepEqual(
    quickPickCalls[0].items.map(i => i.value),
    ['sidebar', 'floating', 'demo-floating', ...(process.platform === 'darwin' ? ['toggle-service'] : []), 'check-updates', 'sync-mod', 'open-logs']
  );
  assert.deepEqual(openPreview.mock.calls[0].arguments[1], { pip: true });

  floatingOpen = true;
  nextPick = 'sidebar';
  await menu();
  assert.equal(quickPickCalls[1].items[1].label, 'Focus Floating Window');
  assert.ok(quickPickCalls[1].items.some(i => i.value === 'close-floating'));
  assert.deepEqual(openPreview.mock.calls[1].arguments[1], {});

  nextPick = undefined;
  await menu();
  assert.equal(openPreview.mock.callCount(), 2);
});

test('package.json matches root manifest.json identity, version and plugin import hygiene', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(fs.existsSync(new URL('../alma-plugin/manifest.json', import.meta.url)), false);
  assert.equal(manifest.id, 'alma-magpie-bridge');
  assert.equal(manifest.name, 'Alma Magpie Bridge');
  assert.equal(manifest.main, 'alma-plugin/main.js');
  assert.equal(pkg.version, manifest.version);
  for (const name of fs.readdirSync(new URL('../alma-plugin/', import.meta.url))) {
    if (!name.endsWith('.js') && !name.endsWith('.mjs')) continue;
    const src = fs.readFileSync(new URL(`../alma-plugin/${name}`, import.meta.url), 'utf8');
    assert.equal(/\?v=0\./.test(src), false, `Found hardcoded version tag in alma-plugin/${name}`);
  }
});
