import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// An inherited `TSRS_*` value can change which diagnostics `tsrs` reports.
export function clearTsrsEnvironment() {
  for (const name of Object.keys(process.env)) {
    if (/^TSRS_/i.test(name)) delete process.env[name];
  }
}

export function typeCompiler(cwd) {
  return resolve(cwd, 'node_modules/tsrs/bin/tsrs');
}

// npm installs no `tsrs` executable on a platform that the package does not list.
export function unsupportedPlatform(cwd, platform = process.platform, arch = process.arch) {
  const manifest = JSON.parse(readFileSync(resolve(cwd, 'node_modules/tsrs/package.json'), 'utf8'));
  const supported = new Set(
    Object.keys(manifest.optionalDependencies).map((name) =>
      name.replace(/^@tsrs\//, '').replace(/-(?:gnu|musl)$/, ''),
    ),
  );
  if (supported.has(`${platform}-${arch}`)) return null;
  return `tsrs has no executable for ${platform}-${arch}, so Arc cannot check types here. Supported platforms: ${[...supported].sort().join(', ')}.`;
}

export function missingTypeCompiler(cwd) {
  const files = [resolve(cwd, 'node_modules/tsrs/package.json'), typeCompiler(cwd)];
  return files.find((file) => !existsSync(file)) ?? null;
}
