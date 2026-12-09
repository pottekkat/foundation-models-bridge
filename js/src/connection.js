import { exception } from './errors.js';

export const HOST = 'io.github.pottekkat.foundation_models_bridge';
export const PORT_NAME = 'foundation-models-bridge';

const problems = {
  'not-found': [
    'NotSupportedError',
    "Foundation Models Bridge isn't installed."
  ],
  'not-approved': [
    'NotAllowedError',
    "Foundation Models Bridge hasn't approved this extension."
  ],
  unreachable: ['UnknownError', 'Foundation Models Bridge stopped responding.']
};

/** The connection to the app failed. `status` says why. */
export class ConnectionError extends DOMException {
  /** @param {keyof problems} status */
  constructor(status) {
    const [name, message] = problems[status];
    super(message, name);
    this.status = status;
  }
}

/**
 * Sorts Chrome's native messaging errors. Chrome reports a missing or
 * unregistered host as "not found", and an extension that isn't in the
 * host's `allowed_origins` as "forbidden".
 * @param {string} [message]
 */
function statusOf(message = '') {
  if (message.includes('not found')) return 'not-found';
  if (message.includes('forbidden')) return 'not-approved';
  return 'unreachable';
}

/**
 * Sends requests to the native host and matches replies to them by ID.
 * Extension pages and service workers talk to the host directly. Content
 * scripts can't, so they go through the relay in the service worker.
 *
 * The port closes a few seconds after the last reply, so the requests behind
 * one call, such as creating a session and then prompting it, share one host
 * process. The host keeps no state between requests, so a closed port costs
 * nothing but a restart.
 */
class Connection {
  /** How long an idle port stays open, in milliseconds. */
  idleTimeout = 5000;
  /** @type {chrome.runtime.Port | null} */
  #port = null;
  #pending = new Map();
  #lastID = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #idleTimer;

  /**
   * @param {object} message
   * @param {{ signal?: AbortSignal, onChunk?: (text: string) => void }} [options]
   */
  request(message, { signal, onChunk } = {}) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const id = this.#nextID();
      const abort = () => {
        this.#settle(id);
        this.#post({ id: this.#nextID(), cmd: 'abort', target: id });
        reject(signal.reason);
        this.#closeIfIdle();
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.#pending.set(id, {
        resolve,
        reject,
        onChunk,
        stopListening: () => signal?.removeEventListener('abort', abort)
      });
      this.#post({ id, ...message });
    });
  }

  #nextID() {
    return String(++this.#lastID);
  }

  #post(message) {
    clearTimeout(this.#idleTimer);
    try {
      this.#port ??= this.#connect();
      this.#port.postMessage(message);
    } catch {
      this.#fail('unreachable');
    }
  }

  #connect() {
    const port =
      typeof chrome.runtime.connectNative === 'function'
        ? chrome.runtime.connectNative(HOST)
        : chrome.runtime.connect({ name: PORT_NAME });
    port.onMessage.addListener((message) => this.#receive(message));
    port.onDisconnect.addListener(() => {
      const status = statusOf(chrome.runtime.lastError?.message);
      if (port === this.#port) this.#fail(status);
    });
    return port;
  }

  #receive(message) {
    if (message.type === 'disconnect') {
      this.#fail(statusOf(message.error));
      return;
    }
    const request = this.#pending.get(message.id);
    if (!request) return;
    if (message.type === 'chunk') {
      request.onChunk?.(message.text);
      return;
    }
    this.#settle(message.id);
    if (message.type === 'result') request.resolve(message.value);
    else request.reject(exception(message));
    this.#closeIfIdle();
  }

  #settle(id) {
    this.#pending.get(id)?.stopListening();
    this.#pending.delete(id);
  }

  /** @param {keyof problems} status */
  #fail(status) {
    clearTimeout(this.#idleTimer);
    this.#port?.disconnect();
    this.#port = null;
    for (const [id, request] of this.#pending) {
      this.#settle(id);
      request.reject(new ConnectionError(status));
    }
  }

  #closeIfIdle() {
    if (this.#pending.size > 0) return;
    clearTimeout(this.#idleTimer);
    this.#idleTimer = setTimeout(() => {
      this.#port?.disconnect();
      this.#port = null;
    }, this.idleTimeout);
    // Node's test runner shouldn't wait for it. Browsers return a number.
    this.#idleTimer.unref?.();
  }
}

export const connection = new Connection();
