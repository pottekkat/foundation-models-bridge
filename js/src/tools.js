/**
 * Each reads an object's members, or returns undefined when the object isn't
 * one of these classes, as WebIDL's type checks do.
 */
export let callFields, successFields, errorFields;

const resultTypes = new Set(['text', 'image', 'audio', 'object']);

/** Reads a required string member of a dictionary, as WebIDL does. */
function required(init, member) {
  if (init[member] === undefined) {
    throw new TypeError(`"${member}" is required.`);
  }
  return `${init[member]}`;
}

function dictionary(init) {
  if (init === undefined || init === null) return {};
  if (typeof init !== 'object' && typeof init !== 'function') {
    throw new TypeError('Expected an object.');
  }
  return init;
}

/** Whether `value` is an object, as WebIDL's `object` type requires. */
const isObject = (value) =>
  value !== null && (typeof value === 'object' || typeof value === 'function');

/**
 * A call the model made to one of the session's tools. A prompt resolves to
 * these when the session expects a `tool-call` output, and the page sends them
 * back in the assistant's history.
 */
export class LanguageModelToolCall {
  #callId;
  #name;
  #arguments;

  constructor(init) {
    init = dictionary(init);
    this.#callId = required(init, 'callId');
    this.#name = required(init, 'name');
    if (init.arguments !== undefined && !isObject(init.arguments)) {
      throw new TypeError('Tool call arguments must be an object.');
    }
    this.#arguments = init.arguments ?? null;
  }

  get callId() {
    return this.#callId;
  }

  get name() {
    return this.#name;
  }

  get arguments() {
    return this.#arguments;
  }

  static {
    callFields = (value) =>
      isObject(value) && #callId in value
        ? {
            callId: value.#callId,
            name: value.#name,
            arguments: value.#arguments
          }
        : undefined;
  }
}

/** The result of a tool call the page ran. */
export class LanguageModelToolSuccess {
  #callId;
  #name;
  #result;

  constructor(init) {
    init = dictionary(init);
    this.#callId = required(init, 'callId');
    this.#name = required(init, 'name');
    if (init.result === undefined) throw new TypeError('"result" is required.');
    if (!isObject(init.result) || !(Symbol.iterator in init.result)) {
      throw new TypeError('A tool result must be a list.');
    }
    this.#result = Object.freeze(
      [...init.result].map((item) => {
        if (!isObject(item)) {
          throw new TypeError('A tool result item must be an object.');
        }
        const type = required(item, 'type');
        if (!resultTypes.has(type)) {
          throw new TypeError(`"${type}" isn't a tool result type.`);
        }
        if (item.value === undefined) {
          throw new TypeError('A tool result item needs a value.');
        }
        return { type, value: item.value };
      })
    );
  }

  get callId() {
    return this.#callId;
  }

  get name() {
    return this.#name;
  }

  get result() {
    return this.#result;
  }

  static {
    successFields = (value) =>
      isObject(value) && #callId in value
        ? { callId: value.#callId, name: value.#name, result: value.#result }
        : undefined;
  }
}

/** A tool call the page couldn't complete. */
export class LanguageModelToolError {
  #callId;
  #name;
  #errorMessage;

  constructor(init) {
    init = dictionary(init);
    this.#callId = required(init, 'callId');
    this.#name = required(init, 'name');
    this.#errorMessage = required(init, 'errorMessage');
  }

  get callId() {
    return this.#callId;
  }

  get name() {
    return this.#name;
  }

  get errorMessage() {
    return this.#errorMessage;
  }

  static {
    errorFields = (value) =>
      isObject(value) && #callId in value
        ? {
            callId: value.#callId,
            name: value.#name,
            errorMessage: value.#errorMessage
          }
        : undefined;
  }
}

for (const tool of [
  LanguageModelToolCall,
  LanguageModelToolSuccess,
  LanguageModelToolError
]) {
  Object.defineProperty(tool.prototype, Symbol.toStringTag, {
    value: tool.name,
    configurable: true
  });
}
