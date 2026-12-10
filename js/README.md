# foundation-models-bridge

Apple's on-device Foundation Models for browser extensions. The library
implements Chrome's [Prompt API](https://developer.chrome.com/docs/ai/prompt-api)
on top of the model.

```sh
npm install foundation-models-bridge
```

```js
import { LanguageModel } from 'foundation-models-bridge';

const session = await LanguageModel.create();
console.log(await session.prompt('Why is the sky blue?'));
```

The library talks to the
[Foundation Models Bridge](https://github.com/pottekkat/foundation-models-bridge)
Mac app over native messaging. Your users need the app on macOS 26.4 or later,
and must approve your extension in it. Your extension needs the
`nativeMessaging` permission.

The package has three entry points:

- `foundation-models-bridge`: `LanguageModel`, `status()`, `requestAccess()`
  and the tool classes
- `foundation-models-bridge/relay`: `startRelay()`, for content scripts
- `foundation-models-bridge/polyfill`: defines the global `LanguageModel` in
  browsers that don't have one

See the
[project README](https://github.com/pottekkat/foundation-models-bridge#readme)
for installation, access requests, content scripts, images, tools and the
differences from Chrome's Prompt API.

## License

[Apache-2.0](https://github.com/pottekkat/foundation-models-bridge/blob/main/LICENSE)
