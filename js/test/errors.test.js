import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exception } from '../src/errors.js';

test('a quota error without token counts keeps the host message', () => {
  const error = exception({
    name: 'QuotaExceededError',
    message: 'The input is too large for the context window.'
  });
  assert.equal(error.name, 'QuotaExceededError');
  assert.equal(error.message, 'The input is too large for the context window.');
});

test('a quota error without token counts uses QuotaExceededError where it exists', () => {
  class QuotaExceededError extends DOMException {
    constructor(message) {
      super(message, 'QuotaExceededError');
    }
  }
  globalThis.QuotaExceededError = QuotaExceededError;
  const error = exception({
    name: 'QuotaExceededError',
    message: 'Too large.'
  });
  assert.ok(error instanceof QuotaExceededError);
  assert.equal(error.message, 'Too large.');
  delete globalThis.QuotaExceededError;
});
