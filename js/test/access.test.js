import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestAccess } from '../src/access.js';
import { installChrome } from './fake-chrome.js';

test('requestAccess percent-encodes the name for URLComponents', () => {
  installChrome({});
  chrome.runtime.getManifest = () => ({ name: 'Notes + Summaries' });
  let opened;
  globalThis.location = { assign: (url) => (opened = url) };
  requestAccess();
  assert.equal(
    opened,
    'foundation-models-bridge://approve?id=abcdefghijklmnopabcdefghijklmnop&name=Notes%20%2B%20Summaries'
  );
});

test('requestAccess refuses content scripts and service workers', () => {
  installChrome({}, { contentScript: true });
  globalThis.location = { assign() {} };
  assert.throws(requestAccess, TypeError);

  // A service worker has native messaging but a location without assign().
  installChrome({});
  globalThis.location = {};
  assert.throws(requestAccess, TypeError);
});
