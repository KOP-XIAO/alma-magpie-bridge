import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { activate } from '../alma-plugin/main.js';

const sample = (lastNotify, routing = {}) => Response.json({
  ok: true, lastNotify, shared: { 'routing.status': routing },
});
const alert = (ts, body = 'Alma → codex (499)') => ({
  ts, level: 'error', title: 'Magpie Request Failed', body,
});

async function host(t, first) {
  const buttons = [];
  const chooseWindow = t.mock.fn(async () => null);
  const showWarning = t.mock.fn();
  const execute = t.mock.fn();
  const interval = t.mock.method(globalThis, 'setInterval', () => undefined);
  const notifications = [];
  const commands = new Map();
  const settings = new Map();
  const responses = [first];
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    assert.ok(responses.length, 'unexpected status request');
    return responses.shift();
  });
  const context = {
    id: 'alma-magpie-status',
    settings: { get: (key, fallback) => settings.get(key) ?? fallback },
    logger: { warn() {} },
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
  const plugin = await activate(context, chooseWindow);
  t.after(() => plugin.dispose());
  await settle();
  const tick = interval.mock.calls[0].arguments[0];
  const poll = response => { responses.push(response); return tick(); };
  return { plugin, buttons, commands, notifications, settings, tick, poll, fetch, chooseWindow, showWarning, execute };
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
  h.plugin.dispose();
  assert.equal(h.fetch.mock.calls.at(-1).arguments[1].signal.aborted, true);
  release(sample(alert(10), { recentErr: true }));
  await Promise.all([a, b]);
  assert.equal(h.buttons[0].text, previousStatus);
  assert.deepEqual(h.notifications, []);
  assert.ok(h.buttons.every(button => !button.visible));
  assert.equal(h.commands.size, 0);
});

test('the single Magpie button dispatches only the two native choices', async t => {
  const h = await host(t, sample(null));
  assert.deepEqual(h.buttons.map(b => [b.text, b.visible, b.command]), [
    ['● Magpie', true, 'alma-magpie-status.almaMagpie.menu'],
  ]);
  const menu = h.commands.get(h.buttons[0].command);
  for (const picked of ['sidebar', 'floating', null, 'unrelated.command']) {
    h.chooseWindow.mock.mockImplementationOnce(async () => picked);
    await menu();
  }
  const routes = h.execute.mock.calls.map(call => call.arguments[0]);
  assert.deepEqual(routes, ['almaMagpie.open', 'almaMagpie.pip']);
  for (const route of routes) assert.ok(h.commands.has(`alma-magpie-status.${route}`));
  assert.equal(h.showWarning.mock.callCount(), 0);
});

test('a failed native menu reports recovery and can be opened again', async t => {
  const h = await host(t, sample(null));
  const menu = h.commands.get(h.buttons[0].command);
  h.chooseWindow.mock.mockImplementationOnce(async () => { throw new Error('Missing native helper'); });
  await menu();
  assert.equal(h.execute.mock.callCount(), 0);
  assert.match(h.showWarning.mock.calls[0].arguments[0], /command palette.*Missing native helper/);
  h.chooseWindow.mock.mockImplementationOnce(async () => 'sidebar');
  await menu();
  assert.deepEqual(h.execute.mock.calls[0].arguments, ['almaMagpie.open']);
});

test('repeated clicks open one menu and a late choice after disposal is ignored', async t => {
  const h = await host(t, sample(null));
  const menu = h.commands.get(h.buttons[0].command);
  let finish;
  h.chooseWindow.mock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = menu();
  await menu();
  assert.equal(h.chooseWindow.mock.callCount(), 1);
  const { signal } = h.chooseWindow.mock.calls[0].arguments[0];
  assert.equal(signal.aborted, false);
  h.plugin.dispose();
  assert.equal(signal.aborted, true);
  finish('floating');
  await pending;
  assert.equal(h.execute.mock.callCount(), 0);
});
