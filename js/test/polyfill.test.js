import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LanguageModel } from '../src/language-model.js';

test('the polyfill defines LanguageModel when the browser has none', async () => {
  delete globalThis.LanguageModel;
  await import('../src/polyfill.js?absent');
  assert.equal(globalThis.LanguageModel, LanguageModel);
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'LanguageModel'
  );
  assert.deepEqual(
    [descriptor.writable, descriptor.enumerable, descriptor.configurable],
    [true, false, true]
  );
  delete globalThis.LanguageModel;
});

test("the polyfill leaves the browser's own LanguageModel alone", async () => {
  const builtIn = class {};
  globalThis.LanguageModel = builtIn;
  await import('../src/polyfill.js?present');
  assert.equal(globalThis.LanguageModel, builtIn);
  delete globalThis.LanguageModel;
});
