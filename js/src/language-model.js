import { ConnectionError, connection } from './connection.js';
import { quotaExceeded } from './errors.js';
import {
  canonicalize,
  checkMatch,
  encodeImages,
  params,
  responseConstraint,
  sequence,
  validateOptions
} from './prompt.js';
import { LanguageModelToolCall } from './tools.js';

const constructing = Symbol();

/**
 * Waits for a task of its own, as the spec does before it fires events or
 * settles promises. A message is a task that hidden tabs don't throttle, as
 * they do timers.
 */
const nextTask = () =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });

/** Accepts what an event handler attribute does: a function, or else null. */
const handler = (value) => (typeof value === 'function' ? value : null);

class CreateMonitor extends EventTarget {
  /** @type {((event: ProgressEvent) => void) | null} */
  #ondownloadprogress = null;

  constructor() {
    super();
    this.addEventListener('downloadprogress', (event) =>
      this.#ondownloadprogress?.call(this, event)
    );
  }

  get ondownloadprogress() {
    return this.#ondownloadprogress;
  }

  set ondownloadprogress(value) {
    this.#ondownloadprogress = handler(value);
  }
}

/**
 * A session with Apple's on-device model, shaped like the Prompt API's
 * `LanguageModel`. The session keeps the conversation and sends all of it
 * with each request.
 */
export class LanguageModel extends EventTarget {
  /** Messages that overflow never removes: the initial prompts. */
  #initial;
  /**
   * The rest of the conversation, oldest first. Each turn is the input of one
   * `append()`, or of one prompt with its reply, and overflow removes whole
   * turns.
   * @type {import('./prompt.js').Message[][]}
   */
  #turns;
  /** The input and output types the session was created for. */
  #inputTypes;
  #outputTypes;
  /** The tools the model can call, as the host takes them. */
  #tools;
  #samplingMode;
  #topK;
  #temperature;
  #contextWindow;
  #contextUsage;
  #destruction = new AbortController();
  /** Settles when the last queued operation does. Operations run one at a time. */
  #queue = Promise.resolve();
  /** The `on…` handlers, by event type. */
  #handlers = { contextoverflow: null, quotaoverflow: null };

  /** @private */
  constructor(key, state) {
    if (key !== constructing) throw new TypeError('Illegal constructor.');
    super();
    this.#initial = state.initial;
    this.#turns = state.turns;
    this.#inputTypes = state.inputTypes;
    this.#outputTypes = state.outputTypes;
    this.#tools = state.tools;
    this.#samplingMode = state.samplingMode;
    this.#topK = state.topK;
    this.#temperature = state.temperature;
    this.#contextWindow = state.contextWindow;
    this.#contextUsage = state.contextUsage;
    for (const type of Object.keys(this.#handlers)) {
      this.addEventListener(type, (event) =>
        this.#handlers[type]?.call(this, event)
      );
    }
  }

  static async availability(options = {}) {
    const { expectedInputs, expectedOutputs } = validateOptions(options);
    try {
      return await connection.request({
        cmd: 'availability',
        options: { expectedInputs, expectedOutputs }
      });
    } catch (error) {
      // `status()` tells these apart.
      if (error instanceof ConnectionError) return 'unavailable';
      throw error;
    }
  }

  /**
   * Reports the raw sampling values a session accepts, or null when the model
   * isn't available.
   */
  static async params() {
    const availability = await LanguageModel.availability();
    return availability === 'unavailable' ? null : params;
  }

  static async create(options = {}) {
    const { samplingMode, topK, temperature, tools, ...expectations } =
      validateOptions(options);
    const { initialPrompts = [], signal, monitor } = options;
    const prompts = sequence(initialPrompts);
    const inputTypes = new Set(
      expectations.expectedInputs?.map(({ type }) => type)
    );
    const outputTypes = new Set(
      expectations.expectedOutputs?.map(({ type }) => type)
    );
    const canonical =
      prompts.length > 0 ? canonicalize(prompts, inputTypes) : [];
    signal?.throwIfAborted();
    const progress = new CreateMonitor();
    monitor?.(progress);
    const reportProgress = async (loaded) => {
      await nextTask();
      signal?.throwIfAborted();
      progress.dispatchEvent(
        new ProgressEvent('downloadprogress', {
          loaded,
          total: 1,
          lengthComputable: true
        })
      );
    };

    const request = (message) => connection.request(message, { signal });
    const availability = await request({
      cmd: 'availability',
      options: expectations
    });
    if (availability === 'unavailable') {
      throw new DOMException(
        "Apple Foundation Models isn't available for these options.",
        'NotSupportedError'
      );
    }
    await reportProgress(0);
    const { contextWindow } = await request({
      cmd: 'prepare',
      options: expectations
    });
    await reportProgress(1);
    const messages = await encodeImages(canonical);
    const contextUsage =
      messages.length > 0 || tools.length > 0
        ? await request({ cmd: 'countTokens', messages, ...withTools(tools) })
        : 0;
    if (contextUsage > contextWindow) {
      throw quotaExceeded(contextUsage, contextWindow);
    }
    await nextTask();
    signal?.throwIfAborted();

    const model = new LanguageModel(constructing, {
      initial: messages,
      turns: [],
      inputTypes,
      outputTypes,
      tools,
      samplingMode,
      topK,
      temperature,
      contextWindow,
      contextUsage
    });
    signal?.addEventListener('abort', () => model.#destroy(signal.reason), {
      once: true
    });
    return model;
  }

  get contextUsage() {
    return this.#contextUsage;
  }

  get contextWindow() {
    return this.#contextWindow;
  }

  get samplingMode() {
    return this.#samplingMode;
  }

  get topK() {
    return this.#topK;
  }

  get temperature() {
    return this.#temperature;
  }

  get oncontextoverflow() {
    return this.#handlers.contextoverflow;
  }

  set oncontextoverflow(value) {
    this.#handlers.contextoverflow = handler(value);
  }

  /** @deprecated Use `contextUsage`. */
  get inputUsage() {
    return this.contextUsage;
  }

  /** @deprecated Use `contextWindow`. */
  get inputQuota() {
    return this.contextWindow;
  }

  /** @deprecated Use `oncontextoverflow`. */
  get onquotaoverflow() {
    return this.#handlers.quotaoverflow;
  }

  set onquotaoverflow(value) {
    this.#handlers.quotaoverflow = handler(value);
  }

  async prompt(input, options = {}) {
    const generation = this.#generation(input, options);
    return this.#enqueue(options.signal, generation);
  }

  promptStreaming(input, options = {}) {
    const signal = this.#signal(options.signal);
    signal.throwIfAborted();
    const generation = this.#generation(input, options);
    const cancellation = new AbortController();
    const stop = AbortSignal.any([signal, cancellation.signal]);
    return new ReadableStream({
      start: (controller) => {
        this.#enqueue(stop, (combined) =>
          generation(combined, (chunk) => controller.enqueue(chunk))
        ).then(
          () => {
            if (!cancellation.signal.aborted) controller.close();
          },
          (error) => {
            if (!cancellation.signal.aborted) controller.error(error);
          }
        );
      },
      cancel: () => cancellation.abort()
    });
  }

  async append(input, options = {}) {
    const encoded = this.#encode(input);
    return this.#enqueue(options.signal, async (signal) => {
      const added = await encoded;
      signal.throwIfAborted();
      const usage = await this.#prefill(added, {}, signal);
      return () => this.#commit(added, usage);
    });
  }

  /** @deprecated Use `measureContextUsage()`. */
  async measureInputUsage(input, options = {}) {
    return this.measureContextUsage(input, options);
  }

  async measureContextUsage(input, options = {}) {
    const constraint = responseConstraint(options);
    const messages = await this.#encode(input);
    return connection.request(
      {
        cmd: 'countTokens',
        messages,
        ...withTools(this.#tools),
        ...counted(constraint)
      },
      { signal: this.#signal(options.signal) }
    );
  }

  async clone(options = {}) {
    const signal = this.#signal(options.signal);
    signal.throwIfAborted();
    const clone = new LanguageModel(constructing, {
      initial: this.#initial,
      turns: this.#turns,
      inputTypes: this.#inputTypes,
      outputTypes: this.#outputTypes,
      tools: this.#tools,
      samplingMode: this.#samplingMode,
      topK: this.#topK,
      temperature: this.#temperature,
      contextWindow: this.#contextWindow,
      contextUsage: this.#contextUsage
    });
    await nextTask();
    signal.throwIfAborted();
    return clone;
  }

  destroy() {
    this.#destroy(new DOMException('The session was destroyed.', 'AbortError'));
  }

  #destroy(reason) {
    this.#destruction.abort(reason);
  }

  /**
   * Validates a prompt now, so later changes to the caller's objects don't
   * affect it, and returns the step that generates the reply once the prompt
   * reaches the front of the queue.
   */
  #generation(input, options) {
    const encoded = this.#encode(input);
    const constraint = responseConstraint(options);
    const { schema, pattern, regExp, omitSchemaInput } = constraint;
    return async (signal, onChunk) => {
      const added = await encoded;
      signal.throwIfAborted();
      this.#checkSystemMessage(added);
      let streamed = false;
      const generate = () =>
        connection.request(
          {
            cmd: 'generate',
            messages: [...this.#messages, ...added],
            ...withTools(this.#tools),
            ...this.#sampling,
            schema,
            pattern,
            omitSchemaInput,
            // A reply to a RegExp is checked before any of it is shown.
            stream: onChunk !== undefined && regExp === undefined
          },
          {
            signal,
            onChunk:
              onChunk &&
              ((chunk) => {
                streamed = true;
                onChunk(chunk);
              })
          }
        );
      // The host checks the input fits before it generates, so most prompts
      // take one request. Overflow is handled when the host reports it.
      let reply;
      try {
        reply = await generate();
      } catch (error) {
        if (error.name !== 'QuotaExceededError' || streamed) throw error;
        const usage = await this.#count(added, constraint, signal);
        // The input fits, so the reply ran out of room. Removing turns and
        // asking again would give a different reply.
        if (usage <= this.#contextWindow) throw error;
        await this.#makeRoom(added, constraint, signal, usage);
        reply = await generate();
      }
      const { text, usage, toolCalls = [] } = reply;
      // An abort can land between the result and this step.
      signal.throwIfAborted();
      // A tool call ends the reply, so a RegExp applies only to a finished one.
      if (regExp && toolCalls.length === 0) {
        checkMatch(text, regExp);
        onChunk?.(text);
      }
      const calls = toolCalls.map(
        ({ callId, name, arguments: json }) =>
          new LanguageModelToolCall({
            callId,
            name,
            arguments: JSON.parse(json)
          })
      );
      for (const call of calls) onChunk?.({ type: 'tool-call', value: call });
      const content =
        toolCalls.length === 0
          ? text
          : [
              ...(text === '' ? [] : [{ type: 'text', value: text }]),
              ...toolCalls.map((value) => ({ type: 'tool-call', value }))
            ];
      return () => {
        this.#commit([...added, { role: 'assistant', content }], usage);
        return this.#result(text, calls);
      };
    };
  }

  /**
   * A prompt's result: the text, or with a non-text expected output, a list
   * of the text and the tool calls. The list leaves out empty text unless
   * there's nothing else.
   */
  #result(text, calls) {
    if ([...this.#outputTypes].every((type) => type === 'text')) return text;
    const content = calls.map((value) => ({ type: 'tool-call', value }));
    return text !== '' || content.length === 0
      ? [{ type: 'text', value: text }, ...content]
      : content;
  }

  /** Validates a prompt now and returns its messages once its images are read. */
  #encode(input) {
    const encoded = encodeImages(canonicalize(input, this.#inputTypes));
    // The operation may be aborted before anything waits for this.
    encoded.catch(() => {});
    return encoded;
  }

  get #messages() {
    return [...this.#initial, ...this.#turns.flat()];
  }

  /** The sampling values to send: a sampling mode, or else top K and temperature. */
  get #sampling() {
    return this.#samplingMode === null
      ? { topK: this.#topK, temperature: this.#temperature }
      : { samplingMode: this.#samplingMode };
  }

  /** A system message can only come first. */
  #checkSystemMessage(added) {
    const started = this.#initial.length > 0 || this.#turns.length > 0;
    if (started && added[0].role === 'system') {
      throw new TypeError('A system message must come first.');
    }
  }

  /**
   * Counts the conversation with `added`, without its `dropped` oldest turns,
   * using the host: token counts don't add up across messages.
   */
  #count(added, constraint, signal, dropped = 0) {
    return connection.request(
      {
        cmd: 'countTokens',
        messages: [
          ...this.#initial,
          ...this.#turns.slice(dropped).flat(),
          ...added
        ],
        ...withTools(this.#tools),
        ...counted(constraint)
      },
      { signal }
    );
  }

  /** Makes room for `added` and returns the tokens the conversation takes up with it. */
  async #prefill(added, constraint, signal) {
    this.#checkSystemMessage(added);
    const usage = await this.#count(added, constraint, signal);
    if (usage <= this.#contextWindow) return usage;
    return this.#makeRoom(added, constraint, signal, usage);
  }

  /**
   * For `added`, which takes `usage` tokens with the whole conversation and
   * doesn't fit, removes the fewest oldest turns that make it fit, fires
   * `contextoverflow` and returns the tokens left with `added`. When it can't
   * fit even without those turns, rejects with `QuotaExceededError` and
   * removes nothing.
   */
  async #makeRoom(added, constraint, signal, usage) {
    const turns = this.#turns;
    const limit = this.#contextWindow;
    const usageWithout = (dropped) =>
      this.#count(added, constraint, signal, dropped);

    let enough = turns.length;
    let enoughUsage = enough === 0 ? usage : await usageWithout(enough);
    if (enoughUsage > limit) throw quotaExceeded(enoughUsage, limit);
    // Most overflows drop a turn or two, so search outward from the oldest
    // turn, then narrow down between the last count that didn't fit and the
    // first that did.
    let tooFew = 0;
    const tryDropping = async (dropped) => {
      const usage = await usageWithout(dropped);
      if (usage > limit) {
        tooFew = dropped;
        return false;
      }
      [enough, enoughUsage] = [dropped, usage];
      return true;
    };
    for (let step = 1; tooFew + step < enough; step *= 2) {
      if (await tryDropping(tooFew + step)) break;
    }
    while (enough - tooFew > 1) {
      await tryDropping(Math.floor((tooFew + enough) / 2));
    }

    // Aborting the operation from here on doesn't bring the turns back.
    const kept = turns.slice(enough);
    const remaining = [...this.#initial, ...kept.flat()];
    const contextUsage =
      remaining.length > 0 || this.#tools.length > 0
        ? await connection.request(
            {
              cmd: 'countTokens',
              messages: remaining,
              ...withTools(this.#tools)
            },
            { signal }
          )
        : 0;
    signal.throwIfAborted();
    this.#turns = kept;
    this.#contextUsage = contextUsage;
    this.dispatchEvent(new Event('contextoverflow'));
    // The spec keeps the old event as its own type with its own handler.
    this.dispatchEvent(new Event('quotaoverflow'));
    return enoughUsage;
  }

  /** Adds messages to the conversation. */
  #commit(messages, usage) {
    // A system message can only start an empty conversation, and overflow
    // keeps it like an initial prompt.
    if (messages[0].role === 'system') {
      this.#initial = messages.slice(0, 1);
      messages = messages.slice(1);
    }
    const turns = splitTurns(messages);
    const last = this.#turns.at(-1);
    // Tool responses join the turn with the calls they answer.
    if (last && turns.length > 0 && onlyToolResponses(turns[0][0])) {
      this.#turns = [
        ...this.#turns.slice(0, -1),
        [...last, ...turns[0]],
        ...turns.slice(1)
      ];
    } else {
      this.#turns = [...this.#turns, ...turns];
    }
    this.#contextUsage = usage;
  }

  /** Combines the session's lifetime with the signal a caller passed. */
  #signal(signal) {
    return signal === undefined
      ? this.#destruction.signal
      : AbortSignal.any([this.#destruction.signal, signal]);
  }

  /**
   * Runs `operation` after the operations queued before it. The operation
   * resolves to a commit step, which runs only if nothing aborted it first.
   * Aborting rejects at once, and an operation that hasn't started never
   * reaches the host.
   */
  #enqueue(signal, operation) {
    const combined = this.#signal(signal);
    combined.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => reject(combined.reason);
      combined.addEventListener('abort', abort, { once: true });
      this.#queue = this.#queue
        .then(() => {
          combined.throwIfAborted();
          return operation(combined);
        })
        .then((commit) => {
          combined.throwIfAborted();
          resolve(commit());
        })
        .catch(reject)
        .finally(() => combined.removeEventListener('abort', abort));
    });
  }
}

/**
 * Splits messages into the turns overflow removes: each user message with the
 * replies after it. Replies before any user message form a turn of their own.
 * Tool responses belong to the turn with the calls they answer.
 * @param {import('./prompt.js').Message[]} messages
 */
function splitTurns(messages) {
  const result = [];
  for (const message of messages) {
    const last = result.at(-1);
    const continues = message.role !== 'user' || onlyToolResponses(message);
    if (last && continues) last.push(message);
    else result.push([message]);
  }
  return result;
}

/** @param {import('./prompt.js').Message} message */
function onlyToolResponses({ content }) {
  return (
    typeof content !== 'string' &&
    content.every(({ type }) => type === 'tool-response')
  );
}

/** The request field for the session's tools, when it has any. */
function withTools(tools) {
  return tools.length > 0 ? { tools } : {};
}

/** The request fields that count a response constraint, unless it's omitted. */
function counted({ schema, pattern, omitSchemaInput }) {
  return omitSchemaInput ? {} : { schema, pattern };
}
