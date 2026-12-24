import type { Node, ScriptKind, SourceFile } from 'tsrs/ast';
import type {
  API,
  ModuleResolver,
  ParsedCommandLine,
  Program,
  RawCompilerOptions,
  TranspileOptions,
  TranspileOutput,
} from 'tsrs/sync';

export * from 'tsrs/ast';
export { ModuleKind, ModuleResolutionKind, SymbolFlags, flattenDiagnosticMessage } from 'tsrs/sync';
export type { Program, RawCompilerOptions, Symbol, Type } from 'tsrs/sync';

// The script kind comes from the file name when the call gives none.
export function createSourceFile(fileName: string, text: string, scriptKind?: ScriptKind): SourceFile;

// With LF line ends, the output starts with a strict directive only when the source starts with one or is a module.
// With CRLF line ends, the output of every script starts with one.
export function transpileModule(source: string, options?: TranspileOptions): TranspileOutput;

// The printed text holds no comments.
export function printNode(node: Node): string;

export function readConfigFile(file: string): ReturnType<API['readConfigFile']>;
export function parseJsonConfigFileContent(config: unknown, options: { configFileName: string }): ParsedCommandLine;

// The caller disposes of the program and of the resolver.
export function createProgram(files: readonly string[], options: RawCompilerOptions): Program;
export function createModuleResolver(options: RawCompilerOptions): ModuleResolver;
