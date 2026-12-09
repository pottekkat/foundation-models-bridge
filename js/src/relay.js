import { HOST, PORT_NAME } from './connection.js';

/**
 * Lets this extension's content scripts use the bridge. Content scripts
 * can't open native ports, so each one connects to the service worker, which
 * opens a native port for it and passes messages both ways.
 *
 * Call it at the top level of the service worker, so the listener is in
 * place before Chrome delivers the first connection. Calling it again does
 * nothing.
 */
export function startRelay() {
  if (!chrome.runtime.onConnect.hasListener(relay)) {
    chrome.runtime.onConnect.addListener(relay);
  }
}

/** @param {chrome.runtime.Port} port */
function relay(port) {
  if (port.name !== PORT_NAME) return;
  let host;
  const close = (error) => {
    try {
      port.postMessage({ type: 'disconnect', error });
    } catch {
      // The content script has already gone.
    }
    port.disconnect();
    host?.disconnect();
  };
  try {
    host = chrome.runtime.connectNative(HOST);
  } catch (error) {
    close(error.message);
    return;
  }
  host.onMessage.addListener((message) => forward(message, port, close));
  host.onDisconnect.addListener(() => close(chrome.runtime.lastError?.message));
  port.onMessage.addListener((message) => forward(message, host, close));
  port.onDisconnect.addListener(() => host.disconnect());
}

/** Passes a message on, or closes both ports if the receiving one is gone. */
function forward(message, to, close) {
  try {
    to.postMessage(message);
  } catch (error) {
    close(error.message);
  }
}
