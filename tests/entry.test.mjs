import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fillBlankBrowserDock,
  findAddressBar,
  findBlankBrowserInElements,
  inspectBlankBrowserDock,
  isSidebarOpen,
  openPreview,
} from '../alma-plugin/open-preview.mjs';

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

test('the independent float reads cached dock dimensions without blocking on AX calls', async () => {
  const size = { width: 299, height: 746 };
  const { run, calls } = fakeAlma();
  let launched;
  await openPreview(`${base}?pip=1`, { pip: true, demo: true }, run, {
    cache: { get: async () => size, put: async () => assert.fail('Floating open should not write dock cache') },
    openPanel: async (url, frame) => { launched = { url, frame }; },
  });
  assert.deepEqual(launched, { url: `${base}?demo=1`, frame: size });
  assert.equal(calls.length, 0);
});

test('floating open handles missing cache and resetFrame without AX inspection', async () => {
  for (const [stored, extra, expected] of [
    [{ width: 350, height: 720 }, {}, { width: 350, height: 720 }],
    [{ width: 350, height: 720 }, { resetFrame: true }, { width: 350, height: 720, resetFrame: true }],
    [null, {}, {}],
  ]) {
    const { run, calls } = fakeAlma();
    let frame;
    await openPreview(base, { pip: true, ...extra }, run, {
      cache: {
        get: async () => {
          if (!stored) throw new Error('ENOENT');
          return stored;
        },
      },
      openPanel: async (_url, opts) => { frame = opts; },
    });
    assert.deepEqual(frame, expected);
    assert.equal(calls.length, 0);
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

test('isSidebarOpen requires both visible dock toolbar and matching Magpie page in Alma IAB', async () => {
  const dockOpen = fakeAlma(opened, 'true\n');
  assert.equal(await isSidebarOpen(base, dockOpen.run), true);
  assert.equal(dockOpen.calls.length, 2);

  const offscreenWebview = fakeAlma(closed, 'true');
  assert.equal(await isSidebarOpen(base, offscreenWebview.run), false);

  const wrongUrl = fakeAlma(opened, 'false');
  assert.equal(await isSidebarOpen(base, wrongUrl.run), false);

  const failing = async () => { throw new Error('alma offline'); };
  assert.equal(await isSidebarOpen(base, failing), false);
  assert.equal(await isSidebarOpen('not-a-url', dockOpen.run), false);
});

const herdrBlankDock = [
  'e867  AXButton "Browser"',
  'e3528 AXButton "Picture in Picture — float this browser tab on top so you can watch it anywhere" [disabled]',
  'e3529 AXTextField',
  'e3530 AXButton "Add the whole page as a reference" [disabled]',
  'e3531 AXButton "Open in Browser" [disabled]',
].join('\n');

const herdrLoadedDock = [
  'e867  AXButton "Browser"',
  'e3528 AXButton "Picture in Picture — float this browser tab on top so you can watch it anywhere"',
  `e3529 AXTextField = "${base}"`,
  'e3530 AXButton "Add the whole page as a reference"',
  'e3531 AXButton "Open in Browser"',
].join('\n');

test('herdr blank dock with [disabled] PiP does not click Browser and falls back to AX address bar when iab goto fails', async () => {
  const calls = [];
  const run = async args => {
    calls.push(args);
    if (args[1] === 'snap') return herdrBlankDock;
    if (args[1] === 'goto') throw new Error('No in-app browser is open. Open the artifact Preview panel first.');
    return '';
  };
  assert.equal(await openPreview(base, {}, run), undefined);
  assert.equal(calls.some(args => args[1] === 'click' && args[2] === 'e867'), false);
  assert.deepEqual(calls, [
    ['cu', 'snap', 'com.yetone.alma', '--depth=6', '--all'],
    ['iab', 'goto', base],
    ['cu', 'click', 'e3529', '--no-cursor'],
    ['cu', 'type', 'e3529', base, '--no-cursor'],
    ['cu', 'click', 'e3529', '--no-cursor'],
    ['cu', 'press_key', 'Return'],
  ]);
});

test('herdr closed dock opens via unique Browser button then navigates via AX address bar when iab goto fails', async () => {
  const snaps = ['e867  AXButton "Browser"', herdrBlankDock];
  const calls = [];
  const run = async args => {
    calls.push(args);
    if (args[1] === 'snap') return snaps.shift() ?? herdrBlankDock;
    if (args[1] === 'goto') throw new Error('No in-app browser open.');
    return '';
  };
  assert.equal(await openPreview(base, {}, run), undefined);
  assert.deepEqual(calls, [
    ['cu', 'snap', 'com.yetone.alma', '--depth=6', '--all'],
    ['cu', 'click', 'e867', '--strategy=ax'],
    ['cu', 'snap', 'com.yetone.alma', '--depth=6', '--all'],
    ['iab', 'goto', base],
    ['cu', 'click', 'e3529', '--no-cursor'],
    ['cu', 'type', 'e3529', base, '--no-cursor'],
    ['cu', 'click', 'e3529', '--no-cursor'],
    ['cu', 'press_key', 'Return'],
  ]);
});

test('herdr blank dock still falls back to AX address bar if iab goto hits an offscreen tab and visible dock stays blank', async () => {
  const snaps = [herdrBlankDock, herdrBlankDock];
  const calls = [];
  const run = async args => {
    calls.push(args);
    if (args[1] === 'snap') return snaps.shift() ?? herdrBlankDock;
    if (args[1] === 'eval') return 'false';
    return '';
  };
  assert.equal(await openPreview(base, {}, run), undefined);
  assert.deepEqual(calls, [
    ['cu', 'snap', 'com.yetone.alma', '--depth=6', '--all'],
    ['iab', 'goto', base],
    ['iab', 'pip', 'hide'],
    ['iab', 'eval', 'location.origin === "http://127.0.0.1:3426" && !!document.getElementById("magpie-viewport") && ({width:innerWidth,height:innerHeight})'],
    ['cu', 'snap', 'com.yetone.alma', '--depth=6', '--all'],
    ['cu', 'click', 'e3529', '--no-cursor'],
    ['cu', 'type', 'e3529', base, '--no-cursor'],
    ['cu', 'click', 'e3529', '--no-cursor'],
    ['cu', 'press_key', 'Return'],
  ]);
});

test('native Alma dock with AXTextField skips AX typing once iab goto loads the target page', async () => {
  const snaps = [herdrBlankDock, herdrLoadedDock];
  const calls = [];
  const run = async args => {
    calls.push(args);
    if (args[1] === 'snap') return snaps.shift() ?? herdrLoadedDock;
    if (args[1] === 'eval') return JSON.stringify({ width: 410, height: 820 });
    return '';
  };
  const cache = { put: async () => {} };
  assert.equal(await openPreview(base, {}, run, { cache }), undefined);
  assert.equal(calls.some(args => args[1] === 'type'), false);
  assert.equal(calls.some(args => args[1] === 'press'), false);
});

test('findAddressBar ignores distant or disabled AXTextFields', () => {
  const tree = [
    'e100 AXTextField = "chat search"',
    ...Array.from({ length: 8 }, (_, idx) => `e${101 + idx} AXButton "Msg ${idx}"`),
    'e500 AXButton "Picture in Picture — float this browser tab on top so you can watch it anywhere" [disabled]',
    'e501 AXTextField [disabled]',
    'e502 AXTextField = "https://example.com"',
    'e503 AXButton "Open in Browser"',
  ].join('\n');
  assert.deepEqual(findAddressBar(tree), { ref: 'e502', value: 'https://example.com' });
  assert.equal(findAddressBar('e100 AXTextField = "chat search"'), null);
});

const qxParserDepth1Elements = [
  { ref: 'e1', role: 'AXWindow', enabled: true, focused: false, title: 'Alma' },
  {
    ref: 'e629',
    role: 'AXButton',
    enabled: true,
    focused: false,
    title: 'QX-Parser 维护',
    description: "Coding · Idle · ~/Documents/Documents - KOP's MacBook Pro/CodeX",
  },
  { ref: 'e241', role: 'AXButton', enabled: true, focused: false, title: 'Browser' },
  { ref: 'e635', role: 'AXButton', enabled: false, focused: false, title: 'Refresh' },
  {
    ref: 'e638',
    role: 'AXButton',
    enabled: false,
    focused: false,
    title: 'Picture in Picture — float this browser tab on top so you can watch it anywhere',
  },
  { ref: 'e639', role: 'AXTextField', enabled: true, focused: false, value: null },
  { ref: 'e640', role: 'AXButton', enabled: false, focused: false, title: 'Add the whole page as a reference' },
  { ref: 'e641', role: 'AXButton', enabled: false, focused: false, title: 'Open in Browser' },
];

test('findBlankBrowserInElements detects blank QX-Parser Browser dock and guards non-blank/focused states', () => {
  assert.deepEqual(findBlankBrowserInElements(qxParserDepth1Elements), {
    ref: 'e639',
    workspaceKey: "herdr:~/Documents/Documents - KOP's MacBook Pro/CodeX",
  });

  // PiP already enabled
  assert.equal(
    findBlankBrowserInElements(
      qxParserDepth1Elements.map((el) => (el.ref === 'e638' ? { ...el, enabled: true } : el))
    ),
    null
  );

  // Refresh or Open in Browser enabled
  assert.equal(
    findBlankBrowserInElements(
      qxParserDepth1Elements.map((el) => (el.ref === 'e635' ? { ...el, enabled: true } : el))
    ),
    null
  );
  assert.equal(
    findBlankBrowserInElements(
      qxParserDepth1Elements.map((el) => (el.ref === 'e641' ? { ...el, enabled: true } : el))
    ),
    null
  );

  // User currently typing in address bar (focused: true)
  assert.equal(
    findBlankBrowserInElements(
      qxParserDepth1Elements.map((el) => (el.ref === 'e639' ? { ...el, focused: true } : el))
    ),
    null
  );

  // Non-empty address bar
  assert.equal(
    findBlankBrowserInElements(
      qxParserDepth1Elements.map((el) => (el.ref === 'e639' ? { ...el, value: 'https://example.com' } : el))
    ),
    null
  );
  assert.equal(
    findBlankBrowserInElements(
      qxParserDepth1Elements.map((el) => (el.ref === 'e639' ? { ...el, value: 'https://example.com' } : el)),
      new URL(base)
    ),
    null
  );

  // Unsubmitted matching targetUrl when PiP/Refresh/Open in Browser are still disabled
  assert.deepEqual(
    findBlankBrowserInElements(
      qxParserDepth1Elements.map((el) => (el.ref === 'e639' ? { ...el, value: base } : el)),
      new URL(base)
    ),
    {
      ref: 'e639',
      workspaceKey: "herdr:~/Documents/Documents - KOP's MacBook Pro/CodeX",
    }
  );

  // Browser dock closed / absent
  assert.equal(
    findBlankBrowserInElements(qxParserDepth1Elements.filter((el) => el.ref !== 'e638')),
    null
  );
});

test('inspectBlankBrowserDock checks Alma active state and avoids snap when missing or inactive', async () => {
  let snapCalls = 0;
  const makeFetch = (appsList, elements = qxParserDepth1Elements) => async (url) => {
    if (String(url).endsWith('/api/computer-use/apps')) {
      return Response.json({ apps: appsList });
    }
    snapCalls += 1;
    return Response.json({ elements });
  };

  assert.deepEqual(
    await inspectBlankBrowserDock({ fetchImpl: makeFetch([]) }),
    { status: 'app_missing' }
  );
  assert.equal(snapCalls, 0);

  assert.deepEqual(
    await inspectBlankBrowserDock({ fetchImpl: makeFetch([{ bundle: 'com.yetone.alma', pid: 62578, active: false }]) }),
    { status: 'inactive', pid: 62578 }
  );
  assert.equal(snapCalls, 0);

  assert.deepEqual(
    await inspectBlankBrowserDock({ fetchImpl: makeFetch([{ bundle: 'com.yetone.alma', pid: 62578, active: true }]) }),
    {
      status: 'blank',
      ref: 'e639',
      workspaceKey: "herdr:~/Documents/Documents - KOP's MacBook Pro/CodeX",
      pid: 62578,
    }
  );
  assert.equal(snapCalls, 1);
});

test('fillBlankBrowserDock prefers iab goto when post-snap clears blank state and falls back to press_key Return otherwise', async () => {
  const loadedElements = qxParserDepth1Elements.map((el) =>
    ['e635', 'e638', 'e641'].includes(el.ref) ? { ...el, enabled: true } : el
  );
  let snapSeq = [qxParserDepth1Elements, loadedElements];
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/api/computer-use/apps')) {
      return Response.json({ apps: [{ bundle: 'com.yetone.alma', pid: 62578, active: true }] });
    }
    return Response.json({ elements: snapSeq.shift() ?? loadedElements });
  };
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    return '';
  };
  const attemptedKeys = new Set();

  const first = await fillBlankBrowserDock(`${base}?pip=1`, { fetchImpl, run, attemptedKeys });
  assert.deepEqual(first, {
    navigated: true,
    workspaceKey: "herdr:~/Documents/Documents - KOP's MacBook Pro/CodeX",
    ref: 'e639',
    via: 'iab',
  });
  assert.deepEqual(calls, [
    ['iab', 'goto', base],
    ['iab', 'pip', 'hide'],
  ]);

  attemptedKeys.add(first.workspaceKey);
  snapSeq = [qxParserDepth1Elements];
  const second = await fillBlankBrowserDock(base, { fetchImpl, run, attemptedKeys });
  assert.deepEqual(second, {
    navigated: false,
    reason: 'already_attempted',
    workspaceKey: "herdr:~/Documents/Documents - KOP's MacBook Pro/CodeX",
  });
  assert.equal(calls.length, 2);

  // When iab goto fails or leaves visible dock blank, fall back to AX click + type + click + press_key Return --pid
  const axCalls = [];
  snapSeq = [qxParserDepth1Elements];
  const fallbackRes = await fillBlankBrowserDock(base, {
    fetchImpl,
    run: async (args) => {
      axCalls.push(args);
      if (args[1] === 'goto') throw new Error('No in-app browser open.');
      return '';
    },
    attemptedKeys: new Set(),
  });
  assert.deepEqual(fallbackRes, {
    navigated: true,
    workspaceKey: "herdr:~/Documents/Documents - KOP's MacBook Pro/CodeX",
    ref: 'e639',
    via: 'ax',
  });
  assert.deepEqual(axCalls, [
    ['iab', 'goto', base],
    ['cu', 'click', 'e639', '--no-cursor'],
    ['cu', 'type', 'e639', base, '--no-cursor'],
    ['cu', 'click', 'e639', '--no-cursor'],
    ['cu', 'press_key', 'Return', '--pid=62578'],
  ]);
});
