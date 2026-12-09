# foundation-models-bridge

Use Apple's on-device language model from Chrome extensions, through a
`LanguageModel` class shaped like Chrome's
[Prompt API](https://developer.chrome.com/docs/ai/prompt-api).

```js
import { LanguageModel } from 'foundation-models-bridge';

const session = await LanguageModel.create();
console.log(await session.prompt('Why is the sky blue?'));
```

The library talks to the Foundation Models Bridge Mac app over native
messaging, so users need the app installed, and your extension needs the
`nativeMessaging` permission. See the
[project README](https://github.com/pottekkat/foundation-models-bridge#readme)
for setup, access requests, content scripts and the differences from Chrome's
Prompt API.

## License

[Apache-2.0](https://github.com/pottekkat/foundation-models-bridge/blob/main/LICENSE)
