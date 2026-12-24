// Parses, prints, transpiles, and type-checks source for tests and scripts through the `tsrs` API.
// One `tsrs` process serves each importing process and ends with it.
import { isExpressionStatement, isStringLiteral } from 'tsrs/ast';
import { API } from 'tsrs/sync';
import { clearTsrsEnvironment } from '../../scripts/type-compiler.mjs';

export * from 'tsrs/ast';
export { ModuleKind, ModuleResolutionKind, SymbolFlags, flattenDiagnosticMessage } from 'tsrs/sync';

// The process starts while this module loads, so it takes the real platform even when a test replaces `process` later.
// Its environment matches the type checks: no inherited `TSRS_*` value, and fast mode off.
const api = startApi();
keepByteOrderMarks(api.decoder.constructor);

function startApi() {
  const inherited = Object.entries(process.env).filter(([name]) => /^TSRS_/i.test(name));
  clearTsrsEnvironment();
  process.env.TSRS_FAST = '0';
  try {
    return new API();
  } finally {
    delete process.env.TSRS_FAST;
    for (const [name, value] of inherited) process.env[name] = value;
  }
}

// The `tsrs` decoder drops U+FEFF from the start of each decoded string, so a literal that starts with it loses it.
function keepByteOrderMarks(Decoder) {
  const { decode } = Decoder.prototype;
  const decoder = new Decoder('utf-8', { ignoreBOM: true });
  Decoder.prototype.decode = (input, options) => decode.call(decoder, input, options);
}

export function createSourceFile(fileName, text, scriptKind) {
  // `tsrs` counts a byte-order mark at the start of a file in its offsets and leaves it out of the text of the file.
  // A space has the same length and keeps each offset on its own character.
  const parsed = api.createSourceFile(fileName, text.replace(/^\uFEFF/, ' '), { scriptKind });
  // The `tsrs` process holds the file until its release. The returned nodes stay readable after it.
  parsed.dispose();
  return parsed.sourceFile;
}

export function transpileModule(source, options) {
  const output = api.transpileModule(source, options);
  if (!/^(?:#!.*\n)?"use strict";\n/.test(output.outputText) || startsStrict(source)) return output;
  return { ...output, outputText: output.outputText.replace('"use strict";\n', '') };
}

// The compiler starts every script with a strict directive. In an evaluated expression that directive becomes the value.
function startsStrict(source) {
  const file = createSourceFile('module.ts', source);
  if (file.externalModuleIndicator) return true;
  const first = file.statements[0];
  return (
    first !== undefined &&
    isExpressionStatement(first) &&
    isStringLiteral(first.expression) &&
    first.expression.text === 'use strict'
  );
}

export function printNode(node) {
  return api.printer.printNode(node);
}

export function readConfigFile(file) {
  return api.readConfigFile(file);
}

export function parseJsonConfigFileContent(config, options) {
  return api.parseJsonConfigFileContent(config, options);
}

export function createProgram(files, options) {
  return api.createProgram(files, options);
}

export function createModuleResolver(options) {
  return api.createModuleResolver(options);
}
