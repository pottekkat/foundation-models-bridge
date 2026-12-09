import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import {
  canonicalize,
  checkMatch,
  encodeImages,
  params,
  responseConstraint,
  validateOptions
} from '../src/prompt.js';
import {
  LanguageModelToolCall,
  LanguageModelToolError,
  LanguageModelToolSuccess
} from '../src/tools.js';

const rejectsWith = (name) => (error) => error.name === name;

test('a string becomes one user message', () => {
  assert.deepEqual(canonicalize('Hi'), [{ role: 'user', content: 'Hi' }]);
});

test('an empty list becomes one empty user message', () => {
  assert.deepEqual(canonicalize([]), [{ role: 'user', content: '' }]);
});

test('text parts join without a separator', () => {
  const messages = canonicalize([
    {
      role: 'user',
      content: [
        { type: 'text', value: 'foo' },
        { type: 'text', value: 'bar' }
      ]
    }
  ]);
  assert.deepEqual(messages, [{ role: 'user', content: 'foobar' }]);
});

test('a system message must come first', () => {
  const system = { role: 'system', content: 'Be brief.' };
  const user = { role: 'user', content: 'Hi' };
  assert.equal(canonicalize([system, user]).length, 2);
  assert.throws(() => canonicalize([user, system]), TypeError);
});

test('a prefix must be the last assistant message, and is not supported', () => {
  const prefix = { role: 'assistant', content: '{', prefix: true };
  const user = { role: 'user', content: 'Hi' };
  assert.throws(
    () => canonicalize([{ ...prefix, role: 'user' }]),
    rejectsWith('SyntaxError')
  );
  assert.throws(() => canonicalize([prefix, user]), rejectsWith('SyntaxError'));
  assert.throws(
    () => canonicalize([user, prefix]),
    rejectsWith('NotSupportedError')
  );
});

test('content other than text is not supported', () => {
  const image = {
    role: 'user',
    content: [{ type: 'image', value: new Uint8Array() }]
  };
  assert.throws(() => canonicalize([image]), rejectsWith('NotSupportedError'));
  const call = { role: 'user', content: [{ type: 'tool-call', value: {} }] };
  assert.throws(() => canonicalize([call]), TypeError);
});

test('text content must be a string', () => {
  const message = { role: 'user', content: [{ type: 'text', value: 1 }] };
  assert.throws(() => canonicalize([message]), TypeError);
});

test('unknown roles are rejected', () => {
  assert.throws(() => canonicalize([{ role: 'tool', content: '' }]), TypeError);
});

test('language tags are canonicalized and validated', () => {
  assert.deepEqual(
    validateOptions({
      expectedInputs: [{ type: 'text', languages: ['EN-us', 'en-US'] }]
    }),
    {
      samplingMode: 'balanced',
      topK: params.defaultTopK,
      temperature: params.defaultTemperature,
      expectedInputs: [{ type: 'text', languages: ['en-US'] }],
      expectedOutputs: undefined,
      tools: []
    }
  );
  assert.throws(
    () =>
      validateOptions({
        expectedOutputs: [{ type: 'text', languages: ['not a tag'] }]
      }),
    RangeError
  );
});

test('options the bridge leaves out are rejected', () => {
  assert.throws(() => validateOptions({ samplingMode: 'wild' }), TypeError);
});

const weather = {
  name: 'get_weather',
  description: 'Gets the weather in a city.',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city']
  }
};
const callsTools = [{ type: 'tool-call' }];

test('tools need a tool-call output and become JSON Schema text', () => {
  assert.throws(() => validateOptions({ tools: [weather] }), TypeError);
  assert.deepEqual(
    validateOptions({ tools: [weather], expectedOutputs: callsTools }).tools,
    [
      {
        name: 'get_weather',
        description: 'Gets the weather in a city.',
        inputSchema: JSON.stringify(weather.inputSchema)
      }
    ]
  );
});

test('tools are checked as the Prompt API checks them', () => {
  const invalid = [
    [weather, weather],
    [{ ...weather, name: '' }],
    [{ ...weather, description: '' }],
    [{ name: 'f', inputSchema: weather.inputSchema }],
    [{ ...weather, inputSchema: { type: 'string' } }],
    [{ ...weather, inputSchema: { type: 'object', properties: 1 } }],
    [{ ...weather, inputSchema: { type: 'object', required: 'city' } }],
    [{ ...weather, inputSchema: { type: 'object', big: 1n } }]
  ];
  for (const tools of invalid) {
    assert.throws(
      () => validateOptions({ tools, expectedOutputs: callsTools }),
      TypeError,
      JSON.stringify(tools, (_, value) => `${value}`)
    );
  }
});

test('the tool classes follow their WebIDL', () => {
  const call = new LanguageModelToolCall({ callId: 1, name: 'f' });
  assert.equal(call.callId, '1');
  assert.equal(call.arguments, null);
  assert.equal(String(call), '[object LanguageModelToolCall]');
  assert.throws(() => new LanguageModelToolCall({ name: 'f' }), TypeError);
  assert.throws(
    () => new LanguageModelToolCall({ callId: '1', name: 'f', arguments: 1 }),
    TypeError
  );
  const success = new LanguageModelToolSuccess({
    callId: '1',
    name: 'f',
    result: [{ type: 'text', value: 'Sunny' }]
  });
  assert.ok(Object.isFrozen(success.result));
  assert.throws(
    () =>
      new LanguageModelToolSuccess({
        callId: '1',
        name: 'f',
        result: [{ type: 'video', value: '' }]
      }),
    TypeError
  );
  assert.throws(
    () => new LanguageModelToolError({ callId: '1', name: 'f' }),
    TypeError
  );
});

test('tool content becomes what the host takes', () => {
  const inputTypes = new Set(['tool-call', 'tool-response']);
  const [assistant, user] = canonicalize(
    [
      {
        role: 'assistant',
        content: [
          { type: 'text', value: 'Checking.' },
          {
            type: 'tool-call',
            value: new LanguageModelToolCall({
              callId: 'c1',
              name: 'get_weather',
              arguments: { city: 'Paris' }
            })
          }
        ]
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool-response',
            value: new LanguageModelToolSuccess({
              callId: 'c1',
              name: 'get_weather',
              result: [
                { type: 'text', value: 'Sunny' },
                { type: 'object', value: { celsius: 22 } }
              ]
            })
          },
          {
            type: 'tool-response',
            value: new LanguageModelToolError({
              callId: 'c2',
              name: 'get_weather',
              errorMessage: 'Down'
            })
          }
        ]
      }
    ],
    inputTypes
  );
  assert.deepEqual(assistant.content, [
    { type: 'text', value: 'Checking.' },
    {
      type: 'tool-call',
      value: {
        callId: 'c1',
        name: 'get_weather',
        arguments: '{"city":"Paris"}'
      }
    }
  ]);
  assert.deepEqual(user.content, [
    {
      type: 'tool-response',
      value: {
        callId: 'c1',
        name: 'get_weather',
        result: [
          { type: 'text', value: 'Sunny' },
          { type: 'object', value: '{"celsius":22}' }
        ]
      }
    },
    {
      type: 'tool-response',
      value: { callId: 'c2', name: 'get_weather', errorMessage: 'Down' }
    }
  ]);
});

test('tool content is checked as the Prompt API checks it', () => {
  const both = new Set(['tool-call', 'tool-response']);
  const call = new LanguageModelToolCall({ callId: '1', name: 'f' });
  const success = (result) =>
    new LanguageModelToolSuccess({ callId: '1', name: 'f', result });
  const message = (role, type, value) => [{ role, content: [{ type, value }] }];
  const cases = [
    // Only the assistant calls tools, and only the user responds.
    [message('user', 'tool-call', call), both, TypeError],
    [message('assistant', 'tool-response', success([])), both, TypeError],
    // Each needs its expected input.
    [message('assistant', 'tool-call', call), new Set(), 'NotSupportedError'],
    [
      message('user', 'tool-response', success([])),
      new Set(),
      'NotSupportedError'
    ],
    // A look-alike isn't a tool call.
    [
      message('assistant', 'tool-call', { callId: '1', name: 'f' }),
      both,
      TypeError
    ],
    [
      message('user', 'tool-response', { callId: '1', name: 'f', result: [] }),
      both,
      TypeError
    ],
    [
      message(
        'assistant',
        'tool-call',
        new LanguageModelToolCall({ callId: '1', name: 'f', arguments: [] })
      ),
      both,
      'DataError'
    ],
    [
      message(
        'assistant',
        'tool-call',
        new LanguageModelToolCall({
          callId: '1',
          name: 'f',
          arguments: { n: 1n }
        })
      ),
      both,
      'DataError'
    ],
    [
      message(
        'user',
        'tool-response',
        success([{ type: 'image', value: new Uint8Array() }])
      ),
      both,
      'NotSupportedError'
    ],
    [
      message('user', 'tool-response', success([{ type: 'text', value: 1 }])),
      both,
      TypeError
    ],
    [
      message(
        'user',
        'tool-response',
        success([{ type: 'object', value: 'x' }])
      ),
      both,
      TypeError
    ],
    [
      message(
        'user',
        'tool-response',
        success([{ type: 'object', value: { n: 1n } }])
      ),
      both,
      'DataError'
    ]
  ];
  for (const [input, types, expected] of cases) {
    assert.throws(
      () => canonicalize(input, types),
      typeof expected === 'string' ? rejectsWith(expected) : expected
    );
  }
});

test('raw sampling values leave the sampling mode null', () => {
  const sampling = (options) => {
    const { samplingMode, topK, temperature } = validateOptions(options);
    return { samplingMode, topK, temperature };
  };
  assert.deepEqual(sampling({ topK: 10 }), {
    samplingMode: null,
    topK: 10,
    temperature: params.defaultTemperature
  });
  assert.deepEqual(sampling({ temperature: 0 }), {
    samplingMode: null,
    topK: params.defaultTopK,
    temperature: 0
  });
  assert.deepEqual(sampling({ samplingMode: 'creative', topK: 0 }), {
    samplingMode: 'creative',
    topK: params.defaultTopK,
    temperature: params.defaultTemperature
  });
});

test('raw sampling values are rounded down, clamped and range checked', () => {
  const { topK, temperature } = validateOptions({
    topK: 3.9,
    temperature: 0.7
  });
  assert.equal(topK, 3);
  assert.equal(temperature, Math.fround(0.7));
  assert.equal(validateOptions({ topK: Infinity }).topK, params.maxTopK);
  assert.equal(
    validateOptions({ temperature: Infinity }).temperature,
    params.maxTemperature
  );
  for (const options of [
    { topK: 0.5 },
    { topK: NaN },
    { temperature: -0.1 },
    { temperature: NaN }
  ]) {
    assert.throws(() => validateOptions(options), RangeError);
  }
});

test('a response constraint is a JSON Schema or a RegExp', () => {
  assert.deepEqual(
    responseConstraint({ responseConstraint: { type: 'string' } }),
    {
      schema: '{"type":"string"}',
      omitSchemaInput: false
    }
  );
  assert.deepEqual(responseConstraint({}), {
    schema: undefined,
    omitSchemaInput: false
  });
  const regExp = /^(yes|no)$/i;
  const constraint = responseConstraint({
    responseConstraint: regExp,
    omitResponseConstraintInput: true
  });
  assert.equal(constraint.pattern, '(yes|no)');
  assert.notEqual(constraint.regExp, regExp);
  assert.equal(constraint.regExp.flags, 'i');
  assert.equal(constraint.omitSchemaInput, true);
  assert.throws(
    () => responseConstraint({ responseConstraint: 'string' }),
    TypeError
  );
  assert.throws(
    () => responseConstraint({ omitResponseConstraintInput: true }),
    TypeError
  );
});

test('only anchors at the ends of a RegExp are removed', () => {
  const pattern = (regExp) =>
    responseConstraint({ responseConstraint: regExp }).pattern;
  assert.equal(pattern(/^\d+$/), '\\d+');
  assert.equal(pattern(/a\$/), 'a\\$');
  assert.equal(pattern(/\^a/), '\\^a');
  // A backslash before the `$` that is itself escaped leaves an anchor.
  assert.equal(pattern(/a\\$/), 'a\\\\');
  assert.equal(pattern(/a\\\$/), 'a\\\\\\$');
  assert.equal(pattern(/[^a]$/), '[^a]');
  // Any whole match of `a|b` also matches `^a|b$`.
  assert.equal(pattern(/^a|b$/), 'a|b');
  checkMatch('a', /^a|b$/);
  checkMatch('b', /^a|b$/);
});

test('a RegExp from another realm is still a RegExp', () => {
  const regExp = vm.runInNewContext('/^(yes|no)$/i');
  assert.equal(regExp instanceof RegExp, false);
  const constraint = responseConstraint({ responseConstraint: regExp });
  assert.equal(constraint.pattern, '(yes|no)');
  assert.equal(constraint.schema, undefined);
  assert.equal(constraint.regExp.flags, 'i');
  // Objects that only look like one are schemas.
  const lookalike = { source: 'a', flags: '', [Symbol.match]: true };
  assert.equal(
    responseConstraint({ responseConstraint: lookalike }).pattern,
    undefined
  );
  assert.equal(
    responseConstraint({ responseConstraint: RegExp.prototype }).pattern,
    undefined
  );
});

test('a reply that does not match the RegExp is a SyntaxError', () => {
  checkMatch('Yes', /^(yes|no)$/i);
  assert.throws(
    () => checkMatch('maybe', /^(yes|no)$/),
    rejectsWith('SyntaxError')
  );
});

const images = new Set(['image']);
const pixel = [137, 80, 78, 71];
const pixelBase64 = Buffer.from(pixel).toString('base64');

test('images become base64 between joined text', async () => {
  const messages = canonicalize(
    [
      {
        role: 'user',
        content: [
          { type: 'text', value: 'Look ' },
          { type: 'text', value: 'here: ' },
          { type: 'image', value: new Uint8Array(pixel) },
          { type: 'text', value: '!' }
        ]
      }
    ],
    images
  );
  assert.deepEqual(await encodeImages(messages), [
    {
      role: 'user',
      content: [
        { type: 'text', value: 'Look here: ' },
        { type: 'image', value: pixelBase64 },
        { type: 'text', value: '!' }
      ]
    }
  ]);
});

test('images can be buffers, views or blobs', async () => {
  const buffer = new Uint8Array([0, ...pixel, 0]).buffer;
  for (const value of [
    new Uint8Array(pixel).buffer,
    new DataView(buffer, 1, 4),
    new Uint8Array(buffer, 1, 4),
    new Blob([new Uint8Array(pixel)], { type: 'image/png' })
  ]) {
    const [message] = await encodeImages(
      canonicalize(
        [{ role: 'user', content: [{ type: 'image', value }] }],
        images
      )
    );
    assert.deepEqual(message.content, [{ type: 'image', value: pixelBase64 }]);
  }
});

test('an image is copied when the prompt is made', async () => {
  const bytes = new Uint8Array(pixel);
  const messages = canonicalize(
    [{ role: 'user', content: [{ type: 'image', value: bytes }] }],
    images
  );
  bytes.fill(0);
  const [message] = await encodeImages(messages);
  assert.deepEqual(message.content, [{ type: 'image', value: pixelBase64 }]);
});

test('images need an expected input and a user message', () => {
  const image = { type: 'image', value: new Uint8Array(pixel) };
  assert.throws(
    () => canonicalize([{ role: 'user', content: [image] }]),
    rejectsWith('NotSupportedError')
  );
  for (const role of ['system', 'assistant']) {
    assert.throws(
      () => canonicalize([{ role, content: [image] }], images),
      rejectsWith('NotSupportedError')
    );
  }
});

test('an image value must be an image or its bytes', () => {
  for (const value of ['data:image/png;base64,AAAA', 1, null]) {
    assert.throws(
      () =>
        canonicalize(
          [{ role: 'user', content: [{ type: 'image', value }] }],
          images
        ),
      TypeError
    );
  }
});

test('audio is not supported', () => {
  const audio = { type: 'audio', value: new Uint8Array() };
  assert.throws(
    () =>
      canonicalize([{ role: 'user', content: [audio] }], new Set(['audio'])),
    rejectsWith('NotSupportedError')
  );
});
