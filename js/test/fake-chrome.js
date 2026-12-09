class FakeEvent {
  #listeners = new Set();
  addListener(listener) {
    this.#listeners.add(listener);
  }
  hasListener(listener) {
    return this.#listeners.has(listener);
  }
  dispatch(...args) {
    for (const listener of this.#listeners) listener(...args);
  }
}

/** Chrome delivers port events as tasks, not microtasks. */
const deliver = (callback) => setTimeout(callback);

class FakePort {
  onMessage = new FakeEvent();
  onDisconnect = new FakeEvent();
  peer = null;
  connected = true;

  constructor(name) {
    this.name = name;
  }

  postMessage(message) {
    if (!this.connected)
      throw new Error('Attempting to use a disconnected port object');
    const copy = JSON.parse(JSON.stringify(message));
    deliver(() => this.peer.receive(copy));
  }

  disconnect() {
    if (!this.connected) return;
    this.connected = false;
    deliver(() => this.peer.close());
  }

  receive(message) {
    if (this.connected) this.onMessage.dispatch(message);
  }

  close(error) {
    if (!this.connected) return;
    this.connected = false;
    chrome.runtime.lastError = error && { message: error };
    this.onDisconnect.dispatch(this);
    chrome.runtime.lastError = undefined;
  }
}

function pair(name) {
  const a = new FakePort(name);
  const b = new FakePort(name);
  a.peer = b;
  b.peer = a;
  return [a, b];
}

/**
 * A stand-in for the native host. It answers like the Swift engine: token
 * counts are the number of characters, and responses echo the last message.
 */
export class FakeHost {
  received = [];
  /** Set to Chrome's error message to make the next connection fail. */
  failure = undefined;
  /** Set to make `connectNative` throw, as it does in an invalidated context. */
  throws = false;
  contextWindow = 4096;
  availability = 'available';
  /** Set to reply with this text instead of echoing the last message. */
  response = undefined;
  /** Set to end the reply with these tool calls when the request has tools. */
  toolCalls = undefined;
  /** Set to run out of room while replying, after streaming the reply. */
  overflowsReply = false;
  /** Holds generation until `release()` is called. */
  paused = false;
  #waiting = [];
  ports = [];

  open(port) {
    this.ports.push(port);
    if (this.failure) {
      deliver(() => port.peer.close(this.failure));
      return;
    }
    port.onMessage.addListener((message) => this.#handle(port, message));
  }

  get openPorts() {
    return this.ports.filter((port) => port.connected).length;
  }

  exit(error = 'Native host has exited.') {
    for (const port of this.ports) {
      if (port.connected) {
        port.connected = false;
        deliver(() => port.peer.close(error));
      }
    }
  }

  release() {
    for (const resume of this.#waiting.splice(0)) resume();
  }

  commands(cmd) {
    return this.received.filter((message) => message.cmd === cmd);
  }

  async #handle(port, message) {
    this.received.push(message);
    const reply = (event) => {
      if (port.connected) port.postMessage({ id: message.id, ...event });
    };
    switch (message.cmd) {
      case 'availability':
        return reply({ type: 'result', value: this.availability });
      case 'prepare':
        return reply({
          type: 'result',
          value: { contextWindow: this.contextWindow, protocol: 1 }
        });
      case 'countTokens':
        return reply({
          type: 'result',
          value: count(message.messages, constraint(message), message.tools)
        });
      case 'abort':
        this.aborted = message.target;
        return reply({ type: 'result', value: null });
      case 'generate': {
        const requested = count(
          message.messages,
          constraint(message),
          message.tools
        );
        if (requested > this.contextWindow) {
          return reply({
            type: 'error',
            name: 'QuotaExceededError',
            message: 'Too long.',
            requested,
            quota: this.contextWindow
          });
        }
        if (this.paused)
          await new Promise((resume) => this.#waiting.push(resume));
        const text =
          this.response ?? `echo: ${plain(message.messages.at(-1).content)}`;
        if (message.stream) {
          for (const word of text.split(/(?<= )/))
            reply({ type: 'chunk', text: word });
        }
        if (this.overflowsReply) {
          return reply({
            type: 'error',
            name: 'QuotaExceededError',
            message: 'The reply ran out of room.'
          });
        }
        const toolCalls = message.tools && this.toolCalls;
        const usage = count(
          [...message.messages, { content: text }],
          '',
          message.tools
        );
        return reply({
          type: 'result',
          value: toolCalls ? { text, usage, toolCalls } : { text, usage }
        });
      }
    }
  }
}

/** Text content as itself, an image as `[image]`, and tool content as JSON. */
function plain(content) {
  return typeof content === 'string'
    ? content
    : content
        .map(({ type, value }) =>
          type === 'text'
            ? value
            : type === 'image'
              ? '[image]'
              : JSON.stringify(value)
        )
        .join('');
}

function count(messages, constraint = '', tools = []) {
  return messages.reduce(
    (sum, { content }) => sum + plain(content).length,
    constraint.length + JSON.stringify(tools).length - 2
  );
}

/** The constraint text the host counts, unless the request omits it. */
function constraint({ schema, pattern, omitSchemaInput }) {
  return omitSchemaInput ? '' : (schema ?? pattern ?? '');
}

/** Installs `globalThis.chrome` for an extension page or a content script. */
export function installChrome(host, { contentScript = false } = {}) {
  const onConnect = new FakeEvent();
  const runtime = {
    id: 'abcdefghijklmnopabcdefghijklmnop',
    lastError: undefined,
    onConnect,
    getManifest: () => ({ name: 'Test' }),
    connect({ name }) {
      const [script, worker] = pair(name);
      deliver(() => onConnect.dispatch(worker));
      return script;
    }
  };
  const connectNative = () => {
    if (host.throws) throw new Error('Extension context invalidated.');
    const [extension, native] = pair();
    host.open(native);
    return extension;
  };
  globalThis.chrome = { runtime };
  if (!contentScript) runtime.connectNative = connectNative;
  return { connectNative };
}

/** Lets pending timers and messages run. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
