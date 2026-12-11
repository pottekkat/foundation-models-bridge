# Foundation Models Bridge

Foundation Models Bridge lets Chromium browser extensions use Apple's
on-device language model. It has two parts: a Mac app that runs the
[Foundation Models](https://developer.apple.com/documentation/foundationmodels)
framework, and a JavaScript library that implements Chrome's
[Prompt API](https://developer.chrome.com/docs/ai/prompt-api) on top of it.

For example, to prompt the model from an extension:

```js
import { LanguageModel } from 'foundation-models-bridge';

const session = await LanguageModel.create({
  initialPrompts: [{ role: 'system', content: 'Answer in one sentence.' }]
});
console.log(await session.prompt('Why is the sky blue?'));
```

I made it because I wanted a browser extension that could use the model built
into macOS.

## Requirements

- macOS 26.4 or later on Apple silicon
- On macOS 26, Apple Intelligence turned on in System Settings > Apple
  Intelligence & Siri
- macOS 27 or later for image input and tool calling
- One of these browsers, based on Chromium 124 or later:
  - Chrome, including Beta, Dev, Canary and Chrome for Testing
  - Chromium
  - Brave, including Beta and Nightly
  - Microsoft Edge, including Beta, Dev and Canary
  - Vivaldi
  - Arc
  - Helium

## Installation

### App

Install the app with [Homebrew](https://brew.sh), then open it:

```sh
brew tap pottekkat/foundation-models-bridge https://github.com/pottekkat/foundation-models-bridge
brew install --cask pottekkat/foundation-models-bridge/foundation-models-bridge
```

Or run the install script, which puts the latest release in your Applications
folder and opens it:

```sh
curl -fsSL https://raw.githubusercontent.com/pottekkat/foundation-models-bridge/main/install.sh | sh
```

The app isn't notarized by Apple. Both methods remove the quarantine flag
macOS adds to downloads, so the app opens without a Gatekeeper warning.

To install it yourself:

1. Download `FoundationModelsBridge.zip` from
   [Releases](https://github.com/pottekkat/foundation-models-bridge/releases)
   and unzip it.
2. Move Foundation Models Bridge to your Applications folder.
3. Allow the app to run:

   ```sh
   xattr -dr com.apple.quarantine "/Applications/Foundation Models Bridge.app"
   ```

   Or open the app, click Done, and click Open Anyway in System Settings >
   Privacy & Security.

4. Open the app.

Opening the app writes a native messaging manifest for each supported browser
it finds. If you move the app or install a browser later, open the app again.

### Uninstall

If you installed the app with Homebrew, run:

```sh
brew uninstall --zap --cask foundation-models-bridge
```

Otherwise, quit the app, move it to the Trash and delete:

- `~/Library/Application Support/io.github.pottekkat.FoundationModelsBridge`
- `io.github.pottekkat.foundation_models_bridge.json` in each browser's
  `NativeMessagingHosts` folder, such as
  `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`

### Library

To add the library to your extension, run:

```sh
npm install foundation-models-bridge
```

Then add the `nativeMessaging` permission to your `manifest.json`:

```json
{
  "manifest_version": 3,
  "minimum_chrome_version": "124",
  "permissions": ["nativeMessaging"]
}
```

### Agent skill

The repository has an [agent skill](skills/foundation-models-bridge/SKILL.md)
that teaches coding agents to add the library to an extension. To install it
in Claude Code, run:

```text
/plugin marketplace add pottekkat/foundation-models-bridge
/plugin install foundation-models-bridge@foundation-models-bridge
```

For other agents, run:

```sh
npx skills add pottekkat/foundation-models-bridge
```

## Usage

`LanguageModel` works in extension pages, such as a popup or a side panel, and
in the service worker, once the user has [approved](#ask-for-access) your
extension. To stream a reply:

```js
import { LanguageModel } from 'foundation-models-bridge';

if ((await LanguageModel.availability()) !== 'unavailable') {
  const session = await LanguageModel.create();
  for await (const chunk of session.promptStreaming(
    'Write a haiku about tea.'
  )) {
    output.textContent += chunk;
  }
}
```

The rest of the API works as described in Chrome's
[Prompt API documentation](https://developer.chrome.com/docs/ai/prompt-api),
apart from the [differences](#differences-from-chromes-prompt-api) listed
below.

### Ask for access

The app only serves extensions the user has approved. `status()` returns
whether your extension can connect, and `requestAccess()` opens the app and
asks the user to approve your extension:

```js
import { requestAccess, status } from 'foundation-models-bridge';

switch (await status()) {
  case 'connected':
    break; // Ready to use.
  case 'not-approved':
    button.addEventListener('click', requestAccess);
    break;
  case 'not-found':
    break; // Ask the user to install the app.
  case 'unreachable':
    break; // The connection failed, for example because the host quit.
}
```

Call `requestAccess()` from a click in an extension page. It throws in content
scripts and the service worker. The browser asks the user to open Foundation
Models Bridge first, and nothing happens if the app isn't installed. Once the
user approves, your extension's next request goes through without a reload.

Approval is per extension ID, so an unpacked build and a store build each need
it. Set `key` in the unpacked build's `manifest.json` to keep its ID stable.

`LanguageModel.availability()` also returns `'unavailable'` whenever it can't
reach the app, such as when the app isn't installed or the extension isn't
approved. Use `status()` to tell which.

### Fall back to Chrome's model

The library doesn't replace Chrome's built-in `LanguageModel`. To use Apple's
model when it's available and Chrome's otherwise:

```js
import { LanguageModel as AppleModel } from 'foundation-models-bridge';

async function getLanguageModel() {
  if ((await AppleModel.availability()) !== 'unavailable') return AppleModel;
  return globalThis.LanguageModel ?? AppleModel;
}
```

If your code already uses the global `LanguageModel`, you can import the
polyfill once instead. It defines `LanguageModel` and the tool classes only in
browsers that don't have their own, such as Brave. Where the browser has its
own `LanguageModel`, as Chrome 138 and later do, your code uses the browser's
model:

```js
import 'foundation-models-bridge/polyfill';

const session = await LanguageModel.create();
```

### Images

On macOS 27 or later, prompts can include images. To send one, add an `image`
input when you create the session:

```js
const session = await LanguageModel.create({
  expectedInputs: [{ type: 'text' }, { type: 'image' }]
});

const reply = await session.prompt([
  {
    role: 'user',
    content: [
      { type: 'text', value: 'What is in this picture?' },
      { type: 'image', value: await (await fetch(url)).blob() }
    ]
  }
]);
```

An image can be a `Blob`, an `ArrayBuffer` or a typed array with the bytes of
an image file, such as a PNG or JPEG. It can also be `ImageData` or anything
else `createImageBitmap()` accepts, such as an `ImageBitmap`, a canvas or an
`<img>` element. Only user messages can include images. Each request carries
the whole conversation, with images encoded as base64, and can't be larger
than 32 MiB.

### Tools

On macOS 27 or later, the model can call tools that your extension runs.
Declare the tools, a `tool-call` output and a `tool-response` input when you
create the session. A prompt then resolves to an array of any text followed by
the tool calls. Run each call and send the results back in the next prompt:

```js
import {
  LanguageModel,
  LanguageModelToolError,
  LanguageModelToolSuccess
} from 'foundation-models-bridge';

const session = await LanguageModel.create({
  tools: [
    {
      name: 'get_weather',
      description: 'Gets the current weather in a city.',
      inputSchema: {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city']
      }
    }
  ],
  expectedInputs: [{ type: 'text' }, { type: 'tool-response' }],
  expectedOutputs: [{ type: 'text' }, { type: 'tool-call' }]
});

let result = await session.prompt('Is it raining in Paris?');
while (result.some(({ type }) => type === 'tool-call')) {
  const responses = [];
  for (const { type, value: call } of result) {
    if (type !== 'tool-call') continue;
    const { callId, name } = call;
    try {
      const weather = await getWeather(call.arguments.city);
      const value = new LanguageModelToolSuccess({
        callId,
        name,
        result: [{ type: 'object', value: weather }]
      });
      responses.push({ type: 'tool-response', value });
    } catch (error) {
      const value = new LanguageModelToolError({
        callId,
        name,
        errorMessage: error.message
      });
      responses.push({ type: 'tool-response', value });
    }
  }
  result = await session.prompt([{ role: 'user', content: responses }]);
}

console.log(result.find(({ type }) => type === 'text')?.value);
```

The session keeps the calls and their results in its history.
`promptStreaming()` yields the text, then each call as a
`{ type: 'tool-call', value }` object. `call.arguments` is the parsed object
the model generated for the tool's `inputSchema`. To include earlier tool calls
in `initialPrompts` or `append()`, pass `LanguageModelToolCall` objects and add
a `tool-call` input when you create the session.

### Content scripts

Content scripts can't use native messaging, so the library sends their
requests through your service worker. To set this up, start the relay at the
top level of the service worker:

```js
import { startRelay } from 'foundation-models-bridge/relay';

startRelay();
```

Content scripts can then use `LanguageModel` and `status()`. To ask for
access, have the service worker open one of your extension's pages, as the
[content script example](examples/content-script) does with its options page.

Bundle content scripts as classic scripts, such as with esbuild's
`--format=iife`.

## Differences from Chrome's Prompt API

The library implements the Prompt API specification as of
[2d19aaf](https://github.com/webmachinelearning/prompt-api/tree/2d19aaf5b0).
Some features work differently or not at all:

| Feature                            | Support                                             |
| ---------------------------------- | --------------------------------------------------- |
| Text input and output              | Yes                                                 |
| Image input                        | macOS 27 or later                                   |
| Audio input                        | No                                                  |
| Tools                              | macOS 27 or later, with text and object results     |
| Prefilled replies (`prefix: true`) | No                                                  |
| `responseConstraint`               | [A subset](#response-constraints)                   |
| Context overflow                   | [Removes old turns](#context-overflow), like Chrome |
| `topK`, `temperature`, `params()`  | [Yes, but deprecated](#deprecated-apis)             |

`availability()` returns `'unavailable'` for audio input, and for image input
and tools on macOS 26 or when the model doesn't support them. Methods that get
something unsupported, such as `create()`, `prompt()` or `append()`, reject
with `NotSupportedError`.

### Response constraints

Apple's guided generation supports only part of JSON Schema and regular
expressions. A `responseConstraint` that uses anything else rejects with
`NotSupportedError`.

A JSON Schema, including a tool's `inputSchema`, can use:

- `type`: `object`, `array`, `string`, `integer`, `number`, `boolean`, `null`
  or an array of these
- `properties` and `required` for objects. `additionalProperties` is allowed,
  but the model never adds properties that aren't listed.
- `items`, which is required, `minItems` and `maxItems` for arrays
- `pattern` for strings
- `minimum` and `maximum` for numbers and integers
- `enum` and `const` with strings
- `anyOf`, `$defs`, `definitions`, and `$ref` to `#/$defs/` or
  `#/definitions/`
- Annotations such as `title`, `description`, `examples` and `default`

A `RegExp` can't use all regular expression syntax. Character classes such as
`[a-z]` don't work, for example, and a pattern the model can't follow rejects
with `NotSupportedError`. The library removes a leading `^` and a trailing `$`
from a `RegExp`, but not from a JSON Schema `pattern`. The model ignores the
flags, but the library checks the reply against the full `RegExp`, flags
included.

### Context overflow

When a prompt or `append()` doesn't fit in the context window, the session
removes the oldest prompts and their replies until it fits. It keeps the
initial prompts and tools, and fires `contextoverflow`, then the deprecated
`quotaoverflow`. Chrome and the Prompt API explainer do the same, but the
specification at 2d19aaf rejects with `QuotaExceededError` instead.

The prompt rejects with `QuotaExceededError`, and the session removes nothing,
if:

- The new input doesn't fit even with only the initial prompts and tools.
- The input fits, but the reply runs out of room.

### Deprecated APIs

`topK`, `temperature` and `LanguageModel.params()` are deprecated but work as
they do in Chrome extensions. Apple doesn't publish defaults or limits, so
`params()` returns these values, or `null` when the model is unavailable:

| Parameter            | Value |
| -------------------- | ----- |
| `defaultTopK`        | 40    |
| `maxTopK`            | 128   |
| `defaultTemperature` | 1     |
| `maxTemperature`     | 2     |

Use `samplingMode` instead where you can. A session created with a
`samplingMode` reports the default `topK` and `temperature`.

The other deprecated names Chrome keeps for extensions also work:
`inputUsage`, `inputQuota`, `measureInputUsage()`, `onquotaoverflow` and the
`quotaoverflow` event.

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant E as Your extension
    participant B as Browser
    box Foundation Models Bridge.app
        participant A as Mac app
        participant H as Host
    end
    participant M as Foundation Models

    rect rgba(127, 127, 127, 0.1)
        Note over E,A: Once per extension
        E->>A: requestAccess() opens the app
        Note over A: The user clicks Allow
        A->>B: Writes the extension to allowed_origins
    end

    rect rgba(127, 127, 127, 0.1)
        Note over E,M: For each connection
        E->>B: connectNative()
        B->>B: Checks allowed_origins
        B->>H: Starts the host
        H->>H: Checks the approval again
        E->>H: Prompt with the whole conversation
        H->>M: LanguageModelSession
        M-->>H: Reply as it's generated
        H-->>E: Chunks, then the result
        E-)H: Disconnects when idle, and the host exits
    end
```

The app writes a
[native messaging manifest](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host)
for each browser. Its `allowed_origins` lists the approved extensions, so the
browser won't start the host for any other extension. Web pages can't reach
the host at all.

The host is a command-line tool inside the app. The browser starts one for
each connection and talks to it over standard input and output. Each request
carries the whole conversation, so the host keeps no state between requests.
If you remove an extension's approval, its host exits.

## Examples

The [`examples`](examples) folder has two extensions:

- [`popup`](examples/popup) streams a reply to a prompt in a popup.
- [`content-script`](examples/content-script) sums up Wikipedia articles in
  one sentence.

To build one, run:

```sh
cd examples/popup
npm install
npm run build
```

Then load the example's folder as an unpacked extension.

## Development

The repository has three parts:

| Folder             | Contents                                                                   |
| ------------------ | -------------------------------------------------------------------------- |
| `Sources`, `Tests` | The Swift package: the engine, the native messaging host and the approvals |
| `App`              | The Xcode project for the Mac app, which embeds the host                   |
| `js`               | The JavaScript library                                                     |

To run the tests:

```sh
swift test
cd js && npm install && npm test
```

To build the app, open `App/FoundationModelsBridge.xcodeproj` in Xcode 27 or
later and run the `FoundationModelsBridge` scheme, or run:

```sh
xcodebuild -project App/FoundationModelsBridge.xcodeproj -scheme FoundationModelsBridge build
```

## Contributing

Foundation Models Bridge doesn't accept pull requests. If you find a bug or
want a feature, please
[open an issue](https://github.com/pottekkat/foundation-models-bridge/issues).

## License

[MIT](LICENSE)
