import * as fs from 'node:fs';
import * as path from 'node:path';
import { repositoryRoot } from '../../extension/src/launchpolicy.ts';

export const INSTRUCTION_MODES = ['none', 'project', 'user,project'] as const;
export type InstructionMode = (typeof INSTRUCTION_MODES)[number];
export interface InstructionFile {
  scope: string;
  path: string;
  bytes: number;
}
export interface ClaudeInstructions {
  dirs: string[];
  excludes: string[];
  userFile: InstructionFile | null;
}

// Claude loads CLAUDE.md and unscoped rules from added directories when this variable is set, without their settings.
const DIRECTORY_LOADER_ENV = 'CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD';
const DISABLE_ENV = 'CLAUDE_CODE_DISABLE_CLAUDE_MDS';
const TRANSCRIPT_BYTES = 16 * 1024 * 1024;

export function instructionRefusal(mode: string, provider: 'claude' | 'codex', readOnly: boolean): string | null {
  if (!(INSTRUCTION_MODES as readonly string[]).includes(mode))
    return 'Choose --instructions none, project, or user,project.';
  if (!readOnly) return '--instructions requires --read-only.';
  if (provider === 'codex' && mode !== 'user,project')
    return 'Codex launches support only --instructions user,project.';
  return null;
}

// A wildcard stands in for each glob character, so a folder name such as `app (old)` matches itself.
const literalGlob = (file: string) => file.replaceAll('\\', '/').replace(/[*?[\](){}!+@|]/g, '?');

export function claudeInstructions(
  mode: InstructionMode,
  cwd: string,
  extraDirs: readonly string[],
  configDir: string,
): ClaudeInstructions {
  if (mode === 'none') return { dirs: [], excludes: [], userFile: null };
  const root = repositoryRoot(cwd) ?? cwd;
  const dirs = [cwd];
  while (path.relative(root, dirs[0]) !== '') dirs.unshift(path.dirname(dirs[0]));
  const user = path.join(configDir, 'CLAUDE.md');
  let userFile: InstructionFile | null = null;
  // The user file never loads as a project file, including when the repository root is the home directory.
  const excluded = [user];
  try {
    excluded.push(fs.realpathSync.native(user));
    const bytes = fs.statSync(user).size;
    if (mode === 'user,project' && bytes) userFile = { scope: 'user', path: user, bytes };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error(`The user instruction file is unreadable: ${user}`, {
        cause: error,
      });
  }
  const extra = extraDirs.filter((dir) => !dirs.some((loaded) => path.relative(loaded, dir) === ''));
  for (const dir of extra) excluded.push(path.join(dir, 'CLAUDE.md'), path.join(dir, '.claude', 'CLAUDE.md'));
  const rules = extra.map((dir) => `${literalGlob(path.join(dir, '.claude', 'rules'))}/**`);
  return {
    dirs,
    excludes: [...new Set([...excluded.map(literalGlob), ...rules])],
    userFile,
  };
}

export function applyClaudeInstructionEnv(env: NodeJS.ProcessEnv, mode: InstructionMode): void {
  for (const key of Object.keys(env))
    if ([DIRECTORY_LOADER_ENV, DISABLE_ENV].includes(key.toUpperCase())) delete env[key];
  if (mode !== 'none') env[DIRECTORY_LOADER_ENV] = '1';
}

type Recorded = 'pending' | 'unavailable' | { files: InstructionFile[] | null };

// Claude records its startup instruction files before the first model request. Null files mean that it wrote no list.
function recordedInstructions(file: string): Recorded {
  let text: string;
  try {
    if (fs.statSync(file).size > TRANSCRIPT_BYTES) return 'unavailable';
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return 'pending';
  }
  let files: InstructionFile[] | null = null;
  for (const line of text.slice(0, text.lastIndexOf('\n') + 1).split('\n')) {
    if (!line) continue;
    try {
      const row = JSON.parse(line);
      if (row.isSidechain) continue;
      if (row.attachment?.type === 'instructions')
        files = row.attachment.files.map((entry: { type: string; path: string; content: string }) => ({
          scope: entry.type === 'AutoMem' ? 'memory' : entry.type.toLowerCase(),
          path: entry.path,
          bytes: Buffer.byteLength(entry.content),
        }));
      if (row.attachment?.type === 'prompt_snapshot' || row.type === 'assistant') return { files };
    } catch {
      return 'unavailable';
    }
  }
  return 'pending';
}

export async function loadedClaudeInstructions(
  transcript: string,
  selected: ClaudeInstructions,
  ended: () => boolean,
  deadlineMs: number,
): Promise<InstructionFile[] | null> {
  const deadline = Date.now() + deadlineMs;
  while (true) {
    const last = ended() || Date.now() >= deadline;
    const recorded = recordedInstructions(transcript);
    if (recorded === 'unavailable') return null;
    if (recorded !== 'pending') {
      // A missing list means an empty load only when no selected directory holds an instruction file.
      if (!recorded.files && selected.dirs.some((dir) => fs.existsSync(path.join(dir, 'CLAUDE.md')))) return null;
      return [...(selected.userFile ? [selected.userFile] : []), ...(recorded.files ?? [])];
    }
    if (last) return null;
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
}
