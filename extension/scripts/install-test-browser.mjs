// The extension's prepare script. It adds the browser that test/browserchannels.mjs launches first.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RETRY = 'npm --prefix extension exec -- playwright-core install chromium-headless-shell';

// Playwright's `install` command ignores PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD, so this reads it.
const enabled = (value) => Boolean(value) && value !== 'false' && value !== '0';

export function installTestBrowser({
  env = process.env,
  resolvePackage = createRequire(import.meta.url).resolve,
  spawn = spawnSync,
  log = (text) => process.stderr.write(text),
} = {}) {
  if (enabled(env.CI) || enabled(env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD)) return;
  let cli;
  try {
    cli = join(dirname(resolvePackage('playwright-core/package.json')), 'cli.js');
  } catch {
    // An install without development dependencies has no tests to run.
    return;
  }
  // Standard output carries the download progress. Standard error carries a stack trace for each retry.
  const result = spawn(process.execPath, [cli, 'install', 'chromium-headless-shell'], {
    env,
    stdio: ['ignore', 'inherit', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status === 0) {
    if (result.stderr) log(result.stderr);
    return;
  }
  const reason = result.error?.message ?? result.stderr?.trim().split(/\r?\n/)[0];
  log(
    `\nThe browser for Arc's browser tests did not download${reason ? ` (${reason})` : ''}.\n` +
      `The install continues. To download it later, run:\n  ${RETRY}\n`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) installTestBrowser();
