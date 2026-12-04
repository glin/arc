import { pathToFileURL } from 'node:url';
import { typeCompiler } from './type-compiler.mjs';

const { entry, native } = typeCompiler(process.cwd());
if (native) {
  for (const name of Object.keys(process.env)) {
    if (/^TSRS_/i.test(name)) delete process.env[name];
  }
  process.argv.push('--fast', 'false');
}

await import(pathToFileURL(entry).href);
