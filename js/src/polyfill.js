import { LanguageModel } from './language-model.js';

// Chrome's own model wins when the browser has one. The descriptor matches the
// interface objects that browsers define.
if (!('LanguageModel' in globalThis)) {
  Object.defineProperty(globalThis, 'LanguageModel', {
    value: LanguageModel,
    writable: true,
    configurable: true
  });
}
