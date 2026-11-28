import assert from 'node:assert/strict';
import test from 'node:test';
import { makePanelRequest } from '../alma-plugin/floating-panel.mjs';

test('floating requests preserve the dock URL and measured content dimensions', () => {
  assert.deepEqual(makePanelRequest('http://127.0.0.1:3426/?demo=1', { width: 413.8, height: 620 }), {
    url: 'http://127.0.0.1:3426/?demo=1', width: 414, height: 620,
  });
  assert.deepEqual(makePanelRequest('http://[::1]:4400', { width: NaN, height: -3 }), { url: 'http://[::1]:4400/' });
});

test('floating requests require a local bridge root', () => {
  for (const url of ['https://localhost/', 'http://example.org/', 'file:///etc/passwd', 'http://user@localhost/', 'http://localhost/api/status']) {
    assert.throws(() => makePanelRequest(url));
  }
});

test('floating requests encode optional toggle/close actions and frame resets cleanly', () => {
  assert.deepEqual(makePanelRequest('http://127.0.0.1:3426/', { action: 'toggle', resetFrame: true }), {
    url: 'http://127.0.0.1:3426/', action: 'toggle', resetFrame: true,
  });
  assert.deepEqual(makePanelRequest('http://127.0.0.1:3426/', { action: 'close' }), {
    url: 'http://127.0.0.1:3426/', action: 'close',
  });
  assert.throws(() => makePanelRequest('http://127.0.0.1:3426/', { action: 'open' }));
});
