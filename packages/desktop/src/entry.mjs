// The app's entry. QA mode (SHIPLINE_QA_BROWSER=1, set by the QA runner) and the app are separate modules, imported
// dynamically so none of main.mjs's static imports (the server, the machine setup, the tray) run in QA mode.
if (process.env.SHIPLINE_QA_BROWSER === '1') await import('./qa-browser.mjs');
else await import('./main.mjs');
