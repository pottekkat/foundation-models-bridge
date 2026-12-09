import { LanguageModel } from './language-model.js';
import {
  LanguageModelToolCall,
  LanguageModelToolError,
  LanguageModelToolSuccess
} from './tools.js';

// Chrome's own model wins when the browser has one. The tool classes go with
// the LanguageModel that checks them. The descriptor matches the interface
// objects that browsers define.
if (!('LanguageModel' in globalThis)) {
  for (const value of [
    LanguageModel,
    LanguageModelToolCall,
    LanguageModelToolError,
    LanguageModelToolSuccess
  ]) {
    Object.defineProperty(globalThis, value.name, {
      value,
      writable: true,
      configurable: true
    });
  }
}
