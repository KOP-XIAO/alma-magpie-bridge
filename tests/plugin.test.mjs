import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as settle, setTimeout as delay } from 'node:timers/promises';
import { activate, buildPopoverItems, formatStatusBarText } from '../alma-plugin/main.js';
import {
  clearActionPopoverCaches,
  getCachedAlmaPopoverTheme,
  resolveAlmaPopoverTheme,
} from '../alma-plugin/action-popover.mjs';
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
  const isSidebarOpen = t.mock.fn(async () => false);
  const openMagpiePanel = t.mock.fn(async () => undefined);
  const exec = t.mock.fn(async () => ({ stdout: '', stderr: '' }));
  const syncRoutingMod = t.mock.fn(async () => ({ repo: 'dorokuma/herdr-magpie', ref: 'main', destDir: '/tmp/mod', version: '0.6.1' }));
  const interval = t.mock.method(globalThis, 'setInterval', () => undefined);
  const notifications = [];
  const commands = new Map();
  const settings = new Map();
  const settingsListeners = new Set();
  const eventListeners = new Map();
  const responses = Array.isArray(first) ? [...first] : [first];
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    assert.ok(responses.length, 'unexpected status request');
    return responses.shift();
  });
  const context = {
    id: 'alma-magpie-bridge',
    settings: {
      get: (key, fallback) => settings.get(key) ?? fallback,
      update: async (key, val) => {
        settings.set(key, val);
        for (const fn of settingsListeners) fn({ key });
      },
      onDidChange: (fn) => {
        settingsListeners.add(fn);
        return { dispose: () => settingsListeners.delete(fn) };
      },
    },
    logger: { info() {}, warn() {} },
    events: {
      on(name, fn) {
        if (!eventListeners.has(name)) eventListeners.set(name, new Set());
        eventListeners.get(name).add(fn);
        return { dispose: () => eventListeners.get(name)?.delete(fn) };
      },
    },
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
    isSidebarOpen,
    openMagpiePanel,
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
    plugin, buttons, commands, notifications, settings, tick, poll, responses, interval,
    emitEvent: (name, payload) => {
      for (const fn of eventListeners.get(name) || []) fn(payload);
    },
    updateSetting: (key, val) => context.settings.update(key, val),
    fetch, chooseWindow, showWarning, execute, openPreview, isFloatingPanelRunning, isSidebarOpen, openMagpiePanel, exec, syncRoutingMod,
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
  assert.deepEqual(h.buttons.map(b => [b.text, b.visible, b.command, b.alignment, b.priority]), [
    ['● Magpie', true, 'alma-magpie-bridge.almaMagpie.menu', 'left', 1000],
  ]);
  for (const cmd of [
    'almaMagpie.open',
    'almaMagpie.pip',
    'almaMagpie.resetFloatingFrame',
    'almaMagpie.openMagpie',
    'almaMagpie.menu',
    'almaMagpie.checkUpdates',
    'almaMagpie.syncMod',
    'almaMagpie.toggleBackgroundService',
  ]) {
    assert.ok(h.commands.has(`alma-magpie-bridge.${cmd}`));
  }
  const menu = h.commands.get(h.buttons[0].command);
  for (const picked of ['sidebar', 'floating', 'reset-floating', 'close-floating', 'open-magpie', 'sync-mod', null, 'unrelated.command']) {
    h.chooseWindow.mock.mockImplementationOnce(async () => picked);
    await menu();
  }
  assert.equal(h.execute.mock.callCount(), 0);
  assert.deepEqual(
    h.openPreview.mock.calls.map(c => c.arguments[1]),
    [{}, { pip: true }, { pip: true, resetFrame: true }, { pip: true, action: 'close' }]
  );
  assert.equal(h.openMagpiePanel.mock.callCount(), 1);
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
  t.after(() => plugin.dispose());
  const res = await fetch(`http://127.0.0.1:${port}/api/status`);
  assert.equal(res.status, 200);
  const status = await res.json();
  assert.equal(status.ok, true);

  await plugin.dispose();
  await assert.rejects(() => fetch(`http://127.0.0.1:${port}/api/status`));
});

test('default menu falls back to Alma native ui.showQuickPick when ActionPopover fails', async t => {
  const quickPickCalls = [];
  const warnings = [];
  const openPreview = t.mock.fn(async () => undefined);
  const openMagpiePanel = t.mock.fn(async () => undefined);
  let sidebarOpen = false;
  let floatingOpen = false;
  let nextPick;
  const commands = new Map();
  t.mock.method(globalThis, 'setInterval', () => undefined);
  t.mock.method(globalThis, 'fetch', async () => sample(null));
  const context = {
    id: 'alma-magpie-bridge',
    settings: { get: (_k, f) => f },
    logger: { info() {}, warn(msg) { warnings.push(msg); } },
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
    openMagpiePanel,
    isSidebarOpen: async () => sidebarOpen,
    isFloatingPanelRunning: async () => floatingOpen,
    readModVersion: () => '0.6.1',
    pickActionWithPopover: async () => {
      throw new Error('clt unavailable');
    },
  });
  t.after(() => plugin.dispose());
  await settle();

  const menu = commands.get('alma-magpie-bridge.almaMagpie.menu');
  nextPick = { value: 'floating' };
  await menu();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /falling back to QuickPick/);
  assert.equal(quickPickCalls[0].opts.title, 'Alma Magpie Bridge');
  assert.deepEqual(
    quickPickCalls[0].items.map(i => i.value),
    ['sidebar', 'floating', 'open-magpie', ...(process.platform === 'darwin' ? ['toggle-service'] : []), 'check-updates', 'sync-mod', 'open-logs']
  );
  assert.equal(quickPickCalls[0].items[0].description, 'Docked in Alma Browser');
  assert.equal(quickPickCalls[0].items[1].description, 'Always-on-top panel');
  assert.equal(
    quickPickCalls[0].items.find(i => i.value === 'sync-mod')?.description,
    'v0.6.1 · dorokuma/herdr-magpie'
  );
  assert.deepEqual(openPreview.mock.calls[0].arguments[1], { pip: true });

  sidebarOpen = true;
  floatingOpen = true;
  nextPick = 'open-magpie';
  await menu();
  assert.equal(quickPickCalls[1].items[0].description, '✓ Active · Docked in Alma Browser');
  assert.equal(quickPickCalls[1].items[1].label, 'Floating Window');
  assert.equal(quickPickCalls[1].items[1].description, '✓ Active · Always-on-top panel');
  assert.ok(quickPickCalls[1].items.some(i => i.value === 'close-floating'));
  assert.equal(openMagpiePanel.mock.callCount(), 1);

  nextPick = 'sidebar';
  await menu();
  assert.deepEqual(openPreview.mock.calls[1].arguments[1], {});

  nextPick = undefined;
  await menu();
  assert.equal(openPreview.mock.callCount(), 2);
});

test('default menu uses ActionPopover items and dispatches selection', async t => {
  const popoverCalls = [];
  const openPreview = t.mock.fn(async () => undefined);
  const openMagpiePanel = t.mock.fn(async () => undefined);
  let sidebarOpen = false;
  let floatingOpen = false;
  let nextPopoverValue = 'floating';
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
      showQuickPick: async () => {
        throw new Error('QuickPick should not run when ActionPopover succeeds');
      },
    },
  };
  const plugin = await activate(context, undefined, {
    manageBridge: false,
    almaApiUrl: 'http://127.0.0.1:23999/',
    openPreview,
    openMagpiePanel,
    isSidebarOpen: async () => sidebarOpen,
    isFloatingPanelRunning: async () => floatingOpen,
    readModVersion: () => '0.6.1',
    pickActionWithPopover: async (opts) => {
      popoverCalls.push(opts);
      return nextPopoverValue;
    },
  });
  t.after(() => plugin.dispose());
  await settle();

  const built = buildPopoverItems({ sidebarOpen: false, floatingOpen: false, bridgeOffline: false, serviceEnabled: true, version: '0.6.1', modVersion: '0.6.1' });
  assert.deepEqual(
    built.map(i => i.kind === 'separator' ? 'separator' : i.title),
    [
      'Sidebar',
      'Floating Window',
      'Open Magpie',
      'separator',
      'Keep Running Without Alma',
      'Check for Updates',
      'Sync herdr-magpie Mod',
      'View Bridge Logs',
    ]
  );
  assert.equal(built.find(i => i.value === 'sidebar')?.symbol, 'sidebar.right');
  assert.equal(built.find(i => i.value === 'sidebar')?.checked, false);
  assert.equal(built.find(i => i.value === 'floating')?.checked, false);
  assert.equal(built.find(i => i.value === 'toggle-service')?.checked, true);
  assert.equal(built.find(i => i.value === 'check-updates')?.subtitle, 'v0.6.1');
  assert.equal(built.find(i => i.value === 'sync-mod')?.subtitle, 'v0.6.1');
  const activeSidebar = buildPopoverItems({ sidebarOpen: true, floatingOpen: false, version: '0.6.1' });
  assert.equal(activeSidebar.find(i => i.value === 'sidebar')?.checked, true);
  assert.equal(activeSidebar.find(i => i.value === 'floating')?.checked, false);
  const withoutModVer = buildPopoverItems({ version: '0.6.1', modVersion: '' });
  assert.equal('subtitle' in withoutModVer.find(i => i.value === 'sync-mod'), false);

  const menu = commands.get('alma-magpie-bridge.almaMagpie.menu');
  await menu();
  assert.equal(popoverCalls[0].almaApiUrl, 'http://127.0.0.1:23999');
  assert.equal(popoverCalls[0].items.find(i => i.value === 'sync-mod')?.subtitle, 'v0.6.1');
  assert.deepEqual(openPreview.mock.calls[0].arguments[1], { pip: true });

  sidebarOpen = true;
  floatingOpen = true;
  nextPopoverValue = 'close-floating';
  await menu();
  assert.equal(popoverCalls[1].items[0].title, 'Sidebar');
  assert.equal(popoverCalls[1].items[0].checked, true);
  assert.equal(popoverCalls[1].items[1].title, 'Floating Window');
  assert.equal(popoverCalls[1].items[1].checked, true);
  assert.equal(popoverCalls[1].items[2].title, 'Close Floating Window');
  assert.equal(popoverCalls[1].items[3].title, 'Reset Floating Position');
  assert.deepEqual(openPreview.mock.calls[1].arguments[1], { pip: true, action: 'close' });

  nextPopoverValue = 'open-magpie';
  await menu();
  assert.equal(openMagpiePanel.mock.callCount(), 1);

  const closedMenu = buildPopoverItems({ floatingOpen: false, version: '0.8.2' });
  assert.equal(closedMenu.some(i => i.value === 'reset-floating'), false);
  assert.equal(closedMenu.find(i => i.value === 'floating')?.checked, false);
});

test('resolveAlmaPopoverTheme extracts Alma settings and plugin-themes overrides', async t => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    if (u.endsWith('/api/settings')) {
      return Response.json({ general: { theme: 'light' }, ui: { fontSize: 14 } });
    }
    if (u.endsWith('/api/plugin-themes')) {
      return Response.json({
        currentThemeId: 'custom-slate',
        themes: [{
          id: 'custom-slate',
          colors: {
            light: {
              '--popover': '#f8fafc',
              '--border': '#cbd5e1',
              '--primary': '#336699',
            },
          },
        }],
      });
    }
    return new Response(null, { status: 404 });
  });

  const theme = await resolveAlmaPopoverTheme('http://127.0.0.1:23001/');
  assert.deepEqual(theme, {
    appearance: 'light',
    fontSize: 14,
    colors: {
      background: '#f8fafc',
      border: '#cbd5e1',
      primary: '#336699',
    },
  });
});

test('check-updates self-heals missing installUrl via DELETE -> POST -> PUT using independent timeout', async t => {
  const apiCalls = [];
  const notifications = [];
  const openPreview = t.mock.fn(async () => undefined);
  let pluginRef;
  t.mock.method(globalThis, 'setInterval', () => undefined);
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    if (u.includes('/api/status')) return sample(null);
    apiCalls.push({ url: u, method, body: init.body ? JSON.parse(init.body) : undefined, aborted: init.signal?.aborted });
    if (u === 'http://127.0.0.1:23999/api/plugins/updates' && method === 'GET') {
      return Response.json({ updates: [] });
    }
    if (u === 'http://127.0.0.1:23999/api/plugins/alma-magpie-bridge' && method === 'GET') {
      return Response.json({ id: 'alma-magpie-bridge', installUrl: null, settings: { 'almaMagpie.keepBridgeRunning': true } });
    }
    if (u.startsWith('https://api.github.com/repos/KOP-XIAO/alma-magpie-bridge/contents/manifest.json')) {
      return Response.json({ id: 'alma-magpie-bridge', version: '99.0.0' });
    }
    if (u === 'http://127.0.0.1:23999/api/plugins/alma-magpie-bridge' && method === 'DELETE') {
      // Simulate Alma deactivating this running plugin mid-update
      await pluginRef.dispose();
      assert.equal(init.signal?.aborted, false);
      return Response.json({ ok: true });
    }
    if (u === 'https://github.com/KOP-XIAO/alma-magpie-bridge' && method === 'HEAD') {
      return new Response(null, { status: 200 });
    }
    if (u === 'http://127.0.0.1:23999/api/plugins' && method === 'POST') {
      assert.equal(init.signal?.aborted, false);
      return Response.json({ id: 'alma-magpie-bridge', version: '99.0.0' });
    }
    if (u === 'http://127.0.0.1:23999/api/plugins/alma-magpie-bridge/settings' && method === 'PUT') {
      assert.equal(init.signal?.aborted, false);
      return Response.json({ ok: true });
    }
    return new Response(null, { status: 404 });
  });

  const commands = new Map();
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
      showNotification(msg, opts) { notifications.push({ msg, opts }); },
      showWarning() {},
      showQuickPick: async () => null,
    },
  };
  pluginRef = await activate(context, async () => 'check-updates', {
    manageBridge: false,
    almaApiUrl: 'http://127.0.0.1:23999',
    openPreview,
  });
  t.after(() => pluginRef.dispose());
  await settle();

  await commands.get('alma-magpie-bridge.almaMagpie.menu')();
  assert.deepEqual(
    apiCalls.map(c => `${c.method} ${c.url}`),
    [
      'GET http://127.0.0.1:23999/api/plugins/updates',
      'GET http://127.0.0.1:23999/api/plugins/alma-magpie-bridge',
      'GET https://api.github.com/repos/KOP-XIAO/alma-magpie-bridge/contents/manifest.json',
      'HEAD https://github.com/KOP-XIAO/alma-magpie-bridge',
      'DELETE http://127.0.0.1:23999/api/plugins/alma-magpie-bridge',
      'POST http://127.0.0.1:23999/api/plugins',
      'PUT http://127.0.0.1:23999/api/plugins/alma-magpie-bridge/settings',
    ]
  );
  assert.deepEqual(apiCalls[5].body, { sourcePath: 'https://github.com/KOP-XIAO/alma-magpie-bridge' });
  assert.deepEqual(apiCalls[6].body, { 'almaMagpie.keepBridgeRunning': true });
  assert.ok(notifications.some(n => n.msg.includes('linked to GitHub for future one-click updates')));
});

test('check-updates falls back to raw manifest on GitHub API 403 and invokes POST /update when installUrl exists', async t => {
  const apiCalls = [];
  const notifications = [];
  t.mock.method(globalThis, 'setInterval', () => undefined);
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    if (u.includes('/api/status')) return sample(null);
    apiCalls.push(`${method} ${u}`);
    if (u === 'http://127.0.0.1:23999/api/plugins/updates' && method === 'GET') {
      return Response.json({ updates: [] });
    }
    if (u === 'http://127.0.0.1:23999/api/plugins/alma-magpie-bridge' && method === 'GET') {
      return Response.json({ id: 'alma-magpie-bridge', installUrl: 'https://github.com/KOP-XIAO/alma-magpie-bridge' });
    }
    if (u.startsWith('https://api.github.com/')) {
      return new Response('rate limited', { status: 403 });
    }
    if (u === 'https://raw.githubusercontent.com/KOP-XIAO/alma-magpie-bridge/main/manifest.json') {
      return Response.json({ id: 'alma-magpie-bridge', version: '99.0.0' });
    }
    if (u === 'http://127.0.0.1:23999/api/plugins/alma-magpie-bridge/update' && method === 'POST') {
      return Response.json({ id: 'alma-magpie-bridge', version: '99.0.0' });
    }
    return new Response(null, { status: 404 });
  });

  const commands = new Map();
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
      showNotification(msg, opts) { notifications.push({ msg, opts }); },
      showWarning() {},
    },
  };
  const plugin = await activate(context, async () => 'check-updates', {
    manageBridge: false,
    almaApiUrl: 'http://127.0.0.1:23999',
  });
  t.after(() => plugin.dispose());
  await settle();

  await commands.get('alma-magpie-bridge.almaMagpie.menu')();
  assert.deepEqual(apiCalls, [
    'GET http://127.0.0.1:23999/api/plugins/updates',
    'GET http://127.0.0.1:23999/api/plugins/alma-magpie-bridge',
    'GET https://api.github.com/repos/KOP-XIAO/alma-magpie-bridge/contents/manifest.json',
    'GET https://raw.githubusercontent.com/KOP-XIAO/alma-magpie-bridge/main/manifest.json',
    'POST http://127.0.0.1:23999/api/plugins/alma-magpie-bridge/update',
  ]);
  assert.ok(notifications.some(n => n.msg.includes('Updated Alma Magpie Bridge to v99.0.0.')));
});

test('buildPopoverItems shows version transition subtitle when latestVersion is newer', () => {
  const withUpdate = buildPopoverItems({ version: '0.7.0', latestVersion: '0.8.0' });
  assert.equal(withUpdate.find(i => i.value === 'check-updates')?.subtitle, 'v0.7.0 → v0.8.0');
  const upToDate = buildPopoverItems({ version: '0.7.0', latestVersion: '0.7.0' });
  assert.equal(upToDate.find(i => i.value === 'check-updates')?.subtitle, 'v0.7.0');
});

test('getCachedAlmaPopoverTheme serves cached theme across clicks and clearActionPopoverCaches resets it', async t => {
  clearActionPopoverCaches();
  t.after(() => clearActionPopoverCaches());
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    if (u.endsWith('/api/settings')) return Response.json({ general: { theme: 'dark' }, ui: { fontSize: 13 } });
    if (u.endsWith('/api/plugin-themes')) return Response.json({ themes: [] });
    return new Response(null, { status: 404 });
  });

  const t1 = await getCachedAlmaPopoverTheme('http://127.0.0.1:23998');
  const t2 = await getCachedAlmaPopoverTheme('http://127.0.0.1:23998');
  assert.equal(t1.appearance, 'dark');
  assert.deepEqual(t2, t1);
  assert.equal(fetchMock.mock.callCount(), 2);

  clearActionPopoverCaches();
  await getCachedAlmaPopoverTheme('http://127.0.0.1:23998');
  assert.equal(fetchMock.mock.callCount(), 4);
});

test('showActions does not stall when probes hang and tracks sidebar and pip open state', async t => {
  const h = await host(t, sample(null), {
    isFloatingPanelRunning: () => new Promise(() => {}),
    isSidebarOpen: () => new Promise(() => {}),
  });
  const menu = h.commands.get(h.buttons[0].command);
  const t0 = Date.now();
  h.chooseWindow.mock.mockImplementationOnce(async () => 'floating');
  await menu();
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 500, `Expected non-blocking menu open, took ${elapsed}ms`);
  assert.equal(h.chooseWindow.mock.calls[0].arguments[0].floatingOpen, false);
  assert.equal(h.chooseWindow.mock.calls[0].arguments[0].sidebarOpen, false);

  h.chooseWindow.mock.mockImplementationOnce(async () => 'sidebar');
  await menu();
  assert.equal(h.chooseWindow.mock.calls[1].arguments[0].floatingOpen, true);
  assert.equal(h.chooseWindow.mock.calls[1].arguments[0].sidebarOpen, false);

  h.chooseWindow.mock.mockImplementationOnce(async () => 'close-floating');
  await menu();
  assert.equal(h.chooseWindow.mock.calls[2].arguments[0].floatingOpen, true);
  assert.equal(h.chooseWindow.mock.calls[2].arguments[0].sidebarOpen, true);
});

test('status bar item stays left-aligned and supports compactStatusBar formatting and live toggling', async t => {
  for (const [data, fullText, compactText] of [
    [null, '○ Magpie', '○ M'],
    [{ ok: false }, '○ Magpie', '○ M'],
    [{ ok: true, shared: { 'routing.status': { offline: true } } }, '○ Magpie', '○ M'],
    [{ ok: true, shared: { 'routing.status': { active: 2 } } }, '◉ Magpie (2)', '◉ M·2'],
    [{ ok: true, shared: { 'routing.status': { active: 0, recentErr: true } } }, '⚠ Magpie', '⚠ M'],
    [{ ok: true, shared: { 'routing.status': { active: 0, lowQuota: true } } }, '⚠ Magpie', '⚠ M'],
    [{ ok: true, shared: { 'routing.status': { active: 0 } } }, '● Magpie', '● M'],
  ]) {
    assert.equal(formatStatusBarText(data, { compact: false }), fullText);
    assert.equal(formatStatusBarText(data, { compact: true }), compactText);
  }

  let releaseFirst;
  const firstPending = new Promise(resolve => { releaseFirst = resolve; });
  const h = await host(t, firstPending);
  assert.equal(h.buttons[0].alignment, 'left');
  assert.equal(h.buttons[0].priority, 1000);
  assert.equal(h.buttons[0].text, '● Magpie');

  await h.updateSetting('almaMagpie.compactStatusBar', true);
  assert.equal(h.buttons[0].text, '● M');
  await h.updateSetting('almaMagpie.compactStatusBar', false);
  assert.equal(h.buttons[0].text, '● Magpie');

  releaseFirst(sample(null, { active: 3 }));
  await settle();
  assert.equal(h.buttons[0].text, '◉ Magpie (3)');

  await h.updateSetting('almaMagpie.compactStatusBar', true);
  assert.equal(h.buttons[0].text, '◉ M·3');
  await h.updateSetting('almaMagpie.compactStatusBar', false);
  assert.equal(h.buttons[0].text, '◉ Magpie (3)');
});

test('package.json matches root manifest.json identity, version and plugin import hygiene', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(fs.existsSync(new URL('../alma-plugin/manifest.json', import.meta.url)), false);
  assert.equal(manifest.id, 'alma-magpie-bridge');
  assert.equal(manifest.name, 'Alma Magpie Bridge');
  assert.equal(manifest.main, 'alma-plugin/main.js');
  assert.equal(manifest.version, '0.8.4');
  assert.equal(pkg.version, manifest.version);
  for (const name of fs.readdirSync(new URL('../alma-plugin/', import.meta.url))) {
    if (!name.endsWith('.js') && !name.endsWith('.mjs')) continue;
    const src = fs.readFileSync(new URL(`../alma-plugin/${name}`, import.meta.url), 'utf8');
    assert.equal(/\?v=0\./.test(src), false, `Found hardcoded version tag in alma-plugin/${name}`);
  }
});

test('bridge sidebarActive drives Sidebar checkmark in 0ms without calling AX isSidebarOpen probe', async t => {
  let streamCtrl;
  const firstStatus = Response.json({
    ok: true,
    bootId: 'boot-sidebar',
    sidebarActive: true,
    lastNotify: null,
    shared: { 'routing.status': { active: 0 } },
  });
  const openStream = new Response(new ReadableStream({
    start(ctrl) {
      streamCtrl = ctrl;
      ctrl.enqueue(new TextEncoder().encode(
        `event: init\ndata: ${JSON.stringify({ ok: true, bootId: 'boot-sidebar', sidebarActive: true, shared: { 'routing.status': { active: 0 } } })}\n\n`
      ));
    },
  }), { status: 200 });

  const h = await host(t, [firstStatus, openStream], {
    isSidebarOpen: t.mock.fn(() => new Promise(() => {})),
  });
  await settle();

  const menu = h.commands.get(h.buttons[0].command);
  const t0 = Date.now();
  h.chooseWindow.mock.mockImplementationOnce(async () => null);
  await menu();
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 180, `Expected 0ms bridge sidebarActive read, took ${elapsed}ms`);
  assert.equal(h.chooseWindow.mock.calls[0].arguments[0].sidebarOpen, true);
  assert.equal(h.isSidebarOpen.mock.callCount(), 0);

  // Even after clicking Sidebar manually, an SSE sidebar false event clears the checkmark
  h.chooseWindow.mock.mockImplementationOnce(async () => 'sidebar');
  await menu();
  streamCtrl.enqueue(new TextEncoder().encode(
    `event: sidebar\ndata: ${JSON.stringify({ active: false })}\n\n`
  ));
  await settle();

  h.chooseWindow.mock.mockImplementationOnce(async () => null);
  await menu();
  assert.equal(h.chooseWindow.mock.calls[2].arguments[0].sidebarOpen, false);

  // And SSE sidebar true restores it immediately
  streamCtrl.enqueue(new TextEncoder().encode(
    `event: sidebar\ndata: ${JSON.stringify({ active: true })}\n\n`
  ));
  await settle();

  h.chooseWindow.mock.mockImplementationOnce(async () => null);
  await menu();
  assert.equal(h.chooseWindow.mock.calls[3].arguments[0].sidebarOpen, true);
  assert.equal(h.isSidebarOpen.mock.callCount(), 0);
});

test('autoOpenBlankBrowser fills blank workspace on sidebarActive drop and respects guards and toggle reset', async t => {
  let streamCtrl;
  const firstStatus = Response.json({
    ok: true,
    bootId: 'boot-autofill',
    sidebarActive: true,
    lastNotify: null,
    shared: { 'routing.status': { active: 0 } },
  });
  const openStream = new Response(new ReadableStream({
    start(ctrl) {
      streamCtrl = ctrl;
      ctrl.enqueue(new TextEncoder().encode(
        `event: init\ndata: ${JSON.stringify({ ok: true, bootId: 'boot-autofill', sidebarActive: true, shared: { 'routing.status': { active: 0 } } })}\n\n`
      ));
    },
  }), { status: 200 });

  const fillCalls = [];
  const fillBlankBrowserDock = t.mock.fn(async (_url, opts) => {
    fillCalls.push({ attemptedSnapshot: new Set(opts?.attemptedKeys || []) });
    if (opts?.attemptedKeys?.has('herdr:~/CodeX')) {
      return { navigated: false, reason: 'already_attempted', workspaceKey: 'herdr:~/CodeX' };
    }
    return { navigated: true, workspaceKey: 'herdr:~/CodeX', ref: 'e639' };
  });

  const h = await host(t, [firstStatus, openStream], { fillBlankBrowserDock });
  await settle();
  assert.equal(h.interval.mock.callCount(), 2);

  // While sidebarActive is true, watcher tick skips without calling fillBlankBrowserDock
  const watchTick = h.interval.mock.calls[1].arguments[0];
  await watchTick();
  assert.equal(fillBlankBrowserDock.mock.callCount(), 0);

  // Dropping sidebarActive true -> false schedules debounced auto-fill (~300ms)
  streamCtrl.enqueue(new TextEncoder().encode(
    `event: sidebar\ndata: ${JSON.stringify({ active: false })}\n\n`
  ));
  await delay(360);
  assert.equal(fillBlankBrowserDock.mock.callCount(), 1);

  // Next watcher tick passes attemptedKeys containing herdr:~/CodeX so it will not loop
  await watchTick();
  assert.equal(fillBlankBrowserDock.mock.callCount(), 2);
  assert.equal(fillCalls[1].attemptedSnapshot.has('herdr:~/CodeX'), true);

  // Disabling autoOpenBlankBrowser stops watcher & thread.activated triggers
  await h.updateSetting('almaMagpie.autoOpenBlankBrowser', false);
  h.emitEvent('thread.activated', { threadId: 't2' });
  await delay(360);
  await watchTick();
  assert.equal(fillBlankBrowserDock.mock.callCount(), 2);

  // Re-enabling clears attemptedKeys and schedules a fresh check
  await h.updateSetting('almaMagpie.autoOpenBlankBrowser', true);
  await delay(360);
  assert.equal(fillBlankBrowserDock.mock.callCount(), 3);
  assert.equal(fillCalls[2].attemptedSnapshot.size, 0);
});

test('v0.8.4 plugin strips IPv6 brackets, rebinds embedded bridge on bridgeUrl change, and backs off idle autoFill', async t => {
  const started = [];
  const closed = [];
  const tmpModDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alma-magpie-rebind-'));
  fs.writeFileSync(path.join(tmpModDir, 'main.js'), 'export default class R {}');
  t.after(() => fs.rmSync(tmpModDir, { recursive: true, force: true }));

  const settings = new Map([['almaMagpie.bridgeUrl', 'http://[::1]:3429']]);
  const settingsListeners = new Set();
  const intervals = [];
  const intervalMock = t.mock.method(globalThis, 'setInterval', (fn, ms) => {
    intervals.push({ fn, ms });
    return { unref() {} };
  });
  t.mock.method(globalThis, 'fetch', async () => new Response('offline', { status: 503 }));
  const createBridgeServer = t.mock.fn(({ host, port }) => {
    const idx = started.length;
    started.push({ host, port });
    return {
      listen: async () => ({ host, port }),
      close: async () => { closed.push(idx); },
    };
  });
  const fillBlankBrowserDock = t.mock.fn(async () => ({ navigated: false, reason: 'not_blank' }));
  const context = {
    id: 'alma-magpie-bridge',
    settings: {
      get: (k, fb) => settings.get(k) ?? fb,
      update: async (k, v) => {
        settings.set(k, v);
        for (const fn of settingsListeners) fn({ key: k });
      },
      onDidChange: (fn) => {
        settingsListeners.add(fn);
        return { dispose: () => settingsListeners.delete(fn) };
      },
    },
    logger: { info() {}, warn() {} },
    events: { on: () => ({ dispose() {} }) },
    commands: { execute: () => {}, register: () => ({ dispose() {} }) },
    ui: {
      createStatusBarItem: (opts) => ({ ...opts, show() {}, dispose() {} }),
      showNotification() {},
      showWarning() {},
    },
  };
  const plugin = await activate(context, async () => null, {
    manageBridge: true,
    prewarm: false,
    backgroundUpdateCheck: false,
    createBridgeServer,
    resolveModLocation: () => ({ modDir: tmpModDir }),
    fillBlankBrowserDock,
  });
  t.after(() => plugin.dispose());
  await settle();

  assert.equal(started.length, 1);
  assert.equal(started[0].host, '::1');
  assert.equal(started[0].port, 3429);

  await context.settings.update('almaMagpie.bridgeUrl', 'http://127.0.0.1:3430');
  await settle();
  await settle();
  assert.deepEqual(closed, [0], 'previous embedded bridge closes on bridgeUrl change');
  assert.equal(started.length, 2);
  assert.equal(started[1].host, '127.0.0.1');
  assert.equal(started[1].port, 3430);
  assert.ok(intervalMock.mock.callCount() >= 2);
});

test('v0.8.4 autoFill backs off after repeated not_blank polls', async t => {
  const okStatus = () => Response.json({
    ok: true,
    bootId: 'boot-backoff',
    sidebarActive: false,
    lastNotify: null,
    shared: { 'routing.status': { active: 0 } },
  });
  const fillBlankBrowserDock = t.mock.fn(async () => ({ navigated: false, reason: 'not_blank' }));
  const h = await host(t, [okStatus()], { fillBlankBrowserDock });
  const watchTick = h.interval.mock.calls[1].arguments[0];
  await watchTick();
  await watchTick();
  await watchTick();
  assert.equal(fillBlankBrowserDock.mock.callCount(), 2, '3rd immediate poll backs off after 2 not_blank results');
});
