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
 * @typedef {{ role: 'system' | 'user' | 'assistant', content: string }} Message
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
 * sampling mode, top K and temperature, and the expected inputs and outputs
 * with their language tags canonicalized.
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
  return { ...sampling(options), expectedInputs, expectedOutputs };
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
 * Turns a prompt into a list of messages with plain text content. Follows
 * "validate and canonicalize a prompt" from the Prompt API, and rejects what
 * the bridge can't send: images, audio, tool calls and prefilled responses.
 * @param {unknown} input
 * @returns {Message[]}
 */
export function canonicalize(input) {
  if (!isSequence(input)) return [{ role: 'user', content: `${input}` }];
  const messages = [...input];
  if (messages.length === 0) return [{ role: 'user', content: '' }];
  return messages.map((message, index) =>
    canonicalizeMessage(message, index === messages.length - 1, index > 0)
  );
}

function canonicalizeMessage(message, isLast, hasAppendedInput) {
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
  const text = isSequence(content)
    ? [...content].map((part) => contentText(part, role)).join('')
    : `${content}`;
  if (prefix) {
    throw new DOMException(
      "Prefilling the assistant's response isn't supported.",
      'NotSupportedError'
    );
  }
  return { role, content: text };
}

function contentText(part, role) {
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
  if (type !== 'text') {
    throw new DOMException(
      `The bridge supports text content only, not "${type}".`,
      'NotSupportedError'
    );
  }
  if (typeof value !== 'string') {
    throw new TypeError('Text content must be a string.');
  }
  return value;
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
