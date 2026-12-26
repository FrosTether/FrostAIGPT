// Where Google sends people back after signing in. It hands the one-time code to the page that asked, and closes.
const answer = Object.fromEntries(new URLSearchParams(location.search));
history.replaceState(null, '', location.pathname);
new BroadcastChannel('google').postMessage({ code: answer.code, state: answer.state, error: answer.error });
setTimeout(() => window.close(), 300);
