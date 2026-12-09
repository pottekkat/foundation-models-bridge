import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  LanguageModel,
  LanguageModelToolCall,
  LanguageModelToolError,
  LanguageModelToolSuccess,
  status
} from '../src/index.js';
import { connection } from '../src/connection.js';
import { FakeHost, installChrome, settle } from './fake-chrome.js';

let host;

beforeEach(async () => {
  // The connection keeps an idle port open, so close the last test's.
  host?.exit();
  await settle();
  host = new FakeHost();
  installChrome(host);
});

const named = (name) => (error) => error.name === name;

async function read(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

test('availability comes from the host', async () => {
  host.availability = 'downloading';
  assert.equal(await LanguageModel.availability(), 'downloading');
});

test('an app that is missing or has not approved the extension is unavailable', async () => {
  host.failure = 'Specified native messaging host not found.';
  assert.equal(await LanguageModel.availability(), 'unavailable');
  assert.equal(await status(), 'not-found');

  host.failure = 'Access to the specified native messaging host is forbidden.';
  assert.equal(await LanguageModel.availability(), 'unavailable');
  assert.equal(await status(), 'not-approved');
});

test('a host that fails to start is unavailable, and status says why', async () => {
  host.failure = 'Native host has exited.';
  assert.equal(await LanguageModel.availability(), 'unavailable');
  assert.equal(await status(), 'unreachable');
});

test('a prompt that fits takes one request to the host', async () => {
  const model = await LanguageModel.create();
  host.received = [];
  assert.equal(await model.prompt('Hi'), 'echo: Hi');
  assert.deepEqual(
    host.received.map(({ cmd }) => cmd),
    ['generate']
  );
});

test('requests close together share one host process', async () => {
  const model = await LanguageModel.create({
    initialPrompts: [{ role: 'system', content: 'Be brief.' }]
  });
  await model.prompt('Hi');
  assert.equal(host.ports.length, 1);
});

test('status reports a working connection', async () => {
  assert.equal(await status(), 'connected');
});

test('create reports progress, then resolves', async () => {
  const loaded = [];
  const model = await LanguageModel.create({
    monitor(monitor) {
      monitor.addEventListener('downloadprogress', (event) =>
        loaded.push(event.loaded)
      );
    }
  });
  assert.deepEqual(loaded, [0, 1]);
  assert.equal(model.contextWindow, 4096);
  assert.equal(model.contextUsage, 0);
  assert.equal(model.samplingMode, 'balanced');
});

test('create rejects when the monitor throws or the signal is aborted', async () => {
  const error = new Error('monitor');
  await assert.rejects(
    LanguageModel.create({
      monitor() {
        throw error;
      }
    }),
    error
  );
  const reason = new Error('reason');
  await assert.rejects(
    LanguageModel.create({ signal: AbortSignal.abort(reason) }),
    reason
  );
  assert.equal(host.received.length, 0);
});

test('create rejects when the model is unavailable', async () => {
  host.availability = 'unavailable';
  await assert.rejects(LanguageModel.create(), named('NotSupportedError'));
});

test('the LanguageModel constructor is not public', () => {
  assert.throws(() => new LanguageModel(), TypeError);
});

test('initial prompts count toward the context', async () => {
  const model = await LanguageModel.create({
    initialPrompts: [{ role: 'system', content: 'Be brief.' }]
  });
  assert.equal(model.contextUsage, 9);

  host.contextWindow = 5;
  await assert.rejects(
    LanguageModel.create({
      initialPrompts: [{ role: 'system', content: 'Be brief.' }]
    }),
    (error) =>
      error.name === 'QuotaExceededError' &&
      error.requested === 9 &&
      error.quota === 5
  );
});

test('prompt sends the whole conversation and remembers the reply', async () => {
  const model = await LanguageModel.create({
    samplingMode: 'most-predictable',
    initialPrompts: [{ role: 'system', content: 'Be brief.' }]
  });
  assert.equal(await model.prompt('Hi'), 'echo: Hi');
  assert.equal(await model.prompt('Again'), 'echo: Again');

  const [, second] = host.commands('generate');
  assert.equal(second.samplingMode, 'most-predictable');
  assert.deepEqual(second.messages, [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'echo: Hi' },
    { role: 'user', content: 'Again' }
  ]);
  assert.equal(
    model.contextUsage,
    'Be brief.Hiecho: HiAgainecho: Again'.length
  );
  await assert.rejects(
    model.prompt([{ role: 'system', content: 'Late.' }]),
    TypeError
  );
});

test('prompt sends the response constraint as JSON Schema text', async () => {
  const model = await LanguageModel.create();
  await model.prompt('Hi', {
    responseConstraint: { type: 'string' },
    omitResponseConstraintInput: true
  });
  const [generate] = host.commands('generate');
  assert.equal(generate.schema, '{"type":"string"}');
  assert.equal(generate.omitSchemaInput, true);
});

test('promptStreaming yields chunks and remembers the reply', async () => {
  const model = await LanguageModel.create();
  assert.deepEqual(await read(model.promptStreaming('Hi there')), [
    'echo: ',
    'Hi ',
    'there'
  ]);
  assert.equal(model.contextUsage, 'Hi thereecho: Hi there'.length);
});

test('cancelling a stream stops generation without an error', async () => {
  const model = await LanguageModel.create();
  host.paused = true;
  const stream = model.promptStreaming('Hi');
  await settle();
  await stream.cancel();
  await settle();
  const [generate] = host.commands('generate');
  assert.equal(host.aborted, generate.id);
  assert.equal(model.contextUsage, 0);
});

test('aborting a prompt rejects with the reason and forgets the input', async () => {
  const model = await LanguageModel.create();
  host.paused = true;
  const controller = new AbortController();
  const reply = model.prompt('Hi', { signal: controller.signal });
  await settle();
  const reason = new Error('stop');
  controller.abort(reason);
  await assert.rejects(reply, reason);
  host.paused = false;
  assert.equal(await model.prompt('Again'), 'echo: Again');
  assert.equal(host.commands('generate').at(-1).messages.length, 1);
});

test('operations run in order, and an aborted one never reaches the host', async () => {
  const model = await LanguageModel.create();
  host.paused = true;
  const first = model.prompt('One');
  const controller = new AbortController();
  const second = model.prompt('Two', { signal: controller.signal });
  const third = model.prompt('Three');
  await settle();
  assert.equal(host.commands('generate').length, 1);

  controller.abort();
  await assert.rejects(second, named('AbortError'));
  host.paused = false;
  host.release();
  assert.equal(await first, 'echo: One');
  assert.equal(await third, 'echo: Three');
  assert.deepEqual(
    host.commands('generate').map(({ messages }) => messages.at(-1).content),
    ['One', 'Three']
  );
});

test('destroy rejects pending and later operations', async () => {
  const model = await LanguageModel.create();
  host.paused = true;
  const reply = model.prompt('Hi');
  const stream = model.promptStreaming('Hi');
  await settle();
  model.destroy();
  await assert.rejects(reply, named('AbortError'));
  await assert.rejects(read(stream), named('AbortError'));
  await assert.rejects(model.prompt('Again'), named('AbortError'));
  await assert.rejects(model.append('Again'), named('AbortError'));
  assert.throws(() => model.promptStreaming('Again'), named('AbortError'));
  host.release();
});

test('the create signal destroys the session later', async () => {
  const controller = new AbortController();
  const model = await LanguageModel.create({ signal: controller.signal });
  const reason = new Error('done');
  controller.abort(reason);
  await assert.rejects(model.prompt('Hi'), reason);
});

test('append adds to the conversation', async () => {
  const model = await LanguageModel.create();
  await model.append([{ role: 'user', content: 'Hello' }]);
  assert.equal(model.contextUsage, 5);
  await model.prompt('Hi');
  assert.deepEqual(host.commands('generate')[0].messages, [
    { role: 'user', content: 'Hello' },
    { role: 'user', content: 'Hi' }
  ]);
});

test('overflow removes the oldest turns and fires contextoverflow', async () => {
  host.contextWindow = 22;
  const model = await LanguageModel.create({
    initialPrompts: [{ role: 'system', content: 'Short.' }]
  });
  const events = [];
  model.oncontextoverflow = (event) => events.push(event.type);
  model.addEventListener('contextoverflow', (event) =>
    events.push(event.constructor.name)
  );
  model.onquotaoverflow = (event) => events.push(event.type);
  await model.append('aaaa');
  await model.append('bbbb');
  await model.append('cccc');
  assert.deepEqual(events, []);

  host.paused = true;
  const reply = model.prompt('dddddddddd');
  await settle();
  // Short.cccc and the input fit in 22, but not Short.bbbbcccc and the input.
  assert.deepEqual(events, ['contextoverflow', 'Event', 'quotaoverflow']);
  assert.equal(model.contextUsage, 'Short.cccc'.length);
  host.paused = false;
  host.release();
  assert.equal(await reply, 'echo: dddddddddd');
  assert.deepEqual(
    host
      .commands('generate')
      .at(-1)
      .messages.map(({ content }) => content),
    ['Short.', 'cccc', 'dddddddddd']
  );
  assert.equal(
    model.contextUsage,
    'Short.ccccddddddddddecho: dddddddddd'.length
  );

  // The prompt and its reply leave together.
  await model.append('eeee');
  assert.equal(model.contextUsage, 'Short.eeee'.length);
});

test('overflow removes one prompt and its replies at a time', async () => {
  host.contextWindow = 20;
  const model = await LanguageModel.create();
  await model.append([
    { role: 'assistant', content: 'zz' },
    { role: 'user', content: 'aaaa' },
    { role: 'assistant', content: 'bbbb' },
    { role: 'user', content: 'c' },
    { role: 'assistant', content: 'd' }
  ]);
  await model.prompt('eeeeeeeeeeee');
  // The leading reply and the aaaa/bbbb pair go; c and d still fit.
  assert.deepEqual(
    host
      .commands('generate')
      .at(-1)
      .messages.map(({ content }) => content),
    ['c', 'd', 'eeeeeeeeeeee']
  );
});

test('overflow removes as few turns as it can, counting with the host', async () => {
  host.contextWindow = 100;
  const model = await LanguageModel.create();
  for (let turn = 0; turn < 20; turn++) await model.append('xxxxx');
  host.received = [];
  await model.append('y'.repeat(12));
  // 20 turns of 5 and 12 more need 112, so 3 turns go.
  assert.equal(model.contextUsage, 17 * 5 + 12);
  // One count that overflows, one without every turn, a few to find how many
  // to remove, and one for what's left.
  assert.ok(host.commands('countTokens').length <= 10);
});

test('overflow rejects and removes nothing when the input alone is too long', async () => {
  host.contextWindow = 20;
  const model = await LanguageModel.create({
    initialPrompts: [{ role: 'system', content: 'Short.' }]
  });
  let fired = false;
  model.oncontextoverflow = () => (fired = true);
  await model.append('aaaa');
  await assert.rejects(
    model.prompt('b'.repeat(15)),
    (error) =>
      error.name === 'QuotaExceededError' &&
      error.requested === 21 &&
      error.quota === 20
  );
  assert.equal(fired, false);
  assert.equal(model.contextUsage, 10);
  await model.prompt('c');
  assert.deepEqual(
    host
      .commands('generate')
      .at(-1)
      .messages.map(({ content }) => content),
    ['Short.', 'aaaa', 'c']
  );
});

test('overflow counts the response constraint unless it is omitted', async () => {
  host.contextWindow = 20;
  const model = await LanguageModel.create();
  await model.append('aaaaaaaaaa');
  const responseConstraint = /\d{5}/;
  host.response = '12345';
  await model.prompt('b', {
    responseConstraint,
    omitResponseConstraintInput: true
  });
  assert.equal(model.contextUsage, 16);
  let fired = false;
  model.oncontextoverflow = () => (fired = true);
  await model.prompt('c', { responseConstraint });
  assert.equal(fired, true);
});

test('aborting does not bring back the turns that overflow removed', async () => {
  host.contextWindow = 10;
  const model = await LanguageModel.create();
  await model.append('aaaaaa');
  host.paused = true;
  const controller = new AbortController();
  const reply = model.prompt('bbbbbb', { signal: controller.signal });
  await settle();
  controller.abort();
  await assert.rejects(reply, named('AbortError'));
  assert.equal(model.contextUsage, 0);
  host.paused = false;
  await model.prompt('c');
  assert.equal(host.commands('generate').at(-1).messages.length, 1);
});

test('overflow keeps a system message that started the conversation', async () => {
  host.contextWindow = 20;
  const model = await LanguageModel.create();
  await model.append([
    { role: 'system', content: 'Short.' },
    { role: 'user', content: 'aaaaa' }
  ]);
  await model.append('b'.repeat(10));
  assert.equal(model.contextUsage, 16);
  await assert.rejects(
    model.append([{ role: 'system', content: 'Late.' }]),
    TypeError
  );
});

test('measureContextUsage counts the input and the constraint', async () => {
  const model = await LanguageModel.create();
  assert.equal(await model.measureContextUsage('Hi'), 2);
  assert.equal(
    await model.measureContextUsage('Hi', {
      responseConstraint: { type: 'string' }
    }),
    2 + '{"type":"string"}'.length
  );
  await assert.rejects(
    model.measureContextUsage('Hi', { omitResponseConstraintInput: true }),
    TypeError
  );
});

test('a clone copies the conversation and outlives its parent', async () => {
  const model = await LanguageModel.create();
  await model.prompt('Hi');
  const clone = await model.clone();
  model.destroy();
  assert.equal(clone.contextUsage, model.contextUsage);
  await clone.prompt('Again');
  assert.equal(host.commands('generate').at(-1).messages.length, 3);
});

test('the port closes when idle and reopens after the host exits', async (t) => {
  connection.idleTimeout = 0;
  t.after(() => (connection.idleTimeout = 5000));
  const model = await LanguageModel.create();
  await settle();
  assert.equal(host.openPorts, 0);

  host.paused = true;
  const reply = model.prompt('Hi');
  await settle();
  host.exit();
  await assert.rejects(reply, named('UnknownError'));

  host.paused = false;
  assert.equal(await model.prompt('Again'), 'echo: Again');
});

test('content scripts learn through the relay why the host disconnected', async () => {
  installChrome(host, { contentScript: true });
  chrome.runtime.onConnect.addListener((port) => {
    port.postMessage({
      type: 'disconnect',
      error: 'Access to the specified native messaging host is forbidden.'
    });
    port.disconnect();
  });
  assert.equal(await status(), 'not-approved');
});

test('a connection that fails to open rejects, and the next one works', async (t) => {
  connection.idleTimeout = 0;
  t.after(() => (connection.idleTimeout = 5000));
  host.throws = true;
  await assert.rejects(LanguageModel.create(), named('UnknownError'));
  host.throws = false;
  await LanguageModel.create();
  await settle();
  assert.equal(host.openPorts, 0);
});

test('an abort that arrives with the reply wins, and nothing is committed', async () => {
  const model = await LanguageModel.create();
  host.paused = true;
  const controller = new AbortController();
  const reply = model.prompt('Hi', { signal: controller.signal });
  await settle();
  host.ports.at(-1).peer.onMessage.addListener((message) => {
    if (message.type === 'result') controller.abort();
  });
  host.release();
  await assert.rejects(reply, named('AbortError'));
  assert.equal(model.contextUsage, 0);
});

test('a prompt is read when it is called, not when it runs', async () => {
  const options = { samplingMode: 'creative' };
  const creating = LanguageModel.create(options);
  options.samplingMode = 'most-predictable';
  const model = await creating;
  assert.equal(model.samplingMode, 'creative');

  host.paused = true;
  const first = model.prompt('One');
  const messages = [{ role: 'user', content: 'Two' }];
  const second = model.prompt(messages);
  messages[0].content = 'Changed';
  host.paused = false;
  host.release();
  await first;
  assert.equal(await second, 'echo: Two');
});

test('aborting a clone rejects it', async () => {
  const model = await LanguageModel.create();
  const controller = new AbortController();
  const cloning = model.clone({ signal: controller.signal });
  const reason = new Error('stop');
  controller.abort(reason);
  await assert.rejects(cloning, reason);
});

test('an abort from a progress handler rejects create', async () => {
  const controller = new AbortController();
  const reason = new Error('stop');
  await assert.rejects(
    LanguageModel.create({
      signal: controller.signal,
      monitor(monitor) {
        monitor.ondownloadprogress = (event) => {
          if (event.loaded === 1)
            queueMicrotask(() => controller.abort(reason));
        };
      }
    }),
    reason
  );
});

test('the response constraint is checked even when it is omitted', async () => {
  const model = await LanguageModel.create();
  await assert.rejects(
    model.measureContextUsage('Hi', {
      responseConstraint: 'x',
      omitResponseConstraintInput: true
    }),
    TypeError
  );
  await assert.rejects(
    model.prompt('Hi', { omitResponseConstraintInput: true }),
    TypeError
  );
  assert.throws(
    () => model.promptStreaming('Hi', { responseConstraint: 'text' }),
    TypeError
  );
});

test('raw sampling values reach the host, and a clone keeps them', async () => {
  const model = await LanguageModel.create({ topK: 200, temperature: 0.5 });
  assert.equal(model.samplingMode, null);
  assert.equal(model.topK, 128);
  assert.equal(model.temperature, 0.5);
  const clone = await model.clone();
  assert.equal(clone.samplingMode, null);
  assert.equal(clone.topK, 128);
  assert.equal(clone.temperature, 0.5);
  await clone.prompt('Hi');
  const [generate] = host.commands('generate');
  assert.equal(generate.samplingMode, undefined);
  assert.equal(generate.topK, 128);
  assert.equal(generate.temperature, 0.5);

  await assert.rejects(LanguageModel.create({ topK: 0 }), RangeError);
  const preset = await LanguageModel.create({
    samplingMode: 'creative',
    temperature: -1
  });
  assert.equal(preset.samplingMode, 'creative');
  assert.equal(preset.topK, 40);
});

test('params reports the raw sampling limits, or null without a model', async () => {
  assert.deepEqual(await LanguageModel.params(), {
    defaultTopK: 40,
    maxTopK: 128,
    defaultTemperature: 1,
    maxTemperature: 2
  });
  host.availability = 'unavailable';
  assert.equal(await LanguageModel.params(), null);
});

test('a RegExp constraint returns the plain matching text', async () => {
  const model = await LanguageModel.create();
  host.response = 'no';
  const responseConstraint = /^(yes|no)$/;
  assert.equal(await model.prompt('Well?', { responseConstraint }), 'no');
  const [generate] = host.commands('generate');
  assert.equal(generate.pattern, '(yes|no)');
  assert.equal(generate.schema, undefined);

  assert.deepEqual(
    await read(model.promptStreaming('Again?', { responseConstraint })),
    ['no']
  );
  assert.equal(host.commands('generate')[1].stream, false);
});

test('an abort as the RegExp reply arrives shows none of it', async () => {
  const model = await LanguageModel.create();
  host.response = 'yes';
  host.paused = true;
  const controller = new AbortController();
  const stream = model.promptStreaming('Well?', {
    responseConstraint: /yes|no/,
    signal: controller.signal
  });
  await settle();
  // Runs right after the library resolves the request, before its next step.
  host.ports.at(-1).peer.onMessage.addListener((message) => {
    if (message.type === 'result') controller.abort();
  });
  host.paused = false;
  host.release();
  const chunks = [];
  await assert.rejects(async () => {
    for await (const chunk of stream) chunks.push(chunk);
  }, named('AbortError'));
  assert.deepEqual(chunks, []);
  assert.equal(model.contextUsage, 0);
});

test('a reply that does not match the RegExp is a SyntaxError', async () => {
  const model = await LanguageModel.create();
  host.response = 'maybe';
  await assert.rejects(
    model.prompt('Well?', { responseConstraint: /^(yes|no)$/ }),
    named('SyntaxError')
  );
  await assert.rejects(
    read(model.promptStreaming('Well?', { responseConstraint: /yes/ })),
    named('SyntaxError')
  );
  assert.equal(model.contextUsage, 0);
});

test('measureContextUsage counts a RegExp unless it is omitted', async () => {
  const model = await LanguageModel.create();
  const responseConstraint = /^\d{3}$/;
  assert.equal(
    await model.measureContextUsage('Hi', { responseConstraint }),
    2 + '\\d{3}'.length
  );
  assert.equal(
    await model.measureContextUsage('Hi', {
      responseConstraint,
      omitResponseConstraintInput: true
    }),
    2
  );
});

test('oncontextoverflow and onquotaoverflow take a function or null', async () => {
  const model = await LanguageModel.create();
  const handler = () => {};
  for (const name of ['oncontextoverflow', 'onquotaoverflow']) {
    model[name] = handler;
    assert.equal(model[name], handler);
    model[name] = 'not a function';
    assert.equal(model[name], null);
  }
});

test('the deprecated extension names match the new ones', async () => {
  host.contextWindow = 50;
  const model = await LanguageModel.create();
  await model.append('Hello');
  assert.equal(model.inputUsage, model.contextUsage);
  assert.equal(model.inputQuota, 50);
  assert.equal(
    await model.measureInputUsage('Hi', {
      responseConstraint: /yes|no/
    }),
    await model.measureContextUsage('Hi', { responseConstraint: /yes|no/ })
  );
  await assert.rejects(
    model.measureInputUsage('Hi', { responseConstraint: 'x' }),
    TypeError
  );
});

test('a reply that runs out of room rejects, and removes nothing', async () => {
  host.contextWindow = 30;
  const model = await LanguageModel.create();
  await model.append('aaaa');
  let fired = false;
  model.oncontextoverflow = () => (fired = true);
  host.overflowsReply = true;
  host.received = [];
  await assert.rejects(model.prompt('Hi'), named('QuotaExceededError'));
  // The input fits, so the bridge counted it once and didn't ask again.
  assert.deepEqual(
    host.received.map(({ cmd }) => cmd),
    ['generate', 'countTokens']
  );
  assert.equal(fired, false);
  assert.equal(model.contextUsage, 4);
});

test('a streamed reply that runs out of room is never asked for twice', async () => {
  host.contextWindow = 30;
  const model = await LanguageModel.create();
  host.overflowsReply = true;
  host.response = 'one two';
  const chunks = [];
  await assert.rejects(async () => {
    for await (const chunk of model.promptStreaming('Hi')) chunks.push(chunk);
  }, named('QuotaExceededError'));
  assert.deepEqual(chunks, ['one ', 'two']);
  assert.equal(host.commands('generate').length, 1);
  assert.equal(host.commands('countTokens').length, 0);
});

test('a session that expects images sends them as base64', async () => {
  const image = { type: 'image', value: new Uint8Array([1, 2, 3]) };
  const model = await LanguageModel.create({
    expectedInputs: [{ type: 'text' }, { type: 'image' }],
    initialPrompts: [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: [{ type: 'text', value: 'First: ' }, image] },
      { role: 'assistant', content: 'Seen.' }
    ]
  });
  assert.deepEqual(host.commands('availability').at(-1).options, {
    expectedInputs: [{ type: 'text' }, { type: 'image' }]
  });
  assert.equal(
    await model.prompt([
      { role: 'user', content: [image, { type: 'text', value: 'And?' }] }
    ]),
    'echo: [image]And?'
  );
  const [request] = host.commands('generate');
  assert.deepEqual(request.messages, [
    { role: 'system', content: 'Be brief.' },
    {
      role: 'user',
      content: [
        { type: 'text', value: 'First: ' },
        { type: 'image', value: 'AQID' }
      ]
    },
    { role: 'assistant', content: 'Seen.' },
    {
      role: 'user',
      content: [
        { type: 'image', value: 'AQID' },
        { type: 'text', value: 'And?' }
      ]
    }
  ]);

  const clone = await model.clone();
  await clone.append([{ role: 'user', content: [image] }]);
  assert.equal(
    (await clone.measureContextUsage([{ role: 'user', content: [image] }])) > 0,
    true
  );
});

test('an image without an expected image input never reaches the host', async () => {
  const model = await LanguageModel.create();
  host.received = [];
  const image = { type: 'image', value: new Uint8Array([1]) };
  await assert.rejects(
    model.prompt([{ role: 'user', content: [image] }]),
    named('NotSupportedError')
  );
  assert.throws(
    () => model.promptStreaming([{ role: 'user', content: [image] }]),
    named('NotSupportedError')
  );
  await assert.rejects(
    LanguageModel.create({
      initialPrompts: [{ role: 'user', content: [image] }]
    }),
    named('NotSupportedError')
  );
  assert.deepEqual(host.commands('generate'), []);
});

test('an image that fails to read rejects the prompt', async () => {
  const model = await LanguageModel.create({
    expectedInputs: [{ type: 'image' }]
  });
  const broken = new Blob([]);
  broken.arrayBuffer = () =>
    Promise.reject(new DOMException('Gone.', 'NotReadableError'));
  await assert.rejects(
    model.prompt([
      { role: 'user', content: [{ type: 'image', value: broken }] }
    ]),
    named('NotReadableError')
  );
  assert.equal(await model.prompt('Hi'), 'echo: Hi');
});

const weather = {
  name: 'get_weather',
  description: 'Gets the weather in a city.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } }
};
const toolSession = (options = {}) =>
  LanguageModel.create({
    tools: [weather],
    expectedInputs: [{ type: 'text' }, { type: 'tool-response' }],
    expectedOutputs: [{ type: 'text' }, { type: 'tool-call' }],
    ...options
  });
const parisCall = {
  callId: 'c1',
  name: 'get_weather',
  arguments: '{"city":"Paris"}'
};

test('tools reach the host as JSON Schema text and count toward the context', async () => {
  const session = await toolSession();
  const [count] = host.commands('countTokens');
  assert.deepEqual(count.tools, [
    { ...weather, inputSchema: JSON.stringify(weather.inputSchema) }
  ]);
  assert.ok(session.contextUsage > 0);
  await session.prompt('Hi');
  assert.deepEqual(host.commands('generate')[0].tools, count.tools);
  assert.ok((await session.measureContextUsage('Hi')) > 2);
  // A session without tools sends none.
  const plain = await LanguageModel.create();
  host.received = [];
  await plain.prompt('Hi');
  assert.equal('tools' in host.commands('generate')[0], false);
});

test('a prompt resolves to tool calls, then continues with the responses', async () => {
  const session = await toolSession();
  host.response = '';
  host.toolCalls = [parisCall];
  const result = await session.prompt('Weather in Paris?');
  assert.equal(result.length, 1);
  const [{ type, value: call }] = result;
  assert.equal(type, 'tool-call');
  assert.ok(call instanceof LanguageModelToolCall);
  assert.deepEqual(
    [call.callId, call.name, call.arguments],
    ['c1', 'get_weather', { city: 'Paris' }]
  );

  host.toolCalls = undefined;
  host.response = 'Sunny.';
  host.received = [];
  const answer = await session.prompt([
    {
      role: 'user',
      content: [
        {
          type: 'tool-response',
          value: new LanguageModelToolSuccess({
            callId: call.callId,
            name: call.name,
            result: [{ type: 'object', value: { sky: 'clear' } }]
          })
        }
      ]
    }
  ]);
  assert.deepEqual(answer, [{ type: 'text', value: 'Sunny.' }]);
  const { messages } = host.commands('generate')[0];
  assert.deepEqual(messages.slice(-3), [
    { role: 'user', content: 'Weather in Paris?' },
    { role: 'assistant', content: [{ type: 'tool-call', value: parisCall }] },
    {
      role: 'user',
      content: [
        {
          type: 'tool-response',
          value: {
            callId: 'c1',
            name: 'get_weather',
            result: [{ type: 'object', value: '{"sky":"clear"}' }]
          }
        }
      ]
    }
  ]);
});

test('text before a tool call comes first, and streams before the call', async () => {
  const session = await toolSession();
  host.response = 'Let me check. ';
  host.toolCalls = [parisCall, { ...parisCall, callId: 'c2' }];
  const chunks = await read(session.promptStreaming('Weather?'));
  assert.deepEqual(chunks.slice(0, 2), ['Let ', 'me ']);
  assert.equal(typeof chunks[2], 'string');
  assert.deepEqual(
    chunks.slice(3).map(({ type, value }) => [type, value.callId]),
    [
      ['tool-call', 'c1'],
      ['tool-call', 'c2']
    ]
  );
  const result = await session.prompt('Again?');
  assert.deepEqual(result[0], { type: 'text', value: 'Let me check. ' });
  assert.equal(result.length, 3);
});

test('with a tool-call output, a plain reply is still a list', async () => {
  const session = await toolSession();
  assert.deepEqual(await session.prompt('Hi'), [
    { type: 'text', value: 'echo: Hi' }
  ]);
  host.response = '';
  assert.deepEqual(await session.prompt('Hi'), [{ type: 'text', value: '' }]);
});

test('a RegExp constraint does not apply to a reply that ends in tool calls', async () => {
  const session = await toolSession();
  host.response = '';
  host.toolCalls = [parisCall];
  const [{ type }] = await session.prompt('Weather?', {
    responseConstraint: /yes|no/
  });
  assert.equal(type, 'tool-call');
});

test('a failed tool reaches the host as its error message', async () => {
  const session = await toolSession();
  host.received = [];
  await session.prompt([
    {
      role: 'user',
      content: [
        {
          type: 'tool-response',
          value: new LanguageModelToolError({
            callId: 'c1',
            name: 'get_weather',
            errorMessage: 'The service is down.'
          })
        }
      ]
    }
  ]);
  assert.deepEqual(host.commands('generate')[0].messages.at(-1).content, [
    {
      type: 'tool-response',
      value: {
        callId: 'c1',
        name: 'get_weather',
        errorMessage: 'The service is down.'
      }
    }
  ]);
});

test('overflow removes tool responses with the calls they answer', async () => {
  const session = await toolSession();
  host.response = '';
  host.toolCalls = [parisCall];
  await session.prompt('Weather in Paris?');
  host.toolCalls = undefined;
  host.response = 'Sunny.';
  await session.prompt([
    {
      role: 'user',
      content: [
        {
          type: 'tool-response',
          value: new LanguageModelToolSuccess({
            callId: 'c1',
            name: 'get_weather',
            result: [{ type: 'text', value: 'Sunny' }]
          })
        }
      ]
    }
  ]);
  host.contextWindow = session.contextWindow;
  const room = session.contextWindow - session.contextUsage;
  let overflowed = false;
  session.oncontextoverflow = () => (overflowed = true);
  host.received = [];
  await session.prompt('x'.repeat(room + 1));
  assert.ok(overflowed);
  const { messages } = host.commands('generate').at(-1);
  // The whole exchange went: no response is left without its call.
  assert.deepEqual(
    messages.map(({ role }) => role),
    ['user']
  );
});

test('the tool classes and their content need a session that expects them', async () => {
  const session = await LanguageModel.create();
  const call = new LanguageModelToolCall({ callId: '1', name: 'f' });
  await assert.rejects(
    session.prompt([
      { role: 'assistant', content: [{ type: 'tool-call', value: call }] },
      { role: 'user', content: 'Go on.' }
    ]),
    named('NotSupportedError')
  );
  await assert.rejects(LanguageModel.create({ tools: [weather] }), TypeError);
  await assert.rejects(
    LanguageModel.availability({
      tools: [weather, weather],
      expectedOutputs: [{ type: 'tool-call' }]
    }),
    TypeError
  );
});

test('a clone keeps the tools', async () => {
  const session = await toolSession();
  const clone = await session.clone();
  host.received = [];
  await clone.prompt('Hi');
  assert.equal(host.commands('generate')[0].tools.length, 1);
});

test('appending only a system message keeps it as the first message', async () => {
  const session = await LanguageModel.create();
  await session.append([{ role: 'system', content: 'Be brief.' }]);
  host.received = [];
  await session.prompt('Hi');
  assert.deepEqual(host.commands('generate')[0].messages, [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hi' }
  ]);
});
