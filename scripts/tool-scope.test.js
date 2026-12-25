// @module-tag subprocess
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repositoryRoot = path.join(__dirname, '..');
const integrationTimeout = 120_000;

function toolBin(name) {
  if (name === 'npm') return process.env.npm_execpath;
  const packageFile = require.resolve(`${name}/package.json`);
  const manifest = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
  return path.join(path.dirname(packageFile), manifest.bin[name]);
}

function runTool(name, args, cwd) {
  // Fixture suite runs skip the free memory wait. Their lane locks stay in this run's temporary directory.
  const env = { ...process.env, ARC_TEST_MEMORY_FLOOR_GB: '0' };
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  env[pathKey] = [path.join(repositoryRoot, 'node_modules', '.bin'), env[pathKey]].filter(Boolean).join(path.delimiter);
  return spawnSync(process.execPath, [toolBin(name), ...args], { cwd, encoding: 'utf8', env });
}

function runOxlint(args, cwd) {
  return spawnSync(process.execPath, [path.join(repositoryRoot, 'scripts', 'oxlint.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function copyStylelintConfig(root) {
  fs.writeFileSync(
    path.join(root, '.stylelintrc.cjs'),
    `module.exports = { ...require(${JSON.stringify(path.join(repositoryRoot, '.stylelintrc.cjs'))}), extends: ${JSON.stringify(path.join(repositoryRoot, 'node_modules', 'stylelint-config-recommended', 'index.js'))} };\n`,
  );
  const formatted = runTool(
    'oxfmt',
    ['--config', path.join(repositoryRoot, '.oxfmtrc.mjs'), path.join(root, '.stylelintrc.cjs')],
    root,
  );
  assert.equal(formatted.status, 0, formatted.stderr);
}

function copyCollector(root) {
  for (const file of [
    'scripts/test-suite.mjs',
    'scripts/test-subprocess.mjs',
    'scripts/test-lanes.mjs',
    'scripts/type-compiler.mjs',
    'scripts/oxlint.mjs',
    'scripts/lint/arc-plugin.mjs',
    'scripts/typecheck-parallel.js',
    'extension/test/browserlock.mjs',
    'extension/test/browserchannels.mjs',
    'extension/test/observations.mjs',
    'extension/test/machineload.mjs',
  ]) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(repositoryRoot, file), target);
  }
  linkDependencies(root, '');
}

function linkDependencies(root, directory) {
  fs.symlinkSync(
    path.join(repositoryRoot, directory, 'node_modules'),
    path.join(root, directory, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
}

function removeFixture(root) {
  for (const directory of ['', 'cli']) {
    const dependencies = path.join(root, directory, 'node_modules');
    if (fs.existsSync(dependencies) && fs.lstatSync(dependencies).isSymbolicLink()) fs.unlinkSync(dependencies);
  }
  fs.rmSync(root, { recursive: true, force: true });
}

function runScript(script, cwd) {
  return runTool('npm', ['run', script], cwd);
}

function scopeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-ship-log-scope-'));
  const savedRoots = [
    path.join(root, '.claude', 'ship-logs', 'run', 'implementation', 'before-format'),
    path.join(root, '.claude', 'plans', 'task', 'runs', 'run', 'implementation', 'before-format'),
  ];
  const savedSources = [
    ...savedRoots.map((savedRoot) => path.join(savedRoot, 'extension', 'src', 'transcript.ts')),
    path.join(root, 'diagnostic-export.js'),
    path.join(root, 'saved-session', 'extension', 'src', 'transcript.ts'),
  ];
  const maintainedSource = path.join(root, 'plugins', 'arc-hooks', 'scripts', 'stop-manifest.cjs');
  const brokenSource = 'const value={answer:42}; debugger; console.log(value);\n';
  try {
    fs.mkdirSync(path.dirname(maintainedSource), { recursive: true });
    fs.copyFileSync(path.join(repositoryRoot, 'package.json'), path.join(root, 'package.json'));
    copyCollector(root);
    for (const name of ['.oxfmtrc.mjs', '.oxlintrc.jsonc']) {
      fs.copyFileSync(path.join(repositoryRoot, name), path.join(root, name));
      for (const savedRoot of savedRoots) {
        fs.mkdirSync(path.join(savedRoot, 'extension', 'src'), { recursive: true });
        fs.copyFileSync(path.join(repositoryRoot, name), path.join(savedRoot, name));
      }
    }
    fs.copyFileSync(path.join(repositoryRoot, '.gitignore'), path.join(root, '.gitignore'));
    copyStylelintConfig(root);
    fs.mkdirSync(path.join(root, 'extension', 'src', 'webview'), { recursive: true });
    fs.writeFileSync(path.join(root, 'extension', 'src', 'webview', 'panel.css'), 'a {\n  color: red;\n}\n');
    for (const savedSource of savedSources) {
      fs.mkdirSync(path.dirname(savedSource), { recursive: true });
      fs.writeFileSync(savedSource, brokenSource);
    }
    fs.writeFileSync(maintainedSource, 'console.log(42);\n');

    return { root, savedSources, maintainedSource, brokenSource };
  } catch (error) {
    removeFixture(root);
    throw error;
  }
}

for (const script of ['format:check', 'lint', 'format']) {
  test(
    `root ${script} excludes private run source and configurations`,
    () => {
      const { root, savedSources, brokenSource } = scopeFixture();
      try {
        const result = runScript(script, root);
        assert.equal(result.status, 0, `${script} scanned saved source:\n${result.stdout}${result.stderr}`);
        for (const savedSource of savedSources) {
          assert.equal(fs.readFileSync(savedSource, 'utf8'), brokenSource, `${script} rewrote saved evidence`);
        }
      } finally {
        removeFixture(root);
      }
    },
    script === 'lint' ? integrationTimeout : undefined,
  );
}

test('the script projects hold every tracked script file that lint reads', () => {
  const script = /\.(?:[cm]?[jt]s|[jt]sx)$/;
  const lines = (result) => {
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout.split(/\r?\n/).filter(Boolean);
  };
  // NUL separators keep Git from quoting a name, which would then match no file.
  const listed = (...args) =>
    git(repositoryRoot, 'ls-files', '-z', ...args)
      .stdout.split('\0')
      .filter(Boolean);
  const projects = listed('--', '*tsconfig.json').filter((file) => !file.includes('/fixtures/'));
  const covered = new Set(
    projects.flatMap((project) => {
      const shown = runTool('tsrs', ['-p', project, '--showConfig'], repositoryRoot);
      assert.equal(shown.status, 0, shown.stdout + shown.stderr);
      return JSON.parse(shown.stdout).files.map((file) => path.posix.join(path.posix.dirname(project), file));
    }),
  );
  const tracked = new Set(listed());
  const linted = lines(runOxlint(['--disable-nested-config', '--debug=files'], repositoryRoot))
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => script.test(file) && tracked.has(file));
  assert.ok(linted.includes('scripts/isolated-editor.mjs'), 'lint listed no script files');
  assert.deepEqual(
    linted.filter((file) => !covered.has(file)),
    [],
  );
});

test.each([
  ['oxfmt', ['--config', '.oxfmtrc.mjs', '--disable-nested-config', '--check']],
  ['oxlint', ['--disable-nested-config', '--deny-warnings']],
])('%s rejects maintained root source without scanning private source', (name, args) => {
  const { root, savedSources, brokenSource } = scopeFixture();
  try {
    fs.writeFileSync(path.join(root, 'vitest.config.mts'), brokenSource);
    if (name === 'oxlint') {
      fs.mkdirSync(path.join(root, 'cli', 'src'), { recursive: true });
      fs.copyFileSync(path.join(repositoryRoot, 'cli', 'tsconfig.json'), path.join(root, 'cli', 'tsconfig.json'));
      linkDependencies(root, 'cli');
      fs.writeFileSync(path.join(root, 'extension', 'src', 'webview', 'fold.ts'), "export const fold = '\\u25B8';\n");
      fs.writeFileSync(
        path.join(root, 'cli', 'src', 'dropped.ts'),
        "import { rm } from 'node:fs/promises';\n\nexport function drop(): void {\n  rm('file');\n}\n",
      );
    }
    const result = name === 'oxlint' ? runOxlint(args, root) : runTool(name, args, root);
    const output = result.stdout + result.stderr;
    assert.notEqual(result.status, 0, `${name} skipped maintained root source`);
    assert.match(output, /vitest\.config\.mts/);
    // Oxlint reports the dropped promise only when the CLI project loads Node types.
    if (name === 'oxlint') {
      assert.match(output, /no-floating-promises/);
      assert.match(output, /dropped\.ts/);
      assert.match(output, /no-text-triangle/);
      assert.match(output, /fold\.ts/);
    }
    for (const savedSource of savedSources) assert.ok(!output.includes(path.basename(savedSource)), output);
  } finally {
    removeFixture(root);
  }
});

for (const script of ['format:check', 'lint']) {
  test(
    `root ${script} rejects malformed maintained source`,
    () => {
      const { root, maintainedSource, brokenSource } = scopeFixture();
      try {
        fs.writeFileSync(maintainedSource, brokenSource);
        const result = runScript(script, root);
        assert.notEqual(result.status, 0, `${script} skipped maintained source`);
        assert.ok((result.stdout + result.stderr).includes('stop-manifest.cjs'));
      } finally {
        removeFixture(root);
      }
    },
    script === 'lint' ? integrationTimeout : undefined,
  );
}

describe('CSS entrypoints', () => {
  let root;
  let css;
  let ready = false;
  const valid = 'a { color: var(--vscode-foreground, red); display: block; display: flex; }\n';
  const excluded = [
    '.claude/plans/task/runs/run/extension/src/webview/panel.css',
    '.claude/ship-logs/run/extension/src/webview/panel.css',
    '.claude/skills/panel-mockup/panel.css',
    'evals/agent-review/fixtures/panel.css',
    'extension/test/fixtures/panel.css',
    'extension/src/webview/nested/panel.css',
    'extension/dist/panel.css',
  ];
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-css-scope-'));
    css = path.join(root, 'extension', 'src', 'webview', 'panel.css');
    fs.mkdirSync(path.dirname(css), { recursive: true });
    fs.copyFileSync(path.join(repositoryRoot, 'package.json'), path.join(root, 'package.json'));
    copyCollector(root);
    fs.copyFileSync(path.join(repositoryRoot, '.oxlintrc.jsonc'), path.join(root, '.oxlintrc.jsonc'));
    copyStylelintConfig(root);
    fs.writeFileSync(
      path.join(path.dirname(css), '.stylelintrc.cjs'),
      "module.exports = { rules: { 'property-no-unknown': null } };\n",
    );
    for (const file of excluded) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), 'a { colro: red; }\n');
    }
    ready = true;
  });
  afterAll(() => {
    try {
      if (ready) {
        for (const file of excluded)
          assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), 'a { colro: red; }\n');
      }
    } finally {
      if (root) removeFixture(root);
    }
  });

  for (const script of ['lint:css', 'lint']) {
    test(
      `${script} accepts production CSS within its scope`,
      () => {
        fs.writeFileSync(css, valid);
        const passed = runScript(script, root);
        assert.equal(passed.status, 0, `${script}:\n${passed.stdout}${passed.stderr}`);
      },
      script === 'lint' ? integrationTimeout : undefined,
    );
  }

  for (const [script, kind, broken] of [
    ['lint:css', 'malformed declarations', 'a { color red; }\n'],
    ['lint:css', 'unknown properties', 'a { colro: red; }\n'],
    ['lint:css', 'unknown values', 'a { display: invalid; }\n'],
    ['lint', 'malformed declarations', 'a { color red; }\n'],
  ]) {
    test(
      `${script} rejects ${kind} in production CSS`,
      () => {
        fs.writeFileSync(css, broken);
        const failed = runScript(script, root);
        assert.notEqual(failed.status, 0, `${script} skipped invalid production CSS`);
        assert.match(failed.stdout + failed.stderr, /panel\.css/);
      },
      script === 'lint' ? integrationTimeout : undefined,
    );
  }
});

test('CSS token exceptions retain validation of neighboring declarations and media values', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-css-tokens-'));
  const css = path.join(root, 'extension', 'src', 'webview', 'panel.css');
  const valid = `a {
  flex: 0 0 __ARC_RAIL_WIDTH_DEFAULT__px;
  color: var(--vscode-foreground, var(--local, red));
  background: color-mix(in srgb, red 50%, transparent);
  clip: rect(0, 0, 0, 0);
}
@media (max-width: __ARC_RAIL_MIN_WIDTH_LESS_ONE__px) { a { display: none; } }
@container (width < 20em) { a { display: block; } }
`;
  try {
    fs.mkdirSync(path.dirname(css), { recursive: true });
    copyStylelintConfig(root);
    fs.writeFileSync(css, valid);
    const lint = () => runTool('stylelint', ['--config', '.stylelintrc.cjs', '--max-warnings', '0', css], root);
    const passed = lint();
    assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    const cases = [
      [valid.replace('color: var', 'colro: var'), 'property-no-unknown'],
      [valid.replace('color: var', 'flex: invalid; color: var'), 'declaration-property-value-no-unknown'],
      [
        valid.replace('0 0 __ARC_RAIL_WIDTH_DEFAULT__px', 'invalid __ARC_RAIL_WIDTH_DEFAULT__px'),
        'declaration-property-value-no-unknown',
      ],
      [valid + '@media (max-width: invalid) { a { display: block; } }\n', 'media-feature-name-value-no-unknown'],
      [valid.replace('__ARC_RAIL_MIN_WIDTH_LESS_ONE__px', '__ARC_UNKNOWN__px'), 'media-feature-name-value-no-unknown'],
    ];
    for (const [broken, rule] of cases) {
      fs.writeFileSync(css, broken);
      const failed = lint();
      assert.notEqual(failed.status, 0, `token exception hid ${rule}`);
      assert.ok((failed.stdout + failed.stderr).includes(rule));
    }
  } finally {
    removeFixture(root);
  }
});

function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result;
}

function copyLintLauncher(root) {
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  for (const file of ['oxlint.mjs', 'type-compiler.mjs']) {
    fs.copyFileSync(path.join(repositoryRoot, 'scripts', file), path.join(root, 'scripts', file));
  }
}

function writeToolVersions(root, version) {
  const pins = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8')).devDependencies;
  for (const name of ['oxfmt', 'oxlint', 'tsrs']) {
    const manifest = path.join(root, 'node_modules', name, 'package.json');
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(manifest, JSON.stringify({ name, version: version ?? pins[name] }, null, 2));
  }
  return pins;
}

function hookFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-css-hook-'));
  git(root, 'init', '--quiet');
  const hook = path.join(root, '.git', 'hooks', 'pre-commit');
  fs.copyFileSync(path.join(repositoryRoot, '.githooks', 'pre-commit'), hook);
  fs.chmodSync(hook, 0o755);
  copyStylelintConfig(root);
  const bins = path.join(root, 'node_modules', '.bin');
  fs.mkdirSync(bins, { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', '@types', 'node'), { recursive: true });
  copyLintLauncher(root);
  fs.copyFileSync(path.join(repositoryRoot, 'package.json'), path.join(root, 'package.json'));
  writeToolVersions(root);
  const oxlint = path.join(root, 'node_modules', 'oxlint', 'bin', 'oxlint');
  fs.mkdirSync(path.dirname(oxlint), { recursive: true });
  fs.writeFileSync(oxlint, '');
  for (const name of ['oxfmt', 'oxlint', 'stylelint']) {
    const source =
      name === 'stylelint'
        ? `#!/bin/sh\nexec '${process.execPath.replaceAll('\\', '/')}' '${toolBin(name).replaceAll('\\', '/')}' "$@"\n`
        : '#!/bin/sh\nexit 0\n';
    fs.writeFileSync(path.join(bins, name), source, { mode: 0o755 });
  }
  return {
    root,
    write(file, text) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    },
    run(cwd = root) {
      return spawnSync('git', ['-c', 'core.hooksPath=' + path.dirname(hook), 'hook', 'run', 'pre-commit'], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, GIT_TRACE: '1' },
      });
    },
  };
}

test(
  'pre-commit checks literal CSS paths without fallback tool queries',
  () => {
    const fixture = hookFixture();
    const { root } = fixture;
    const css = 'extension/src/webview/panel [copy] space.css';
    try {
      fixture.write(css, 'a { colro: red; }\n');
      git(root, 'add', '--', css);
      const failed = fixture.run();
      assert.notEqual(failed.status, 0, 'pre-commit skipped staged CSS');
      assert.match(failed.stdout + failed.stderr, /property-no-unknown/);
      assert.doesNotMatch(failed.stderr, /git rev-parse --git-common-dir/);
    } finally {
      removeFixture(root);
    }
  },
  integrationTimeout,
);

test(
  'pre-commit starts Oxlint with the type check environment',
  () => {
    const fixture = hookFixture();
    const { root } = fixture;
    try {
      fixture.write(
        'node_modules/oxlint/bin/oxlint',
        'const { TSRS_FAST, TSRS_BINARY } = process.env; console.log(JSON.stringify({ TSRS_FAST, TSRS_BINARY })); process.exit(1);\n',
      );
      fixture.write('source.js', 'export {};\n');
      git(root, 'add', '--', 'source.js');
      vi.stubEnv('TSRS_FAST', '1');
      vi.stubEnv('TSRS_BINARY', 'inherited');
      const result = fixture.run();
      assert.notEqual(result.status, 0, 'pre-commit accepted a lint failure');
      const env = JSON.parse((result.stdout + result.stderr).split('\n').find((line) => line.startsWith('{')));
      assert.equal(env.TSRS_FAST, '0');
      assert.equal(env.TSRS_BINARY, undefined);
    } finally {
      vi.unstubAllEnvs();
      removeFixture(root);
    }
  },
  integrationTimeout,
);

test(
  'pre-commit stops on package source without that package dependencies',
  () => {
    const fixture = hookFixture();
    const { root } = fixture;
    try {
      fixture.write(
        'node_modules/oxlint/bin/oxlint',
        "for (const argument of process.argv) console.log('argument ' + argument);\n",
      );
      fixture.write('cli/src/new file.ts', 'export {};\n');
      fixture.write('extension/scripts/new file.mjs', 'export {};\n');
      git(root, 'add', '--', 'cli', 'extension');
      const missing = fixture.run();
      assert.notEqual(missing.status, 0, 'pre-commit accepted source that lint cannot check');
      for (const name of ['cli', 'extension'])
        assert.match(missing.stderr, new RegExp(`${name}/ is missing dependencies`));
      assert.match(missing.stderr, /"Worktree dependencies" in docs\/development\.md/);
      for (const name of ['cli', 'extension']) fixture.write(`${name}/node_modules/@types/node/index.d.ts`, '');
      const partial = fixture.run();
      assert.notEqual(partial.status, 0, 'pre-commit accepted an extension installation without VS Code types');
      assert.match(partial.stderr, /extension\/ is missing dependencies/);
      assert.doesNotMatch(partial.stderr, /cli\/ is missing dependencies/);
      // A config file takes its types from the root, so it needs no package dependencies.
      git(root, 'rm', '--cached', '-r', '--quiet', '--', 'cli', 'extension');
      fixture.write('extension/vite.config.ts', 'export {};\n');
      git(root, 'add', '--', 'extension/vite.config.ts');
      fs.rmSync(path.join(root, 'extension', 'node_modules'), { recursive: true });
      const configOnly = fixture.run();
      assert.equal(configOnly.status, 0, configOnly.stdout + configOnly.stderr);
      git(root, 'add', '--', 'cli/src', 'extension/scripts');
      for (const name of ['extension/node_modules/@types/node', 'extension/node_modules/@types/vscode'])
        fixture.write(`${name}/index.d.ts`, '');
      const passed = fixture.run();
      assert.equal(passed.status, 0, passed.stdout + passed.stderr);
      assert.match(passed.stdout + passed.stderr, /^argument \.\/cli\/src\/new file\.ts\r?$/m);
      // A script file outside the package sources also needs the root types, which a linked folder can supply.
      const types = path.join(root, 'node_modules', '@types', 'node');
      fs.rmdirSync(types);
      const rootless = fixture.run();
      assert.notEqual(rootless.status, 0, 'pre-commit passed a script without the root Node types');
      assert.match(rootless.stderr, /the repository root is missing dependencies/);
      assert.match(rootless.stderr, /"Worktree dependencies" in docs\/development\.md/);
      git(root, 'rm', '--cached', '-r', '--quiet', '--', 'extension');
      const sourceOnly = fixture.run();
      assert.equal(sourceOnly.status, 0, sourceOnly.stdout + sourceOnly.stderr);
      // Lint ignores this file, so it needs no types.
      fixture.write('diagnostic-export.js', 'export {};\n');
      git(root, 'add', '--', 'diagnostic-export.js');
      const ignored = fixture.run();
      assert.equal(ignored.status, 0, ignored.stdout + ignored.stderr);
      git(root, 'add', '--', 'extension/scripts');
      const linked = path.join(root, 'linked-types');
      fs.mkdirSync(linked);
      fs.symlinkSync(linked, types, process.platform === 'win32' ? 'junction' : 'dir');
      try {
        const resolved = fixture.run();
        assert.equal(resolved.status, 0, resolved.stdout + resolved.stderr);
      } finally {
        fs.unlinkSync(types);
      }
    } finally {
      removeFixture(root);
    }
  },
  integrationTimeout,
);

test(
  'pre-commit preserves partial CSS staging',
  () => {
    const fixture = hookFixture();
    const { root } = fixture;
    const css = 'extension/src/webview/panel [copy] space.css';
    try {
      fixture.write(css, 'a { colro: red; }\n');
      git(root, 'add', '--', css);
      fixture.write(css, 'a { color: red; }\n');
      const partial = fixture.run();
      assert.equal(partial.status, 0, partial.stdout + partial.stderr);
      assert.match(partial.stderr, /partly staged/);
      assert.match(git(root, 'show', ':' + css).stdout, /colro/);
    } finally {
      removeFixture(root);
    }
  },
  integrationTimeout,
);

test(
  'pre-commit checks production CSS and excludes other CSS paths',
  () => {
    const fixture = hookFixture();
    const { root } = fixture;
    const css = 'extension/src/webview/panel.css';
    const excluded = [
      'evals/agent-review/fixtures/invalid.css',
      '.claude/plans/invalid.css',
      'extension/src/webview/nested/invalid.css',
    ];
    try {
      fixture.write(css, 'a { color: red; }\n');
      for (const file of excluded) {
        fixture.write(file, 'a { colro: red; }\n');
      }
      git(root, 'add', '--', css, ...excluded);
      const passed = fixture.run();
      assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    } finally {
      removeFixture(root);
    }
  },
  integrationTimeout,
);

test(
  'pre-commit requires Stylelint only for staged production CSS',
  () => {
    const fixture = hookFixture();
    const { root } = fixture;
    const css = 'extension/src/webview/panel.css';
    try {
      fixture.write(css, 'a { color: red; }\n');
      fixture.write('evals/agent-review/fixtures/invalid.css', 'a { colro: red; }\n');
      git(root, 'add', '--', css, 'evals/agent-review/fixtures/invalid.css');
      fs.unlinkSync(path.join(root, 'node_modules', '.bin', 'stylelint'));
      const missing = fixture.run();
      assert.notEqual(missing.status, 0);
      assert.match(missing.stderr, /stylelint is not installed/);
      git(root, 'rm', '--cached', '--', css);
      const excludedOnly = fixture.run();
      assert.equal(excludedOnly.status, 0, excludedOnly.stdout + excludedOnly.stderr);
    } finally {
      removeFixture(root);
    }
  },
  integrationTimeout,
);

test(
  'pre-commit skips staged symbolic links',
  (context) => {
    const fixture = hookFixture();
    const { root } = fixture;
    const css = 'extension/src/webview/linked.css';
    try {
      fixture.write('target.css', 'a { colro: red; }\n');
      fs.mkdirSync(path.dirname(path.join(root, css)), { recursive: true });
      try {
        fs.symlinkSync(path.join(root, 'target.css'), path.join(root, css), 'file');
      } catch (error) {
        if (error.code === 'EPERM' || error.code === 'EACCES') {
          context.skip('Creating symbolic links requires permission on this host.');
          return;
        }
        throw error;
      }
      git(root, 'add', '--', css);
      const result = fixture.run();
      assert.equal(result.status, 0, result.stdout + result.stderr);
    } finally {
      removeFixture(root);
    }
  },
  integrationTimeout,
);

describe('pre-commit resolves main-worktree tools', () => {
  let fixture;
  let checkout;
  let css;
  beforeAll(() => {
    fixture = hookFixture();
    const { root } = fixture;
    checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-css-checkout-'));
    fs.cpSync(
      path.join(repositoryRoot, 'node_modules', 'stylelint-config-recommended'),
      path.join(root, 'node_modules', 'stylelint-config-recommended'),
      { recursive: true },
    );
    git(root, 'config', 'core.worktree', checkout);
    fs.writeFileSync(path.join(checkout, '.git'), `gitdir: ${path.join(root, '.git').replaceAll('\\', '/')}\n`);
    fs.copyFileSync(path.join(repositoryRoot, '.stylelintrc.cjs'), path.join(checkout, '.stylelintrc.cjs'));
    copyLintLauncher(checkout);
    const manifest = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
    // A script that shares a tool's name must not read as its version.
    manifest.scripts = { oxlint: 'oxlint --deny-warnings', ...manifest.scripts };
    fs.writeFileSync(path.join(checkout, 'package.json'), JSON.stringify(manifest, null, 2));
    fixture.write('.stylelintrc.cjs', "throw new Error('The checkout configuration must be used.');\n");
    assert.equal(fs.existsSync(path.join(checkout, 'node_modules')), false);
    css = path.join(checkout, 'extension', 'src', 'webview', 'panel.css');
    fs.mkdirSync(path.dirname(css), { recursive: true });
  });
  afterAll(() => {
    if (checkout) fs.rmSync(checkout, { recursive: true, force: true });
    if (fixture) fs.rmSync(fixture.root, { recursive: true, force: true });
  });

  test.each(['valid', 'invalid'])(
    'checks %s production CSS',
    (kind) => {
      fs.writeFileSync(css, kind === 'valid' ? 'a { color: red; }\n' : 'a { colro: red; }\n');
      git(checkout, 'add', 'extension/src/webview/panel.css');
      const result = fixture.run(checkout);
      assert.doesNotMatch(result.stderr, /git rev-parse --git-common-dir/);
      if (kind === 'valid') {
        assert.equal(result.status, 0, result.stdout + result.stderr);
      } else {
        assert.notEqual(result.status, 0);
        assert.match(result.stdout + result.stderr, /property-no-unknown/);
      }
    },
    integrationTimeout,
  );

  test.each(['borrowed', 'linked'])(
    'names each %s tool that differs from the version in the checkout, and the folder that owns it',
    (kind) => {
      const link = path.join(checkout, 'node_modules');
      fs.writeFileSync(css, 'a { color: red; }\n');
      git(checkout, 'add', 'extension/src/webview/panel.css');
      const pins = writeToolVersions(fixture.root, '0.0.1');
      try {
        if (kind === 'linked') {
          const type = process.platform === 'win32' ? 'junction' : 'dir';
          fs.symlinkSync(path.join(fixture.root, 'node_modules'), link, type);
        }
        const result = fixture.run(checkout);
        assert.notEqual(result.status, 0, 'pre-commit used tools of another version');
        const lines = result.stderr.split('\n');
        for (const name of ['oxfmt', 'oxlint', 'tsrs']) {
          const line = lines.find((text) => text.startsWith(`pre-commit: ${name} in `));
          assert.ok(line, result.stderr);
          for (const part of [path.basename(fixture.root), 'is 0.0.1,', `needs ${pins[name]}.`])
            assert.ok(line.includes(part), line);
        }
        const steps = lines.find((text) => text.includes('Run npm install in '));
        assert.ok(steps?.includes(path.basename(fixture.root)), result.stderr);
        assert.ok(steps.includes('"Worktree dependencies" in docs/development.md'), steps);
        assert.doesNotMatch(result.stderr, /fix the problems above/);
      } finally {
        if (kind === 'linked') fs.unlinkSync(link);
        writeToolVersions(fixture.root);
      }
    },
    integrationTimeout,
  );
});

test('lint requires the platform tag on each test that a system never runs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-platform-tag-'));
  const cases = {
    skipIf: "test.skipIf(process.platform !== 'win32')('a', () => {});",
    runIf: "test.runIf(os.platform() === 'darwin')('a', () => {});",
    option: "test('a', { tags: ['subprocess'], skip: process.platform === 'win32' }, () => {});",
    if: "if (process.platform === 'win32') test('a', () => {});",
    conditional: "process.platform === 'win32' ? test('a', () => {}) : null;",
    logical: "process.platform !== 'linux' && describe('a', () => {});",
    constant: "const windows = process.platform === 'win32';\ntest.skipIf(!windows)('a', () => {});",
    loop: "for (const name of process.platform === 'win32' ? ['drive'] : []) test(name, () => {});",
    return: "test('a', () => {\n  if (process.platform !== 'win32') return;\n});",
    ternary: "const windows = process.platform === 'win32';\ntest('a', { skip: windows ? 'no' : false }, () => {});",
    list: "const drives = process.platform === 'win32' ? ['drive'] : [];\nfor (const d of drives) test(d, () => {});",
    destructured:
      "test('a', ({ skip }) => {\n  if (process.platform !== 'win32') {\n    skip();\n    return;\n  }\n});",
    hole: "test.skipIf([, 'win32'].includes(process.platform))('a', () => {});",
    held: "const TAGS = ['platform'];\ntest.runIf(process.platform === 'win32')('a', { tags: TAGS }, () => {});",
    spread:
      "const TAGS = ['platform'];\ntest.runIf(process.platform === 'win32')('a', { tags: ['subprocess', ...TAGS] }, () => {});",
    tagged: "test.skipIf(process.platform !== 'win32')('a', { tags: ['subprocess', 'platform'] }, () => {});",
    described:
      "describe('a', { tags: ['platform'] }, () => {\n  test.runIf(process.platform === 'win32')('b', () => {});\n});",
    module: '// @module-' + "tag platform\ntest.runIf(process.platform === 'win32')('a', () => {});",
    other: "test.skipIf(!zstd)('a', () => {});",
    undecided: "test.skipIf(process.platform === 'win32' && !process.env.SystemRoot)('a', () => {});",
    data: "test('a', () => {\n  if (process.platform === 'win32') run();\n});",
    nowhere: "test.runIf(process.platform === 'aix')('a', { tags: ['platform'] }, () => {});",
  };
  try {
    for (const [name, source] of Object.entries(cases))
      fs.writeFileSync(path.join(root, `${name}.test.js`), `${source}\n`);
    fs.writeFileSync(
      path.join(root, '.oxlintrc.json'),
      JSON.stringify({
        plugins: [],
        categories: { correctness: 'off' },
        jsPlugins: [path.join(repositoryRoot, 'scripts', 'lint', 'arc-plugin.mjs')],
        rules: { 'arc/platform-tag': 'error' },
      }),
    );
    const result = runOxlint(['--format', 'unix', '.'], root);
    const reported = [...result.stdout.matchAll(/([\w-]+)\.test\.js:\d+:\d+: (\w+)/g)].map((match) => match.slice(1));
    assert.deepEqual(
      reported.sort(),
      [
        ...[
          ...['conditional', 'constant', 'destructured', 'hole', 'if', 'list', 'logical', 'loop', 'option'],
          ...['return', 'runIf', 'skipIf', 'ternary'],
        ].map((name) => [name, 'A']),
        ['nowhere', 'Windows'],
      ].sort(),
      result.stdout + result.stderr,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the maintained hook filenames are discovered by Oxfmt and Oxlint', () => {
  for (const name of ['pretooluse-snapshot.cjs', 'stop-manifest.cjs']) {
    assert.equal(fs.existsSync(path.join(repositoryRoot, 'plugins', 'arc-hooks', 'scripts', name)), true);
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-tool-scope-'));
  try {
    fs.mkdirSync(path.join(root, 'plugins', 'arc-hooks', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, '.oxfmtrc.json'), '{}');
    fs.writeFileSync(path.join(root, '.oxlintrc.json'), JSON.stringify({ rules: { 'no-debugger': 'error' } }));
    const hooks = ['pretooluse-snapshot.cjs', 'stop-manifest.cjs'];
    for (const hook of hooks) {
      fs.writeFileSync(
        path.join(root, 'plugins', 'arc-hooks', 'scripts', hook),
        'const value={answer:42}; debugger;\n',
      );
    }

    const format = runTool('oxfmt', ['--check', '.'], root);
    assert.notEqual(format.status, 0, 'Oxfmt skipped a maintained .cjs hook path');
    for (const hook of hooks) {
      assert.ok((format.stdout + format.stderr).includes(hook));
    }

    const lint = runOxlint(['--deny-warnings', '.'], root);
    assert.notEqual(lint.status, 0, 'Oxlint skipped a maintained .cjs hook path');
    for (const hook of hooks) {
      assert.ok((lint.stdout + lint.stderr).includes(hook));
    }
  } finally {
    removeFixture(root);
  }
});
