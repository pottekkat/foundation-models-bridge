---
name: foundation-models-bridge
description: Adds Apple's on-device language model to a Chrome extension with the foundation-models-bridge library. Use when a Chrome, Brave or Edge extension should prompt Apple Foundation Models or Apple Intelligence on macOS, or when the user mentions foundation-models-bridge.
---

# Foundation Models Bridge

`foundation-models-bridge` gives a Manifest V3 extension a `LanguageModel` class shaped like Chrome's Prompt API, backed by Apple's on-device model through a Mac app the user installs and approves.

## Set up

1. Run `npm install foundation-models-bridge`.
2. In `manifest.json`, add `"nativeMessaging"` to `permissions` and set `"minimum_chrome_version": "124"` or later.
3. Bundle every script that imports the library (esbuild, Rollup or Vite). If the project has no bundler, add esbuild: `esbuild src/popup.js --bundle --format=esm --outdir=dist`, and point the HTML at the output.

## Use the model

In extension pages and the service worker:

```js
import { LanguageModel } from 'foundation-models-bridge';

const session = await LanguageModel.create({
  initialPrompts: [{ role: 'system', content: 'Be brief.' }]
});
const reply = await session.prompt('Hello');
```

`promptStreaming`, `append`, `measureContextUsage`, `clone`, `destroy`, `responseConstraint` (JSON Schema or RegExp), `samplingMode`, `contextoverflow` and `AbortSignal`s work as in the Prompt API. On macOS 27, image inputs and tool calling work too (`LanguageModelToolCall`, `LanguageModelToolSuccess`, `LanguageModelToolError`).

To use the global `LanguageModel` in browsers that don't ship one, import `foundation-models-bridge/polyfill` once instead of importing the class directly. It leaves Chrome's own `LanguageModel` alone.

For content scripts, call `startRelay()` from `foundation-models-bridge/relay` at the top level of the service worker, then use `LanguageModel` in the content script, bundled as a classic script (`--format=iife`).

## Handle access

Before the first prompt, check `status()` from `foundation-models-bridge`:

- `'connected'`: ready.
- `'not-approved'`: show a button whose click handler calls `requestAccess()`. It works only in extension pages, such as a popup or options page, and throws a `TypeError` in content scripts and the service worker. From a content script, send a message to the service worker, have it call `chrome.runtime.openOptionsPage()`, and put the button there.
- `'not-found'`: tell the user to install Foundation Models Bridge from https://github.com/pottekkat/foundation-models-bridge.
- `'unreachable'`: show an error.

`LanguageModel.availability()` returns `'unavailable'` whenever the app can't be reached, Apple Intelligence is off, or the requested inputs or outputs aren't supported on the user's macOS version.

## Avoid

- Audio and `prefix: true`: they reject with `NotSupportedError`. Images and tools need macOS 27 or later, and tool results take text and objects only.
- `topK`, `temperature` and `LanguageModel.params()`: they work but are deprecated, so use `samplingMode` instead.
- Character classes such as `[a-z]`, lookarounds, `\b` and inner anchors in a RegExp `responseConstraint`: Apple's model can't follow them, so they reject with `NotSupportedError`. Literal text, alternation, groups, quantifiers, `.`, `\d` and `\w` work.
- Relying on old messages staying in the session: when the context window fills, the oldest turns after the initial prompts are dropped and `contextoverflow` fires. Put anything the model must keep in `initialPrompts`.
