import { base64, readImage } from './image.js';
import { callFields, errorFields, successFields } from './tools.js';

const roles = new Set(['system', 'user', 'assistant']);
const contentTypes = new Set([
  'text',
  'image',
  'audio',
  'tool-call',
  'tool-response'
]);
const samplingModes = new Set([
  'most-predictable',
  'predictable',
  'slightly-predictable',
  'balanced',
  'slightly-creative',
  'creative',
  'most-creative'
]);

/**
 * Content as the host takes it. An image is base64, though until
 * `encodeImages()` reads it, its value is a promise of its bytes. Tool call
 * arguments and object results are JSON text.
 * @typedef {{ callId: string, name: string, arguments: string }} ToolCall
 * @typedef {{ callId: string, name: string, result: { type: 'text' | 'object', value: string }[] } | { callId: string, name: string, errorMessage: string }} ToolResponse
 * @typedef {{ type: 'text', value: string } | { type: 'image', value: string } | { type: 'tool-call', value: ToolCall } | { type: 'tool-response', value: ToolResponse }} Content
 * @typedef {{ role: 'system' | 'user' | 'assistant', content: string | Content[] }} Message
 * @typedef {{ name: string, description: string, inputSchema: string }} Tool
 */

/**
 * The values `LanguageModel.params()` reports. Apple publishes no defaults or
 * limits, so these follow common practice: a top K of 40 and a temperature of
 * 1 by default, at most Chrome's top K of 128, and a temperature of up to 2,
 * the same as the most creative sampling mode.
 */
export const params = Object.freeze({
  defaultTopK: 40,
  maxTopK: 128,
  defaultTemperature: 1,
  maxTemperature: 2
});

/**
 * Validates the options `create()` and `availability()` share. Returns the
 * sampling mode, top K and temperature, the expected inputs and outputs with
 * their language tags canonicalized, and the tools with each input schema as
 * JSON text.
 * @param {object} options
 */
export function validateOptions(options) {
  const expectedInputs = expectations(options.expectedInputs);
  const expectedOutputs = expectations(options.expectedOutputs);
  const tools = options.tools === undefined ? [] : sequence(options.tools);
  if (
    tools.length > 0 &&
    !expectedOutputs?.some(({ type }) => type === 'tool-call')
  ) {
    throw new TypeError('Tools need a "tool-call" expected output.');
  }
  return {
    ...sampling(options),
    expectedInputs,
    expectedOutputs,
    tools: validateTools(tools)
  };
}

/**
 * Follows the Prompt API's checks on tools: unique names, a description, and
 * an input schema for an object.
 * @returns {Tool[]}
 */
function validateTools(tools) {
  const names = new Set();
  return tools.map((tool) => {
    if (tool === null || typeof tool !== 'object') {
      throw new TypeError('A tool must be an object.');
    }
    const { name, description, inputSchema } = tool;
    if (name === undefined || description === undefined) {
      throw new TypeError('A tool needs a name and a description.');
    }
    if (`${name}` === '') throw new TypeError("A tool's name can't be empty.");
    if (names.has(`${name}`)) {
      throw new TypeError(`Two tools are named "${name}".`);
    }
    names.add(`${name}`);
    if (`${description}` === '') {
      throw new TypeError("A tool's description can't be empty.");
    }
    if (inputSchema === null || typeof inputSchema !== 'object') {
      throw new TypeError(`The input schema of "${name}" must be an object.`);
    }
    if (inputSchema.type !== 'object') {
      throw new TypeError(
        `The input schema of "${name}" must have the type "object".`
      );
    }
    const { properties, required } = inputSchema;
    if (
      properties !== undefined &&
      (properties === null || typeof properties !== 'object')
    ) {
      throw new TypeError(`The properties of "${name}" must be an object.`);
    }
    if (required !== undefined && !Array.isArray(required)) {
      throw new TypeError(`The required list of "${name}" must be an array.`);
    }
    return {
      name: `${name}`,
      description: `${description}`,
      inputSchema: json(inputSchema, TypeError)
    };
  });
}

/** Serializes `value` to JSON text, throwing `error` when it can't. */
function json(value, error) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = undefined;
  }
  if (text === undefined) {
    throw error === TypeError
      ? new TypeError("A value can't be serialized to JSON.")
      : new DOMException("A value can't be serialized to JSON.", error);
  }
  return text;
}

/**
 * Follows "create a language model object": a sampling mode wins over raw
 * values, and raw values alone leave the sampling mode null. Out-of-range raw
 * values follow the explainer's legacy section: too small is a RangeError,
 * too large is clamped, and top K is rounded down.
 */
function sampling({ samplingMode, topK, temperature }) {
  const { defaultTopK, maxTopK, defaultTemperature, maxTemperature } = params;
  if (samplingMode !== undefined) {
    if (!samplingModes.has(samplingMode)) {
      throw new TypeError(`"${samplingMode}" isn't a sampling mode.`);
    }
    return { samplingMode, topK: defaultTopK, temperature: defaultTemperature };
  }
  if (topK === undefined && temperature === undefined) {
    return {
      samplingMode: 'balanced',
      topK: defaultTopK,
      temperature: defaultTemperature
    };
  }
  topK = topK === undefined ? defaultTopK : Number(topK);
  temperature =
    temperature === undefined ? defaultTemperature : Number(temperature);
  if (!(topK >= 1)) throw new RangeError('topK must be at least 1.');
  if (!(temperature >= 0)) {
    throw new RangeError('temperature must be at least 0.');
  }
  return {
    samplingMode: null,
    topK: Math.min(Math.floor(topK), maxTopK),
    temperature: Math.fround(Math.min(temperature, maxTemperature))
  };
}

function expectations(list) {
  return list === undefined
    ? undefined
    : sequence(list).map(({ type, languages }) => {
        if (!contentTypes.has(type)) {
          throw new TypeError(`"${type}" isn't a content type.`);
        }
        return languages === undefined
          ? { type }
          : { type, languages: Intl.getCanonicalLocales(sequence(languages)) };
      });
}

/**
 * Turns a prompt into a list of messages. Content is a string unless it has
 * images or tool content. Follows "validate and canonicalize a prompt" from
 * the Prompt API, and rejects what the bridge can't send: audio and prefilled
 * responses. Starts reading images, which `encodeImages()` finishes.
 * @param {unknown} input
 * @param {Set<string>} [inputTypes] The session's expected input types.
 * @returns {Message[]}
 */
export function canonicalize(input, inputTypes = new Set()) {
  if (!isSequence(input)) return [{ role: 'user', content: `${input}` }];
  const messages = [...input];
  if (messages.length === 0) return [{ role: 'user', content: '' }];
  return messages.map((message, index) =>
    canonicalizeMessage(
      message,
      index === messages.length - 1,
      index > 0,
      inputTypes
    )
  );
}

/**
 * Waits for the images in `messages` and returns the messages with each image
 * as base64.
 * @param {Message[]} messages
 * @returns {Promise<Message[]>}
 */
export function encodeImages(messages) {
  return Promise.all(
    messages.map(async (message) => {
      if (typeof message.content === 'string') return message;
      const content = await Promise.all(
        message.content.map(async ({ type, value }) => ({
          type,
          value: type === 'image' ? base64(await value) : value
        }))
      );
      return { ...message, content };
    })
  );
}

function canonicalizeMessage(message, isLast, hasAppendedInput, inputTypes) {
  if (message === null || typeof message !== 'object') {
    throw new TypeError('A message must be an object.');
  }
  const { role, content, prefix = false } = message;
  if (!roles.has(role)) throw new TypeError(`"${role}" isn't a message role.`);
  if (content === undefined) throw new TypeError('A message needs content.');
  if (prefix && (role !== 'assistant' || !isLast)) {
    throw new DOMException(
      'Only the last message can be a prefix, and only for the assistant.',
      'SyntaxError'
    );
  }
  if (role === 'system' && hasAppendedInput) {
    throw new TypeError('A system message must come first.');
  }
  const parts = isSequence(content)
    ? [...content].map((part) => contentPart(part, role, inputTypes))
    : [{ type: 'text', value: `${content}` }];
  if (prefix) {
    throw new DOMException(
      "Prefilling the assistant's response isn't supported.",
      'NotSupportedError'
    );
  }
  return { role, content: joinText(parts) };
}

/**
 * Joins adjacent text, and returns plain text when there's nothing else.
 * @param {Content[]} parts
 */
function joinText(parts) {
  /** @type {Content[]} */
  const joined = [];
  for (const part of parts) {
    const last = joined.at(-1);
    if (part.type === 'text' && last?.type === 'text') last.value += part.value;
    else joined.push({ ...part });
  }
  return joined.every(({ type }) => type === 'text')
    ? joined.map(({ value }) => value).join('')
    : joined;
}

function contentPart(part, role, inputTypes) {
  if (part === null || typeof part !== 'object') {
    throw new TypeError('Message content must be an object.');
  }
  const { type, value } = part;
  if (!contentTypes.has(type)) {
    throw new TypeError(`"${type}" isn't a content type.`);
  }
  if (value === undefined)
    throw new TypeError('Message content needs a value.');
  if (type === 'tool-call' && role !== 'assistant') {
    throw new TypeError('Only the assistant can make tool calls.');
  }
  if (type === 'tool-response' && role !== 'user') {
    throw new TypeError('Only the user can send tool responses.');
  }
  if (type === 'image') return imagePart(value, role, inputTypes);
  if (type === 'tool-call') return toolCallPart(value, inputTypes);
  if (type === 'tool-response') return toolResponsePart(value, inputTypes);
  if (type !== 'text') {
    throw new DOMException(
      `The bridge supports text, images and tools, not "${type}".`,
      'NotSupportedError'
    );
  }
  if (typeof value !== 'string') {
    throw new TypeError('Text content must be a string.');
  }
  return { type, value };
}

function imagePart(value, role, inputTypes) {
  if (role !== 'user') {
    throw new DOMException(
      'Only user messages can include images.',
      'NotSupportedError'
    );
  }
  if (!inputTypes.has('image')) {
    throw new DOMException(
      'Images need an "image" expected input when the session is created.',
      'NotSupportedError'
    );
  }
  const bytes = readImage(value);
  // The prompt may be aborted before anything waits for the image.
  bytes.catch(() => {});
  return { type: 'image', value: bytes };
}

function expectInput(type, inputTypes) {
  if (!inputTypes.has(type)) {
    throw new DOMException(
      `This content needs a "${type}" expected input when the session is created.`,
      'NotSupportedError'
    );
  }
}

/**
 * A tool call in the assistant's history, with its arguments as JSON text.
 * @returns {Content}
 */
function toolCallPart(value, inputTypes) {
  expectInput('tool-call', inputTypes);
  const call = callFields(value);
  if (!call) {
    throw new TypeError('A tool call must be a LanguageModelToolCall.');
  }
  if (Array.isArray(call.arguments)) {
    throw new DOMException(
      "A tool call's arguments can't be an array.",
      'DataError'
    );
  }
  return {
    type: 'tool-call',
    value: {
      callId: call.callId,
      name: call.name,
      arguments: json(call.arguments ?? {}, 'DataError')
    }
  };
}

/**
 * A tool's result or error. Object results become JSON text. The model can't
 * take images or audio from a tool.
 * @returns {Content}
 */
function toolResponsePart(value, inputTypes) {
  expectInput('tool-response', inputTypes);
  const failure = errorFields(value);
  if (failure) return { type: 'tool-response', value: failure };
  const success = successFields(value);
  if (!success) {
    throw new TypeError(
      'A tool response must be a LanguageModelToolSuccess or a LanguageModelToolError.'
    );
  }
  const result = success.result.map(({ type, value }) => {
    if (type === 'image' || type === 'audio') {
      throw new DOMException(
        `A tool result can't include ${type}.`,
        'NotSupportedError'
      );
    }
    if (type === 'text') {
      if (typeof value !== 'string') {
        throw new TypeError('A text tool result must be a string.');
      }
      return { type, value };
    }
    if (value === null || typeof value !== 'object') {
      throw new TypeError('An object tool result must be an object.');
    }
    return { type, value: json(value, 'DataError') };
  });
  return {
    type: 'tool-response',
    value: { callId: success.callId, name: success.name, result }
  };
}

/**
 * Validates a prompt's response constraint. Returns a JSON Schema as the text
 * the host expects. Returns a `RegExp` as the pattern the host expects, and as
 * a copy to check the reply with that later changes to the caller's object
 * don't affect.
 * @param {{ responseConstraint?: unknown, omitResponseConstraintInput?: boolean }} options
 * @returns {{ schema?: string, pattern?: string, regExp?: RegExp, omitSchemaInput: boolean }}
 */
export function responseConstraint({
  responseConstraint,
  omitResponseConstraintInput = false
}) {
  if (omitResponseConstraintInput && responseConstraint === undefined) {
    throw new TypeError(
      'omitResponseConstraintInput needs a responseConstraint.'
    );
  }
  const omitSchemaInput = Boolean(omitResponseConstraintInput);
  if (isRegExp(responseConstraint)) {
    const regExp = new RegExp(responseConstraint);
    return { pattern: wholeMatch(regExp.source), regExp, omitSchemaInput };
  }
  return { schema: schemaText(responseConstraint), omitSchemaInput };
}

const sourceOf = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  'source'
).get;

/**
 * Whether `value` is a `RegExp`, including one from another realm such as an
 * iframe, where `instanceof` fails. The `source` getter throws for anything
 * else, except `RegExp.prototype` itself.
 * @param {unknown} value
 */
function isRegExp(value) {
  if (value === RegExp.prototype) return false;
  try {
    Reflect.apply(sourceOf, value, []);
    return true;
  } catch {
    return false;
  }
}

function schemaText(constraint) {
  if (constraint === undefined) return undefined;
  if (constraint === null || typeof constraint !== 'object') {
    throw new TypeError(
      'The response constraint must be a JSON Schema or a RegExp.'
    );
  }
  try {
    return JSON.stringify(constraint);
  } catch {
    throw new TypeError("The response constraint isn't valid JSON.");
  }
}

/**
 * Removes a leading `^` and a trailing `$`, since Apple's guides don't support
 * anchors and the model's reply is a whole match of what's left. With
 * alternation, as in `^a|b$`, a whole match of `a|b` still matches the
 * original, so the reply always passes the check against it.
 * @param {string} source
 */
function wholeMatch(source) {
  let pattern = source.startsWith('^') ? source.slice(1) : source;
  // A `$` after an odd number of backslashes is a literal dollar sign.
  const slashes = /\\*(?=\$$)/.exec(pattern)?.[0].length;
  if (slashes !== undefined && slashes % 2 === 0)
    pattern = pattern.slice(0, -1);
  return pattern;
}

/**
 * Checks a reply against a `RegExp` constraint. The host constrains the model
 * with the pattern's source, so this catches what that can't promise, such as
 * the differences between JavaScript and Swift regular expressions.
 * @param {string} text
 * @param {RegExp} regExp
 */
export function checkMatch(text, regExp) {
  if (!regExp.test(text)) {
    throw new DOMException(
      "The model's response doesn't match the regular expression.",
      'SyntaxError'
    );
  }
}

/** @param {unknown} value */
export function sequence(value) {
  if (!isSequence(value)) throw new TypeError('Expected a list.');
  return [...value];
}

function isSequence(value) {
  return (
    value !== null && typeof value === 'object' && Symbol.iterator in value
  );
}
