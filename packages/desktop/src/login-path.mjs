// A macOS GUI app starts with a minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin), so `claude`, `git` and `gh` (Homebrew, the native
// Claude Code installer) would not be found. This asks the user's login shell for its PATH, like Terminal would have it.
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const MARK = '__SHIPLINE_PATH__';

// The current PATH plus the places these tools usually live, each once.
export function fallbackPath(current = process.env.PATH || '', home = os.homedir()) {
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local', 'bin')];
  return [...new Set([...current.split(path.delimiter), ...extra].filter(Boolean))].join(
    path.delimiter,
  );
}

// The PATH of `$SHELL -ilc` (an interactive login shell, so .zprofile and .zshrc ran), read between markers because such a shell
// may print other things. Within `timeoutMs` (5 s); on any failure the fallback.
export function loginPath({ shell = process.env.SHELL || '/bin/zsh', timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      shell,
      ['-ilc', `printf '%s' "${MARK}$PATH${MARK}"`],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err && !stdout) return resolve(fallbackPath());
        const m = new RegExp(`${MARK}(.*?)${MARK}`, 's').exec(String(stdout));
        resolve(m && m[1].trim() ? fallbackPath(m[1].trim()) : fallbackPath());
      },
    );
  });
}
