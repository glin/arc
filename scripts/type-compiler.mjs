import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function typeCompiler(cwd) {
  const manifest = JSON.parse(readFileSync(resolve(cwd, 'node_modules/tsrs/package.json'), 'utf8'));
  const nativePackage = `@tsrs/${process.platform}-${process.arch}`;
  const native = Object.keys(manifest.optionalDependencies).some(
    (name) => name === nativePackage || (process.platform === 'linux' && name.startsWith(`${nativePackage}-`)),
  );
  const entry = resolve(cwd, 'node_modules', native ? 'tsrs/bin/tsrs' : 'typescript/bin/tsc');
  return { entry, native };
}

export function missingTypeCompiler(cwd) {
  try {
    const { entry } = typeCompiler(cwd);
    return existsSync(entry) ? null : entry;
  } catch (error) {
    // The launcher reports unreadable or invalid manifests.
    return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? error.path : null;
  }
}
