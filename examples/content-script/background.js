import { startRelay } from 'foundation-models-bridge/relay';

startRelay();

// A content script can't ask for access itself, so it opens the options page,
// which can.
chrome.runtime.onMessage.addListener((message) => {
  if (message === 'request-access') chrome.runtime.openOptionsPage();
});
