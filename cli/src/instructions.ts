import * as fs from 'node:fs';
import * as path from 'node:path';
import { repositoryRoot } from '../../extension/src/launchpolicy.ts';
import { projectSlug } from '../../extension/src/transcript.ts';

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
  userPath: string;
  // The real path of the user file, resolved once, or null when it does not exist or the mode is `none`.
  userReal: string | null;
  userFile: InstructionFile | null;
  agents: (InstructionFile & { text: string })[];
}

// Claude loads CLAUDE.md and unscoped rules from added directories when this variable is set, without their settings.
const DIRECTORY_LOADER_ENV = 'CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD';
const DISABLE_ENV = 'CLAUDE_CODE_DISABLE_CLAUDE_MDS';
const TRANSCRIPT_BYTES = 16 * 1024 * 1024;

const unreadableUserFile = (file: string, cause: unknown) =>
  new Error(`The user instruction file is unreadable: ${file}`, { cause });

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
  const user = path.join(configDir, 'CLAUDE.md');
  if (mode === 'none') return { dirs: [], excludes: [], userPath: user, userReal: null, userFile: null, agents: [] };
  // A linked launch directory belongs to the repository of its target.
  const launch = fs.realpathSync.native(cwd);
  const root = repositoryRoot(launch) ?? launch;
  const dirs = [launch];
  while (path.relative(root, dirs[0]) !== '') dirs.unshift(path.dirname(dirs[0]));
  let userFile: InstructionFile | null = null;
  // The user file never loads as a project file, including when the repository root is the home directory.
  const excluded = [user];
  let userIdentity: fs.BigIntStats | null = null;
  let userReal: string | null = null;
  try {
    userReal = fs.realpathSync.native(user);
    excluded.push(userReal);
    userIdentity = fs.statSync(user, { bigint: true });
    const bytes = Number(userIdentity.size);
    if (mode === 'user,project' && bytes) userFile = { scope: 'user', path: user, bytes };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw unreadableUserFile(user, error);
  }
  const extra = extraDirs.filter(
    (dir) => !dirs.some((loaded) => path.relative(loaded, fs.realpathSync.native(dir)) === ''),
  );
  for (const dir of extra) excluded.push(path.join(dir, 'CLAUDE.md'), path.join(dir, '.claude', 'CLAUDE.md'));
  const rules = extra.map((dir) => `${literalGlob(path.join(dir, '.claude', 'rules'))}/**`);
  return {
    dirs,
    excludes: [...new Set([...excluded.map(literalGlob), ...rules])],
    userPath: user,
    userReal,
    userFile,
    agents: hasProjectClaudeFile(dirs, user, userReal) ? [] : agentsFiles(dirs, root, userIdentity),
  };
}

const statOrNull = (file: string) => {
  try {
    return fs.statSync(file, { bigint: true });
  } catch {
    return null;
  }
};
const realOrNull = (file: string) => {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return null;
  }
};

// A normal Claude launch reads AGENTS.md only when no project CLAUDE.md applies. The user file is never a project
// file, also when the repository root is the home directory. A file matches the user file by its path or by the
// real path that selection resolved, as the Claude excludes do.
export function hasProjectClaudeFile(dirs: readonly string[], userPath: string, userReal: string | null): boolean {
  return dirs.some((dir) =>
    [path.join(dir, 'CLAUDE.md'), path.join(dir, '.claude', 'CLAUDE.md')].some(
      (file) => statOrNull(file)?.isFile() && file !== userPath && file !== userReal && realOrNull(file) !== userReal,
    ),
  );
}

// Each directory's AGENTS.md, root first. A file that is not a regular file, is empty, fails to read, resolves
// outside the root, or is the user file is skipped. Device and inode numbers compare as bigints, because two
// distinct inodes can round to one number.
function agentsFiles(dirs: readonly string[], root: string, user: fs.BigIntStats | null): ClaudeInstructions['agents'] {
  const files: ClaudeInstructions['agents'] = [];
  for (const dir of dirs) {
    const file = path.join(dir, 'AGENTS.md');
    const stat = statOrNull(file);
    if (!stat?.isFile() || (user && stat.dev === user.dev && stat.ino === user.ino)) continue;
    const real = realOrNull(file);
    if (real === null) continue;
    const relative = path.relative(root, real);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
    let text: string;
    try {
      text = fs.readFileSync(real, 'utf8');
    } catch {
      continue;
    }
    if (text) files.push({ scope: 'project', path: real, bytes: Buffer.byteLength(text), text });
  }
  return files;
}

// Claude keeps only the last --append-system-prompt-file, so one source passes by its own path and several pass
// as one joined text.
export function appendedInstructions(selected: ClaudeInstructions): { path: string } | { joined: string } | null {
  const sources = [...(selected.userFile ? [selected.userFile] : []), ...selected.agents];
  if (sources.length === 0) return null;
  if (sources.length === 1) return { path: sources[0].path };
  const parts = sources.map((source) => {
    if ('text' in source) return { path: source.path, text: source.text };
    try {
      return { path: source.path, text: fs.readFileSync(source.path, 'utf8') };
    } catch (error) {
      throw unreadableUserFile(source.path, error);
    }
  });
  return { joined: parts.map((part) => `Contents of ${part.path}:\n\n${part.text}`).join('\n\n') };
}

export function applyClaudeInstructionEnv(env: NodeJS.ProcessEnv, mode: InstructionMode): void {
  const replaced = mode === 'none' ? [DIRECTORY_LOADER_ENV] : [DIRECTORY_LOADER_ENV, DISABLE_ENV];
  for (const key of Object.keys(env)) if (replaced.includes(key.toUpperCase())) delete env[key];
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
  for (const line of text.slice(0, text.lastIndexOf('\n') + 1).split('\n')) {
    if (!line) continue;
    try {
      const row = JSON.parse(line);
      if (row.isSidechain) continue;
      if (row.attachment?.type === 'instructions')
        return {
          files: row.attachment.files.map((entry: { type: string; path: string; content: string }) => ({
            scope: entry.type === 'AutoMem' ? 'memory' : entry.type.toLowerCase(),
            path: entry.path,
            bytes: Buffer.byteLength(entry.content),
          })),
        };
      if (row.attachment?.type === 'prompt_snapshot' || row.type === 'assistant') return { files: null };
    } catch {
      return 'unavailable';
    }
  }
  return 'pending';
}

export async function loadedClaudeInstructions(
  projectsRoot: string,
  cwd: string,
  sessionId: string,
  selected: ClaudeInstructions,
  ended: () => boolean,
  deadlineMs: number,
): Promise<InstructionFile[] | null> {
  const transcripts = [cwd, fs.realpathSync.native(cwd)].map((dir) =>
    path.join(projectsRoot, projectSlug(dir), `${sessionId}.jsonl`),
  );
  const deadline = Date.now() + deadlineMs;
  while (true) {
    const last = ended() || Date.now() >= deadline;
    const recorded = recordedInstructions(transcripts.find((file) => fs.existsSync(file)) ?? transcripts[0]);
    if (recorded === 'unavailable') return null;
    if (recorded !== 'pending') {
      // A missing list means an empty load only when no selected directory holds a project CLAUDE.md.
      if (!recorded.files && hasProjectClaudeFile(selected.dirs, selected.userPath, selected.userReal)) return null;
      return [
        ...(selected.userFile ? [selected.userFile] : []),
        ...selected.agents.map(({ scope, path: file, bytes }) => ({ scope, path: file, bytes })),
        ...(recorded.files ?? []),
      ];
    }
    if (last) return null;
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
}
