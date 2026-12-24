import { pathToFileURL } from 'node:url';
import { clearTsrsEnvironment, typeCompiler, unsupportedPlatform } from './type-compiler.mjs';

const problem = unsupportedPlatform(process.cwd());
if (problem) {
  console.error(problem);
  process.exitCode = 1;
} else {
  clearTsrsEnvironment();
  process.argv.push('--fast', 'false');
  await import(pathToFileURL(typeCompiler(process.cwd())).href);
}
