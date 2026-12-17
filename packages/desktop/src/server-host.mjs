// The entry of the utility process that runs the Shipline UI server (the same `startServer` the CLI's `shipline ui` uses), so a
// server crash or process.exit does not take the app down. It tells the app its URL, or why it could not start, and closes
// the server when the app asks (which stops every chat it started).
import { startServer } from '@forgeyard/shipline/src/ui/server.mjs';

const parent = process.parentPort;
const port = Number(process.env.SHIPLINE_DESKTOP_PORT) || 0;

try {
  // desktop: true adds the accounts routes (sign-ins, installs) and the git-init route. dir: false is "no start folder": the app opens folders itself, so nothing is resolved from this process's cwd (a
  // Finder-launched app runs in /).
  const server = await startServer({ dir: false, open: false, port, desktop: true });
  parent.on('message', (e) => {
    if (e && e.data && e.data.type === 'close') void server.close();
  });
  parent.postMessage({ type: 'ready', url: server.url, port: server.port });
} catch (e) {
  parent.postMessage({ type: 'error', error: (e && e.message) || String(e) });
  process.exit(1);
}
