import { requestAccess, status } from 'foundation-models-bridge';

const message = document.querySelector('#message');
const allow = document.querySelector('#allow');

const messages = {
  connected: 'Summaries are on. Open a Wikipedia article to see one.',
  'not-approved': 'Foundation Models Bridge needs your permission.',
  'not-found': 'Install Foundation Models Bridge to see summaries.',
  unreachable: "Foundation Models Bridge isn't responding."
};

async function update() {
  const current = await status();
  message.textContent = messages[current];
  allow.hidden = current !== 'not-approved';
}

allow.addEventListener('click', requestAccess);
// The user approves in the app, then comes back to this page.
window.addEventListener('focus', () => update().catch(console.error));
update().catch(console.error);
