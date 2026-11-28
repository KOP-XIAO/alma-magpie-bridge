import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPreview } from '../alma-plugin/open-preview.mjs';

const closed = 'e199  AXButton "Browser"';
const opened = 'e207  AXButton "Browser"\ne222  AXButton "Focus mode (full-width preview)"';
const base = 'http://127.0.0.1:3426/';

function fakeAlma(...states) {
  const calls = [];
  return { calls, run: async args => {
    calls.push(args);
    if (args[1] === 'snap' || args[1] === 'eval') return states.shift() ?? assert.fail('Unexpected AX read');
    return '';
  } };
}

test('a closed dock opens through a unique native Browser button before navigation', async () => {
  const { calls, run } = fakeAlma(closed, opened, 'false');
  assert.equal(await openPreview(base, {}, run), undefined);
  assert.deepEqual(calls.map(args => args[1]), ['snap', 'click', 'snap', 'goto', 'pip', 'eval']);
  assert.deepEqual(calls[1], ['cu', 'click', 'e199', '--strategy=ax']);
  assert.deepEqual(calls.slice(-3,-1), [['iab', 'goto', base], ['iab', 'pip', 'hide']]);
});

test('the dock can appear asynchronously after one click', async () => {
  const { calls, run } = fakeAlma(closed, closed, opened, 'false');
  assert.equal(await openPreview(base, {}, run), undefined);
  assert.equal(calls.filter(args => args[1] === 'click').length, 1);
  assert.deepEqual(calls[0], ['cu', 'snap', 'com.yetone.alma', '--depth=6', '--all']);
  assert.deepEqual(calls.at(-2), ['iab', 'pip', 'hide']);
});

test('opening again keeps the dock open and exits compact mode', async () => {
  const { calls, run } = fakeAlma(opened, 'false');
  await openPreview(`${base}?demo=1&pip=1`, {}, run);
  assert.deepEqual(calls.slice(1,3), [['iab', 'goto', `${base}?demo=1`], ['iab', 'pip', 'hide']]);
});

test('ambiguous or unavailable Browser controls leave Alma’s native fallback visible', async () => {
  for (const state of ['', `${closed}\ne210  AXButton "Browser"`]) {
    const { calls, run } = fakeAlma(state);
    assert.match(await openPreview(base, {}, run), /click the floating preview/);
    assert.deepEqual(calls.map(args => args[1]), ['snap', 'goto']);
  }
});

test('the independent float uses the visible dock content dimensions without changing the active tab', async () => {
  const size = { width: 299, height: 746 };
  const { run, calls } = fakeAlma(opened, JSON.stringify(size));
  let cached, launched;
  await openPreview(`${base}?pip=1`, { pip: true, demo: true }, run, {
    cache: { put: async v => { cached = v; } },
    openPanel: async (url, frame) => { launched = { url, frame }; },
  });
  assert.deepEqual(cached, size);
  assert.deepEqual(launched, { url: `${base}?demo=1`, frame: size });
  assert.deepEqual(calls.map(a => a[1]), ['snap', 'eval']);
});

test('Herdr or a closed sidebar uses the last measured size without navigating Alma', async () => {
  for (const [stored, expected] of [[{width: 350, height: 720}, {width: 350, height: 720}], [null, {}]]) {
    const { run, calls } = fakeAlma('');
    let frame;
    await openPreview(base, {pip:true}, run, {
      cache: { get: async () => stored }, openPanel: async (_url, size) => { frame = size; },
    });
    assert.deepEqual(frame, expected);
    assert.deepEqual(calls.map(a => a[1]), ['snap']);
  }
});

test('closing the floating window skips AX inspection and supports Chinese Alma AX controls', async () => {
  let closePayload;
  const { run, calls } = fakeAlma('e10  AXButton "浏览器"\ne20  AXButton "专注模式"');
  await openPreview(base, { pip: true, action: 'close' }, run, {
    openPanel: async (_url, opts) => { closePayload = opts; },
  });
  assert.deepEqual(closePayload, { action: 'close' });
  assert.equal(calls.length, 0);

  const zh = fakeAlma('e10  AXButton "浏览器"', 'e10  AXButton "浏览器"\ne20  AXButton "专注模式"', 'false');
  assert.equal(await openPreview(base, {}, zh.run), undefined);
  assert.deepEqual(zh.calls[1], ['cu', 'click', 'e10', '--strategy=ax']);
});
