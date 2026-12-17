// The update check: GitHub's latest release, a few seconds after launch and then daily. When it is a newer version AND has a .dmg,
// the page is told (desktop:update-available { version, url }) and shows a banner with a Download button. There is no auto-update:
// the build is unsigned, so the person downloads the new .dmg and replaces the app. The menu's "Check for Updates…" runs the
// same check now and always answers (a timed check that fails says nothing).
import { app, dialog } from 'electron';

const LATEST = 'https://api.github.com/repos/siddharth-Spark18/shipline/releases/latest';
const FIRST_CHECK_MS = 10_000;
const EVERY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;

// Dotted numbers only (3.1.0, 4.0.0-beta.1 compares by its 4.0.0 part and loses to the plain release).
function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(String(v).trim());
  return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: Boolean(m[4]) } : null;
}

export function isNewer(candidate, current) {
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a.n[i] !== b.n[i]) return a.n[i] > b.n[i];
  return b.pre && !a.pre;
}

/** { version, url } of a newer release that has a .dmg, null when up to date; throws when the check could not be made. */
export async function latestUpdate() {
  const res = await fetch(LATEST, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'shipline-desktop' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const release = await res.json();
  const tag = typeof release.tag_name === 'string' ? release.tag_name : '';
  if (!isNewer(tag, app.getVersion())) return null;
  const dmg = (release.assets ?? []).find(
    (a) => typeof a.name === 'string' && a.name.endsWith('.dmg') && a.browser_download_url,
  );
  return dmg ? { version: tag.replace(/^v/, ''), url: dmg.browser_download_url } : null;
}

export function startUpdateChecks(onAvailable) {
  const run = async () => {
    try {
      const update = await latestUpdate();
      if (update) onAvailable(update);
    } catch {
      // A timed check that fails is silent.
    }
  };
  setTimeout(() => {
    void run();
    setInterval(() => void run(), EVERY_MS).unref();
  }, FIRST_CHECK_MS).unref();
}

/** The menu item: checks now, says what it found. `parent` is the window the message box hangs from. */
export async function checkForUpdate({ parent }) {
  const box = (options) =>
    parent && !parent.isDestroyed()
      ? dialog.showMessageBox(parent, options)
      : dialog.showMessageBox(options);
  try {
    const update = await latestUpdate();
    if (!update) {
      await box({
        type: 'info',
        message: 'Shipline is up to date.',
        detail: `Version ${app.getVersion()}.`,
      });
      return null;
    }
    const answer = await box({
      type: 'info',
      buttons: ['Download', 'Not now'],
      defaultId: 0,
      cancelId: 1,
      message: `Shipline ${update.version} is available.`,
      detail: 'Download the new .dmg, then drag Shipline to Applications to replace this version.',
    });
    return answer.response === 0 ? update : null;
  } catch (e) {
    await box({
      type: 'warning',
      message: "Couldn't check for updates.",
      detail: (e && e.message) || String(e),
    });
    return null;
  }
}
