export type Availability =
  'unavailable' | 'downloadable' | 'downloading' | 'available';

export type LanguageModelSamplingMode =
  | 'most-predictable'
  | 'predictable'
  | 'slightly-predictable'
  | 'balanced'
  | 'slightly-creative'
  | 'creative'
  | 'most-creative';

export type LanguageModelMessageRole = 'system' | 'user' | 'assistant';

/**
 * Text, an image, a tool call or a tool response. Each type other than text
 * needs a matching expected input when the session is created. An image can
 * be any `ImageBitmapSource`, or the bytes of an image file.
 */
export type LanguageModelMessageContent =
  | { type: 'text'; value: string }
  | { type: 'image'; value: ImageBitmapSource | BufferSource }
  | { type: 'tool-call'; value: LanguageModelToolCall }
  | {
      type: 'tool-response';
      value: LanguageModelToolSuccess | LanguageModelToolError;
    };

export interface LanguageModelMessage {
  role: LanguageModelMessageRole;
  content: string | LanguageModelMessageContent[];
}

export type LanguageModelPrompt = string | LanguageModelMessage[];

export interface LanguageModelExpected {
  /** Images and tools need macOS 27 or later. */
  type: 'text' | 'image' | 'tool-call' | 'tool-response';
  languages?: readonly string[];
}

/** A tool the model can call. The page runs it and sends back the result. */
export interface LanguageModelTool {
  name: string;
  description: string;
  /** A JSON Schema for an object: the tool's arguments. */
  inputSchema: object;
}

export interface LanguageModelToolCallInit {
  callId: string;
  name: string;
  arguments?: object;
}

/** A call the model made to one of the session's tools. */
export class LanguageModelToolCall {
  constructor(init: LanguageModelToolCallInit);
  readonly callId: string;
  readonly name: string;
  readonly arguments: object | null;
}

export interface LanguageModelToolResultContent {
  /** The model takes text and objects. Images and audio are a NotSupportedError. */
  type: 'text' | 'image' | 'audio' | 'object';
  value: unknown;
}

/** The result of a tool call the page ran. */
export class LanguageModelToolSuccess {
  constructor(init: {
    callId: string;
    name: string;
    result: readonly LanguageModelToolResultContent[];
  });
  readonly callId: string;
  readonly name: string;
  readonly result: readonly LanguageModelToolResultContent[];
}

/** A tool call the page couldn't complete. */
export class LanguageModelToolError {
  constructor(init: { callId: string; name: string; errorMessage: string });
  readonly callId: string;
  readonly name: string;
  readonly errorMessage: string;
}

/** What a prompt resolves to in a session that expects tool calls. */
export type LanguageModelPromptContent =
  | { type: 'text'; value: string }
  | { type: 'tool-call'; value: LanguageModelToolCall };

/**
 * A prompt's result for these expected outputs: text, or a list of content
 * when an output isn't text.
 */
export type LanguageModelResult<
  Outputs extends readonly LanguageModelExpected[]
> =
  Exclude<Outputs[number]['type'], 'text'> extends never
    ? string
    : LanguageModelPromptContent[];

/** What a stream yields: text, and tool calls after it. */
export type LanguageModelChunk<Result> = Result extends string
  ? string
  : string | { type: 'tool-call'; value: LanguageModelToolCall };

export interface LanguageModelCreateCoreOptions {
  /**
   * @deprecated Use `samplingMode`. Ignored when `samplingMode` is given.
   * Values above `maxTopK` are clamped, and fractions are rounded down.
   */
  topK?: number;
  /**
   * @deprecated Use `samplingMode`. Ignored when `samplingMode` is given.
   * Values above `maxTemperature` are clamped.
   */
  temperature?: number;
  samplingMode?: LanguageModelSamplingMode;
  expectedInputs?: readonly LanguageModelExpected[];
  expectedOutputs?: readonly LanguageModelExpected[];
  /** Tools need a `tool-call` expected output. */
  tools?: readonly LanguageModelTool[];
}

export interface CreateMonitor extends EventTarget {
  ondownloadprogress:
    ((this: CreateMonitor, event: ProgressEvent) => void) | null;
}

export interface LanguageModelCreateOptions extends LanguageModelCreateCoreOptions {
  signal?: AbortSignal;
  monitor?: (monitor: CreateMonitor) => void;
  initialPrompts?: LanguageModelMessage[];
}

export interface LanguageModelParams {
  readonly defaultTopK: number;
  readonly maxTopK: number;
  readonly defaultTemperature: number;
  readonly maxTemperature: number;
}

export interface LanguageModelPromptOptions {
  /**
   * A JSON Schema the response must match, or a `RegExp`. With a `RegExp`,
   * the response is the matching text.
   */
  responseConstraint?: object | RegExp;
  omitResponseConstraintInput?: boolean;
  signal?: AbortSignal;
}

export interface LanguageModelAppendOptions {
  signal?: AbortSignal;
}

export interface LanguageModelCloneOptions {
  signal?: AbortSignal;
}

/**
 * A session with Apple's on-device model, shaped like the Prompt API.
 * `Result` is what a prompt resolves to, which `create()` works out from the
 * expected outputs.
 */
export class LanguageModel<
  Result extends string | LanguageModelPromptContent[] = string
> extends EventTarget {
  private constructor();

  static availability(
    options?: LanguageModelCreateCoreOptions
  ): Promise<Availability>;
  static create<const Outputs extends readonly LanguageModelExpected[]>(
    options: LanguageModelCreateOptions & { expectedOutputs: Outputs }
  ): Promise<LanguageModel<LanguageModelResult<Outputs>>>;
  static create(options?: LanguageModelCreateOptions): Promise<LanguageModel>;
  /** @deprecated Use `samplingMode`. Null when the model isn't available. */
  static params(): Promise<LanguageModelParams | null>;

  prompt(
    input: LanguageModelPrompt,
    options?: LanguageModelPromptOptions
  ): Promise<Result>;
  promptStreaming(
    input: LanguageModelPrompt,
    options?: LanguageModelPromptOptions
  ): ReadableStream<LanguageModelChunk<Result>>;
  append(
    input: LanguageModelPrompt,
    options?: LanguageModelAppendOptions
  ): Promise<void>;
  measureContextUsage(
    input: LanguageModelPrompt,
    options?: LanguageModelPromptOptions
  ): Promise<number>;

  /** @deprecated Use `measureContextUsage()`. */
  measureInputUsage(
    input: LanguageModelPrompt,
    options?: LanguageModelPromptOptions
  ): Promise<number>;

  readonly contextUsage: number;
  readonly contextWindow: number;
  /** Fires when a prompt or append removes the oldest turns to make room. */
  oncontextoverflow: ((this: LanguageModel, event: Event) => void) | null;
  /** @deprecated Use `contextUsage`. */
  readonly inputUsage: number;
  /** @deprecated Use `contextWindow`. */
  readonly inputQuota: number;
  /**
   * Fires right after `contextoverflow`, as `quotaoverflow`.
   * @deprecated Use `oncontextoverflow`.
   */
  onquotaoverflow: ((this: LanguageModel, event: Event) => void) | null;
  /** @deprecated Use `samplingMode`. */
  readonly topK: number;
  /** @deprecated Use `samplingMode`. */
  readonly temperature: number;
  /** Null when the session was created with `topK` or `temperature`. */
  readonly samplingMode: LanguageModelSamplingMode | null;

  clone(options?: LanguageModelCloneOptions): Promise<LanguageModel<Result>>;
  destroy(): void;
}

export type Status = 'connected' | 'not-found' | 'not-approved' | 'unreachable';

/** Reports whether this extension can reach Foundation Models Bridge. */
export function status(): Promise<Status>;

/**
 * Opens Foundation Models Bridge and asks the user to allow this extension.
 * Call it from a click handler in an extension page. It throws a `TypeError`
 * in a content script or service worker.
 */
export function requestAccess(): void;
