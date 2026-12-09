import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PORT_NAME } from '../src/connection.js';
import { startRelay } from '../src/relay.js';
import { FakeHost, installChrome, settle } from './fake-chrome.js';

function connectContentScript(name = PORT_NAME) {
  const port = chrome.runtime.connect({ name });
  const messages = [];
  port.onMessage.addListener((message) => messages.push(message));
  return { port, messages };
}

test('the relay passes messages both ways', async () => {
  const host = new FakeHost();
  installChrome(host);
  startRelay();
  const { port, messages } = connectContentScript();
  port.postMessage({ id: '1', cmd: 'availability', options: {} });
  await settle();
  assert.deepEqual(messages, [{ id: '1', type: 'result', value: 'available' }]);

  port.disconnect();
  await settle();
  assert.equal(host.openPorts, 0);
});

test('the relay reports why the host disconnected', async () => {
  const host = new FakeHost();
  host.failure = 'Specified native messaging host not found.';
  installChrome(host);
  startRelay();
  const { port, messages } = connectContentScript();
  let disconnected = false;
  port.onDisconnect.addListener(() => (disconnected = true));
  await settle();
  assert.deepEqual(messages, [{ type: 'disconnect', error: host.failure }]);
  assert.ok(disconnected);
});

test('the relay ignores other ports', async () => {
  const host = new FakeHost();
  installChrome(host);
  startRelay();
  connectContentScript('something-else');
  await settle();
  assert.equal(host.ports.length, 0);
});

test('the relay reports a native port that fails to open', async () => {
  const host = new FakeHost();
  host.throws = true;
  installChrome(host);
  startRelay();
  const { messages } = connectContentScript();
  await settle();
  assert.deepEqual(messages, [
    { type: 'disconnect', error: 'Extension context invalidated.' }
  ]);
});

test('starting the relay twice relays once', async () => {
  const host = new FakeHost();
  installChrome(host);
  startRelay();
  startRelay();
  connectContentScript();
  await settle();
  assert.equal(host.ports.length, 1);
});

test('the relay closes both ports when the content script is gone', async () => {
  const host = new FakeHost();
  installChrome(host);
  chrome.runtime.onConnect.addListener((port) => {
    port.postMessage = () => {
      throw new Error('Attempting to use a disconnected port object');
    };
  });
  startRelay();
  const { port } = connectContentScript();
  port.postMessage({ id: '1', cmd: 'availability', options: {} });
  await settle();
  assert.equal(host.openPorts, 0);
});
