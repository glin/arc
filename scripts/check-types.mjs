import { pathToFileURL } from 'node:url';
import { clearTsrsEnvironment, typeCompiler } from './type-compiler.mjs';

const { entry, native } = typeCompiler(process.cwd());
if (native) {
  clearTsrsEnvironment();
  process.argv.push('--fast', 'false');
}

await import(pathToFileURL(entry).href);
