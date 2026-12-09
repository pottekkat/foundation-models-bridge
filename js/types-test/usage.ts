// Checked by `npm run typecheck`, never run. It uses the library as an
// extension would, so a broken declaration fails CI.
import {
  LanguageModel,
  LanguageModelToolError,
  LanguageModelToolSuccess,
  requestAccess,
  status,
  type Availability,
  type LanguageModelMessage,
  type LanguageModelPromptContent,
  type Status
} from 'foundation-models-bridge';
import { startRelay } from 'foundation-models-bridge/relay';

startRelay();

const availability: Availability = await LanguageModel.availability({
  expectedInputs: [{ type: 'text', languages: ['en'] }]
});
const current: Status = await status();
if (current === 'not-approved') requestAccess();

const initialPrompts: LanguageModelMessage[] = [
  { role: 'system', content: 'Answer in one sentence.' }
];
const controller = new AbortController();
const session = await LanguageModel.create({
  initialPrompts,
  samplingMode: 'most-predictable',
  signal: controller.signal,
  monitor(monitor) {
    monitor.addEventListener('downloadprogress', () => {});
  }
});

const reply: string = await session.prompt('Why is the sky blue?', {
  responseConstraint: { type: 'object', properties: {} },
  omitResponseConstraintInput: true
});
const pattern: string = await session.prompt('Yes or no?', {
  responseConstraint: /yes|no/
});
for await (const chunk of session.promptStreaming('Write a haiku.')) {
  const text: string = chunk;
}
await session.append([{ role: 'user', content: 'More context.' }]);
const usage: number = await session.measureContextUsage('Hello');
const left: number = session.contextWindow - session.contextUsage;
session.oncontextoverflow = () => {};
const copy: LanguageModel = await session.clone();
copy.destroy();

// @ts-expect-error The constructor is private, as in Chrome.
new LanguageModel();
// @ts-expect-error Roles are limited to system, user and assistant.
await session.prompt([{ role: 'tool', content: 'x' }]);

export { availability, reply, pattern, usage, left };

// The polyfill only has side effects.
await import('foundation-models-bridge/polyfill');

const viewer = await LanguageModel.create({
  expectedInputs: [{ type: 'text' }, { type: 'image' }]
});
const blob = new Blob([new Uint8Array([137, 80, 78, 71])], {
  type: 'image/png'
});
const described: string = await viewer.prompt([
  {
    role: 'user',
    content: [
      { type: 'text', value: 'Describe these.' },
      { type: 'image', value: blob },
      { type: 'image', value: new OffscreenCanvas(1, 1) }
    ]
  }
]);

const agent = await LanguageModel.create({
  tools: [
    {
      name: 'get_weather',
      description: 'Gets the weather in a city.',
      inputSchema: { type: 'object', properties: { city: { type: 'string' } } }
    }
  ],
  expectedInputs: [{ type: 'text' }, { type: 'tool-response' }],
  expectedOutputs: [{ type: 'text' }, { type: 'tool-call' }]
});
const steps = await agent.prompt('What is the weather in Paris?');
for (const step of steps) {
  if (step.type === 'tool-call') {
    const { callId, name } = step.value;
    const answer = await agent.prompt([
      {
        role: 'user',
        content: [
          {
            type: 'tool-response',
            value: new LanguageModelToolSuccess({
              callId,
              name,
              result: [{ type: 'object', value: { celsius: 22 } }]
            })
          },
          {
            type: 'tool-response',
            value: new LanguageModelToolError({
              callId,
              name,
              errorMessage: 'Down.'
            })
          }
        ]
      }
    ]);
    const first: LanguageModelPromptContent | undefined = answer[0];
  } else {
    const text: string = step.value;
  }
}
for await (const chunk of agent.promptStreaming('Again?')) {
  const piece: string | { type: 'tool-call' } = chunk;
}
const agentCopy: LanguageModel<LanguageModelPromptContent[]> =
  await agent.clone();
// @ts-expect-error A tool session's prompt resolves to a list.
const notText: string = await agent.prompt('Hi');
// A text session still resolves to a string.
const textCopy: LanguageModel = await (
  await LanguageModel.create({ expectedOutputs: [{ type: 'text' }] })
).clone();
