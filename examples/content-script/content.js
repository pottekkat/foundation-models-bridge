import { LanguageModel, status } from 'foundation-models-bridge';

const article = document.querySelector('#mw-content-text');
const paragraph = article?.querySelector('p:not(.mw-empty-elt)');

async function summarize(output) {
  const session = await LanguageModel.create({
    initialPrompts: [
      { role: 'system', content: 'Sum up the text in one short sentence.' }
    ]
  });
  for await (const chunk of session.promptStreaming(paragraph.textContent)) {
    output.textContent += chunk;
  }
  session.destroy();
}

async function show(output) {
  output.replaceChildren();
  switch (await status()) {
    case 'connected':
      await summarize(output);
      break;
    case 'not-approved': {
      const button = document.createElement('button');
      button.textContent = 'Allow summaries';
      button.addEventListener('click', () =>
        chrome.runtime.sendMessage('request-access')
      );
      output.append(button);
      // The options page opens in another tab. Check again on coming back.
      const retry = () => {
        if (document.visibilityState !== 'visible') return;
        document.removeEventListener('visibilitychange', retry);
        show(output).catch(console.error);
      };
      document.addEventListener('visibilitychange', retry);
      break;
    }
    default:
      output.textContent = 'Foundation Models Bridge is unavailable.';
  }
}

if (paragraph) {
  const output = document.createElement('p');
  output.style.fontStyle = 'italic';
  article.prepend(output);
  show(output).catch(console.error);
}
