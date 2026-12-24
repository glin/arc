// The classes of colored code. The panel stylesheet maps each to `.tok-<name>`. A command row's `commandColors` names a
// class by its position in this list, so the host and the webview read the same order.
export const CODE_CLASSES = ['keyword', 'string', 'number', 'name', 'comment', 'add', 'del'] as const;

export type CodeClass = (typeof CODE_CLASSES)[number];

// The grammar of a command row. `host` is a command whose step records no shell.
export type CommandShell = 'bash' | 'powershell' | 'host';
