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
 * Text, or an image for a session created with an `image` expected input. An
 * image can be any `ImageBitmapSource`, or the bytes of an image file.
 */
export type LanguageModelMessageContent =
  | { type: 'text'; value: string }
  | { type: 'image'; value: ImageBitmapSource | BufferSource };

export interface LanguageModelMessage {
  role: LanguageModelMessageRole;
  content: string | LanguageModelMessageContent[];
}

export type LanguageModelPrompt = string | LanguageModelMessage[];

export interface LanguageModelExpected {
  /** Images are an input on macOS 27 and later. */
  type: 'text' | 'image';
  languages?: string[];
}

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
  expectedInputs?: LanguageModelExpected[];
  expectedOutputs?: LanguageModelExpected[];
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

/** A session with Apple's on-device model, shaped like the Prompt API. */
export class LanguageModel extends EventTarget {
  private constructor();

  static availability(
    options?: LanguageModelCreateCoreOptions
  ): Promise<Availability>;
  static create(options?: LanguageModelCreateOptions): Promise<LanguageModel>;
  /** @deprecated Use `samplingMode`. Null when the model isn't available. */
  static params(): Promise<LanguageModelParams | null>;

  prompt(
    input: LanguageModelPrompt,
    options?: LanguageModelPromptOptions
  ): Promise<string>;
  promptStreaming(
    input: LanguageModelPrompt,
    options?: LanguageModelPromptOptions
  ): ReadableStream<string>;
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

  clone(options?: LanguageModelCloneOptions): Promise<LanguageModel>;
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
