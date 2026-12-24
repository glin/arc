// Starts Oxlint with the environment of the type checks: no inherited `TSRS_*` value, and `tsrs` fast mode off.
// The commit hook passes `--node-modules=<folder>`, which can belong to another checkout.
// The launcher then exits with 78 when a tool in that folder differs from the version that this checkout pins.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { clearTsrsEnvironment } from './type-compiler.mjs';

const args = process.argv.slice(2);
const hookModules = args[0]?.startsWith('--node-modules=') ? args.shift().slice('--node-modules='.length) : undefined;
const modules = hookModules ?? dirname(dirname(createRequire(import.meta.url).resolve('oxlint/package.json')));

if (hookModules && reportOtherVersions()) process.exitCode = 78;
else await startOxlint();

function reportOtherVersions() {
  const pins = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).devDependencies;
  // A linked folder belongs to the checkout that holds its target.
  const checkout = dirname(realpathSync(modules));
  const problems = [];
  for (const name of ['oxfmt', 'oxlint', 'tsrs']) {
    const manifest = join(modules, name, 'package.json');
    const version = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).version : 'not installed';
    if (version !== pins[name]) {
      problems.push(`pre-commit: ${name} in ${checkout} is ${version}, but this checkout needs ${pins[name]}.`);
    }
  }
  if (problems.length === 0) return false;
  problems.push(
    `pre-commit: the commit stopped. Run npm install in ${checkout}, then commit again. If this checkout changes the version, remove a linked node_modules folder and install here instead, as "Worktree dependencies" in docs/development.md describes.`,
  );
  console.error(problems.join('\n'));
  return true;
}

async function startOxlint() {
  clearTsrsEnvironment();
  process.env.TSRS_FAST = '0';
  // Oxlint searches for its type-aware linter from the working directory, which can lack dependencies.
  delete process.env.OXLINT_TSGOLINT_PATH;
  const linter = join(modules, '.bin', process.platform === 'win32' ? 'tsrs-lint.cmd' : 'tsrs-lint');
  if (existsSync(linter)) process.env.OXLINT_TSGOLINT_PATH = linter;

  process.argv.splice(2, Infinity, ...args);
  await import(pathToFileURL(join(modules, 'oxlint/bin/oxlint')).href);
}
