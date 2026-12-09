import { ConnectionError, connection } from './connection.js';

/**
 * Reports whether this extension can reach Foundation Models Bridge:
 * `'connected'`, `'not-found'` when the app isn't installed, `'not-approved'`
 * when the user hasn't allowed this extension, or `'unreachable'`.
 * @returns {Promise<'connected' | 'not-found' | 'not-approved' | 'unreachable'>}
 */
export async function status() {
  try {
    await connection.request({ cmd: 'availability', options: {} });
    return 'connected';
  } catch (error) {
    if (error instanceof ConnectionError) return error.status;
    throw error;
  }
}

/**
 * Opens Foundation Models Bridge and asks the user to allow this extension.
 * Call it from a click handler in an extension page, such as a popup or an
 * options page. In a content script the browser would ask the user on the
 * web page's behalf, so content scripts open an extension page instead.
 */
export function requestAccess() {
  if (
    typeof chrome.runtime.connectNative !== 'function' ||
    typeof globalThis.location?.assign !== 'function'
  ) {
    throw new TypeError(
      'Call requestAccess() from an extension page, not a content script or service worker.'
    );
  }
  const { name } = chrome.runtime.getManifest();
  location.assign(
    `foundation-models-bridge://approve?id=${chrome.runtime.id}&name=${encodeURIComponent(name)}`
  );
}
