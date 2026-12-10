---
name: foundation-models-bridge
description: Adds Apple's on-device language model to a browser extension with the foundation-models-bridge library. Use when a Chromium browser extension (Chrome, Brave, Edge, Vivaldi, Arc or Helium) should prompt Apple Foundation Models or Apple Intelligence on macOS, or when the user mentions foundation-models-bridge.
---

# Foundation Models Bridge

`foundation-models-bridge` implements Chrome's Prompt API (`LanguageModel`) for Manifest V3 extensions, backed by Apple's on-device model through a Mac app the user installs and approves.

## Set up

1. Run `npm install foundation-models-bridge`.
2. In `manifest.json`, add `"nativeMessaging"` to `permissions` and set `"minimum_chrome_version": "124"` or later.
3. Bundle every script that imports the library (esbuild, Rollup or Vite). If the project has no bundler, add esbuild: `esbuild src/popup.js --bundle --format=esm --outdir=dist`, and point the HTML at the output. If the service worker is an ES module, set `"type": "module"` under `background` in `manifest.json`.

## Use the model

In extension pages and the service worker:

```js
import { LanguageModel } from 'foundation-models-bridge';

const session = await LanguageModel.create({
  initialPrompts: [{ role: 'system', content: 'Be brief.' }]
});
const reply = await session.prompt('Hello');
```

`promptStreaming`, `append`, `measureContextUsage`, `clone`, `destroy`, `responseConstraint` (JSON Schema or RegExp), `samplingMode`, `contextoverflow` and `AbortSignal`s work as in the Prompt API. On macOS 27 or later, image inputs and tool calling work too. Images need `{ type: 'image' }` in `expectedInputs` and go in user messages only. Tools need `tools`, `{ type: 'tool-response' }` in `expectedInputs` and `{ type: 'tool-call' }` in `expectedOutputs`; `prompt()` then resolves to an array of `{ type: 'text' | 'tool-call', value }` items. Answer each call with `LanguageModelToolSuccess` or `LanguageModelToolError` in the next prompt.

To use the global `LanguageModel` in browsers that don't ship one, import `foundation-models-bridge/polyfill` once instead of importing the class directly. It leaves a browser's own `LanguageModel`, such as Chrome's, alone.

For content scripts, call `startRelay()` from `foundation-models-bridge/relay` at the top level of the service worker, then use `LanguageModel` in the content script, bundled as a classic script (`--format=iife`).

## Handle access

Before the first prompt, check `status()` from `foundation-models-bridge`:

- `'connected'`: ready.
- `'not-approved'`: show a button whose click handler calls `requestAccess()`. It works only in extension pages, such as a popup or options page, and throws a `TypeError` in content scripts and the service worker. From a content script, send a message to the service worker, have it call `chrome.runtime.openOptionsPage()`, and put the button on the options page (declared with `options_page` or `options_ui` in `manifest.json`).
- `'not-found'`: tell the user to install Foundation Models Bridge from https://github.com/pottekkat/foundation-models-bridge.
- `'unreachable'`: show an error.

`LanguageModel.availability()` returns `'unavailable'` whenever the app can't be reached, Apple Intelligence is off, or the requested inputs or outputs aren't supported on the user's macOS version.

## Avoid

- Audio and `prefix: true`: they reject with `NotSupportedError`. Images and tools need macOS 27 or later, and tool results take text and objects only.
- `topK`, `temperature` and `LanguageModel.params()`: they work but are deprecated, so use `samplingMode` instead.
- Complex RegExp syntax in `responseConstraint`, such as character classes like `[a-z]`: Apple's guided generation supports only part of regular expression syntax and rejects other patterns with `NotSupportedError`. A leading `^` and trailing `$` are fine.
- Relying on old messages staying in the session: when the context window fills, the oldest turns after the initial prompts are dropped and `contextoverflow` fires. Put anything the model must keep in `initialPrompts`.
