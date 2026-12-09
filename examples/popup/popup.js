import { LanguageModel, requestAccess, status } from 'foundation-models-bridge';

const message = document.querySelector('#message');
const allow = document.querySelector('#allow');
const form = document.querySelector('form');
const send = form.querySelector('button');
const output = document.querySelector('output');

let session;

function show(text) {
  message.textContent = text;
  message.hidden = false;
}

allow.addEventListener('click', requestAccess);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  output.textContent = '';
  send.disabled = true;
  try {
    session ??= await LanguageModel.create();
    const prompt = form.elements.prompt.value;
    for await (const chunk of session.promptStreaming(prompt)) {
      output.textContent += chunk;
    }
  } catch (error) {
    output.textContent = error.message;
  } finally {
    send.disabled = false;
  }
});

switch (await status()) {
  case 'not-found':
    show('Install Foundation Models Bridge to use this extension.');
    break;
  case 'not-approved':
    show('Foundation Models Bridge needs your permission.');
    allow.hidden = false;
    break;
  case 'unreachable':
    show("Foundation Models Bridge isn't responding.");
    break;
  case 'connected':
    if ((await LanguageModel.availability()) === 'unavailable') {
      show("Apple Intelligence isn't available on this Mac.");
    } else {
      form.hidden = false;
    }
}
