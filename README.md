# Foundation Models Bridge

Use Apple's on-device language model from Chrome extensions.

Foundation Models Bridge is a small Mac app and a JavaScript library. The app
runs Apple's [Foundation Models](https://developer.apple.com/documentation/foundationmodels)
framework for extensions the user approves. The library gives those extensions
a `LanguageModel` class shaped like Chrome's
[Prompt API](https://developer.chrome.com/docs/ai/prompt-api), so code written
for Gemini Nano runs against Apple's model with few changes.

```js
import { LanguageModel } from 'foundation-models-bridge';

const session = await LanguageModel.create({
  initialPrompts: [{ role: 'system', content: 'Answer in one sentence.' }]
});
console.log(await session.prompt('Why is the sky blue?'));
```

Prompts and replies stay on the Mac. Nothing goes over the network.

I built this because Chrome's Prompt API runs Gemini Nano, which ships only
with Chrome. Brave and most other Chromium browsers have no built-in model,
yet every Mac with Apple Intelligence already has one on disk. The bridge lets
an extension use it through the same API.

## Requirements

- A Mac with Apple silicon, macOS 26.4 or later, and Apple Intelligence turned
  on in System Settings. Image input and tool calling need macOS 27.
- Chrome 124 or later, or another Chromium browser: Brave, Edge, Vivaldi, Arc
  or Helium, including their beta, dev and nightly builds where they have
  them

## Install the app

Download `FoundationModelsBridge.zip` from
[Releases](https://github.com/pottekkat/foundation-models-bridge/releases),
unzip it and move Foundation Models Bridge to your Applications folder.

The app isn't notarized, because the project has no Apple Developer ID, so
macOS refuses to open it as downloaded. Clear the quarantine flag that the
download added, once:

```sh
xattr -dr com.apple.quarantine "/Applications/Foundation Models Bridge.app"
```

The `-r` matters: it also clears the flag on the host inside the app, which
your browser starts on its own. To check the download first, put the `.sha256`
file from the release next to the zip and run
`shasum -a 256 -c FoundationModelsBridge.zip.sha256`.

Then open the app once. It registers itself with every supported browser it
finds and shows which extensions you have approved.

If you'd rather not run a downloaded app, build it yourself: open
`App/FoundationModelsBridge.xcodeproj` in Xcode 27 or later and run the
`FoundationModelsBridge` scheme. macOS doesn't quarantine what you build, so
there's no flag to clear.

A browser installed after the app is picked up the next time you switch to the
app.

### Uninstall

Quit the app and move it to the Trash. It can't clean up after itself, so also
delete `io.github.pottekkat.foundation_models_bridge.json` from each browser's
`NativeMessagingHosts` folder, for example
`~/Library/Application Support/Google/Chrome/NativeMessagingHosts`, and the
`~/Library/Application Support/io.github.pottekkat.FoundationModelsBridge`
folder, which holds the approvals.

## Use it in an extension

Install the library:

```sh
npm install foundation-models-bridge
```

Add the `nativeMessaging` permission to `manifest.json`:

```json
{
  "manifest_version": 3,
  "minimum_chrome_version": "124",
  "permissions": ["nativeMessaging"]
}
```

Then use `LanguageModel` from an extension page, such as a popup or side panel,
or from the service worker:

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

The library doesn't replace Chrome's own `LanguageModel`. To use Apple's model
when the app is there and Chrome's built-in model otherwise, pick one at
startup:

```js
import { LanguageModel as AppleModel } from 'foundation-models-bridge';

const LanguageModel =
  (await AppleModel.availability()) === 'unavailable' &&
  'LanguageModel' in globalThis
    ? globalThis.LanguageModel
    : AppleModel;
```

If your code already uses Chrome's global `LanguageModel`, import the polyfill
once instead. It defines `globalThis.LanguageModel` and the tool classes in
browsers that have no built-in model, such as Brave, and leaves Chrome's
alone:

```js
import 'foundation-models-bridge/polyfill';

const session = await LanguageModel.create();
```

The library is plain ES modules with no dependencies. Extensions can't import
from `node_modules`, so bundle your code with esbuild, Rollup, Vite or a
similar tool, as the [example](examples/popup) does.

### Tools

On macOS 27 the model can call tools that your extension runs. Declare them
when you create the session, along with a `tool-call` output and a
`tool-response` input. A prompt then resolves to a list: any text, followed by
the calls. Run each call and send its result back as the next prompt:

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
```

The session keeps the calls and their results in its history, so later
prompts can refer to them. `promptStreaming()` yields the text as it arrives
and then each call as a `{ type: 'tool-call', value }` object.

### Ask for access

The app only serves extensions the user has approved. `status()` tells you
where the user stands, and `requestAccess()` opens the app with an approval
prompt for your extension:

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
    break; // The connection failed, for example because the app's host quit.
}
```

Call `requestAccess()` from a click in an extension page, such as a popup or
an options page. It throws in content scripts and the service worker: from a
content script, the browser would ask the user whether the web page may open
the app, so open one of your extension's pages instead. Once the user approves
the extension, its next request goes through without a reload.

`LanguageModel.availability()` returns `'unavailable'` whenever the app can't
be reached, so use `status()` to find out why.

### Content scripts

Content scripts can't open native connections, so the library sends their
requests through the service worker. Start the relay at the top level of the
service worker:

```js
import { startRelay } from 'foundation-models-bridge/relay';

startRelay();
```

Content scripts then use `LanguageModel` and `status()` as extension pages do.
To ask for access, a content script has the service worker open an extension
page, as the [example](examples/content-script) does with its options page.
Content scripts can't be ES modules, so bundle them as classic scripts, for
example with esbuild's `--format=iife`.

### Set up with a coding agent

The repository includes an
[agent skill](skills/foundation-models-bridge/SKILL.md) that adds the library
to an extension. In Claude Code:

```text
/plugin install foundation-models-bridge --marketplace pottekkat/foundation-models-bridge
```

For other agents, run `npx skills add pottekkat/foundation-models-bridge`.

## Differences from Chrome's Prompt API

The library follows the Prompt API as of
[2d19aaf](https://github.com/webmachinelearning/prompt-api/tree/2d19aaf5b0),
with these differences:

- Images need macOS 27 or later, where Apple's framework first accepts them.
  On macOS 26, `availability()` reports `unavailable` for an `image` input.
  The library sends each image as bytes, so an image the browser can't draw
  on an `OffscreenCanvas`, or bytes macOS can't decode, rejects with
  `EncodingError`.
- Audio rejects with `NotSupportedError` because Apple's framework has no
  audio input.
- Tools need macOS 27 or later, where a session can start from a
  conversation that ends in tool output. On macOS 26, `availability()`
  reports `unavailable` for a `tool-call` output. A tool's `inputSchema` is
  limited the same way as a JSON Schema `responseConstraint`. Tool results can
  hold text and objects; images and audio reject with `NotSupportedError`.
- Prefilled assistant replies (`prefix: true`) reject with
  `NotSupportedError`. Apple's API has no way to start a reply with given
  text.
- `responseConstraint` is limited to what Apple's guided generation can
  express, and the rest rejects with `NotSupportedError`. A JSON Schema can
  use what
  [`DynamicGenerationSchema`](https://developer.apple.com/documentation/foundationmodels/dynamicgenerationschema)
  can. A `RegExp` can use literal text, alternation, groups, quantifiers, `.`,
  `\d` and `\w`, but not character classes such as `[a-z]`, anchors inside
  the pattern, lookarounds or `\b`. A leading `^` and a trailing `$` are
  fine: the model always writes a whole match, so the bridge drops them. In
  `^a|b$` that leaves `a|b`, and either reply still matches the original. The
  model follows the pattern's source and ignores its flags, and the reply is
  then checked against the whole `RegExp`, so with `i` the model writes the
  pattern's own case.

The deprecated `topK`, `temperature` and `LanguageModel.params()` work as they
do in Chrome extensions. Apple publishes no defaults or limits for them, so
`params()` reports a `defaultTopK` of 40, a `maxTopK` of 128 (Chrome's), a
`defaultTemperature` of 1 and a `maxTemperature` of 2, the temperature of the
`most-creative` sampling mode. A session with a `samplingMode` reports the
defaults as its `topK` and `temperature`, but the sampling mode decides how it
samples.

The other deprecated names that Chrome keeps for extensions are there too, so
code written for Chrome extensions runs unchanged: `inputUsage`, `inputQuota`,
`measureInputUsage()` and `onquotaoverflow` behave like `contextUsage`,
`contextWindow`, `measureContextUsage()` and `oncontextoverflow`.

When a prompt or `append()` doesn't fit in the context window, the session
removes the oldest prompts, each with the replies after it, until it does. It
keeps the initial prompts and fires `contextoverflow` and then
`quotaoverflow`. The spec's prefill algorithm at 2d19aaf rejects any overflow
with `QuotaExceededError` instead, but its explainer and Chrome remove old
turns, and the library does what they do. It still rejects when the new input
doesn't fit on its own. Each removal costs a few extra token counts, because
the bridge counts with the app rather than adding up per-message counts.

## How it works

```text
extension ──native messaging──▶ foundation-models-bridge-host ──▶ Foundation Models
                                 (inside the app bundle)
```

Chrome starts `foundation-models-bridge-host`, a command-line tool inside the
app, for each connection and talks to it over standard input and output. The
host keeps no state. Each request carries the whole conversation, so a session
survives the host exiting between requests.

The app writes a
[native messaging manifest](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host)
for each browser, listing the approved extensions in `allowed_origins`. Chrome
refuses to start the host for any other extension, and web pages can't reach it
at all. The host also checks the approval list when it starts, and exits as
soon as you remove the extension that started it.

## Examples

- [`examples/popup`](examples/popup): a popup that streams a reply to a
  prompt
- [`examples/content-script`](examples/content-script): a content script that
  sums up Wikipedia articles in one sentence

To try one, build it:

```sh
cd examples/popup
npm install
npm run build
```

Then open `chrome://extensions`, turn on Developer mode, click **Load
unpacked** and choose the example's folder. Each example asks for access the
first time it runs.

## Development

The repository holds three parts:

| Folder             | Contents                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| `Sources`, `Tests` | The Swift package: the engine that runs the model, the native messaging host and the approval store |
| `App`              | The Xcode project for the Mac app, which embeds the host                                            |
| `js`               | The JavaScript library                                                                              |

Run the tests:

```sh
swift test
cd js && npm install && npm test
```

Build the app:

```sh
xcodebuild -project App/FoundationModelsBridge.xcodeproj -scheme FoundationModelsBridge build
```

Pushing a `v*` tag builds the app ad hoc signed, zips it and drafts a GitHub
release with the zip and its SHA-256 checksum.

## License

[Apache-2.0](LICENSE)
