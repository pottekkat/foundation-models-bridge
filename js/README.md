# foundation-models-bridge

Chrome's [Prompt API](https://developer.chrome.com/docs/ai/prompt-api) for
Chromium browser extensions, backed by Apple's on-device language model.

```js
import { LanguageModel } from 'foundation-models-bridge';

const session = await LanguageModel.create();
console.log(await session.prompt('Why is the sky blue?'));
```

The library talks to the
[Foundation Models Bridge](https://github.com/pottekkat/foundation-models-bridge)
Mac app over native messaging. Your users need the app, and your extension
needs the `nativeMessaging` permission.

See the
[project README](https://github.com/pottekkat/foundation-models-bridge#readme)
for installation, access requests, content scripts, images, tools and the
differences from Chrome's Prompt API.

## License

[Apache-2.0](https://github.com/pottekkat/foundation-models-bridge/blob/main/LICENSE)
