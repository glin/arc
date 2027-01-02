import { normalizeContext, unavailableContext } from '../domain/context-detail.ts';
import { test } from 'vitest';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test('selection paint replies retain their identity and reject malformed or reversed stamps', () => {
  const message = { type: 'selectionPainted', id: 1, sessionId: 'selected', receivedAt: 100, paintedAt: 120 };
  assert.deepEqual(parsePanelToHost(message), message);
  const seen: string[] = [];
  dispatchPanelToHost(parsePanelToHost(message)!, panelRecorder(seen));
  assert.deepEqual(seen, ['selectionPainted']);
  for (const fields of [
    { id: -1 },
    { id: 1.5 },
    { receivedAt: NaN },
    { paintedAt: Infinity },
    { paintedAt: 90 },
    { paintedAt: undefined },
    { reason: 'replaced' },
    { sessionId: null },
    { paintedAt: undefined, reason: 'unknown' },
  ])
    assert.equal(parsePanelToHost({ ...message, ...fields }), null);
  for (const reason of ['replaced', 'unsettled', 'rows-gap']) {
    assert.deepEqual(parsePanelToHost({ ...message, paintedAt: undefined, reason }), {
      ...message,
      paintedAt: undefined,
      reason,
    });
  }
});

test('response file citations retain their typed literal destination at the host boundary', () => {
  for (const path of ['C:/outside/file%20.csv#L10', '/outside/file:10']) {
    const message = { type: 'openLink', destination: { kind: 'fileCitation', path }, beside: true };
    assert.deepEqual(parsePanelToHost(message), message);
  }
  for (const destination of [
    null,
    {},
    { kind: 'fileCitation' },
    { kind: 'fileCitation', path: 4 },
    { kind: 'url', path: '/a' },
  ])
    assert.equal(parsePanelToHost({ type: 'openLink', destination }), null);
  assert.equal(
    parsePanelToHost({ type: 'openLink', destination: { kind: 'fileCitation', path: '/a' }, href: '/b' }),
    null,
  );
});

test('link menus retain their invocation token and typed destination at the host boundary', () => {
  for (const destination of [
    { kind: 'url', url: 'https://localhost:3000/a?x=1#part' },
    { kind: 'path', path: 'report.html' },
    { kind: 'fileCitation', path: '/report.html#L10' },
  ]) {
    const message = { type: 'armLinkMenu', token: 'invocation', destination };
    assert.deepEqual(parsePanelToHost(message), message);
  }
  for (const token of [null, '', 2, 'x'.repeat(129)])
    assert.equal(parsePanelToHost({ type: 'armLinkMenu', token, destination: { kind: 'path', path: 'a.html' } }), null);
  for (const destination of [null, {}, { kind: 'url', url: 'https:///report.html' }, { kind: 'path', path: 1 }])
    assert.equal(parsePanelToHost({ type: 'armLinkMenu', token: 'menu', destination }), null);
});

test('a link icon request bounds its path, and an answer keeps only a whole icon', () => {
  for (const path of [undefined, 7, '', 'x'.repeat(MAX_LINK_ICON_PATH + 1)]) {
    assert.equal(parsePanelToHost({ type: 'linkIcon', path }), null);
  }
  const longest = { type: 'linkIcon', path: 'x'.repeat(MAX_LINK_ICON_PATH) };
  assert.deepEqual(parsePanelToHost(longest), longest);
  const glyph = { character: 'B', font: 'arc-icon-0', size: '150%', colour: '#519aba' };
  const whole = { type: 'linkIcon', path: 'a.ts', icon: { glyph } };
  assert.deepEqual(parseHostToPanel(whole), whole);
  for (const icon of [undefined, null, 'x', {}, { image: 7 }, { glyph: { ...glyph, font: 7 } }]) {
    assert.deepEqual(parseHostToPanel({ type: 'linkIcon', path: 'a.ts', icon }), {
      type: 'linkIcon',
      path: 'a.ts',
      icon: null,
    });
  }
  assert.equal(parseHostToPanel({ type: 'linkIcon', icon: null }), null);
});

test('response session navigation retains its explicit marker and rejects malformed markers', () => {
  const message = { type: 'showSession', session: 'saved-id', responseLink: true };
  assert.deepEqual(parsePanelToHost(message), message);
  for (const responseLink of [false, 'true', 1, null])
    assert.equal(parsePanelToHost({ ...message, responseLink }), null);
  assert.deepEqual(parsePanelToHost({ type: 'showSession', session: 'row-id' }), {
    type: 'showSession',
    session: 'row-id',
  });
});

test('HTML export requires its initiating saved session and dispatches that identity', () => {
  for (const session of [undefined, null, 7, ''])
    assert.equal(parsePanelToHost({ type: 'exportSession', session }), null);
  const request = parsePanelToHost({ type: 'exportSession', session: 'initiating-session' });
  assert.deepEqual(request, { type: 'exportSession', session: 'initiating-session' });
  const seen: string[] = [];
  dispatchPanelToHost(request!, panelRecorder(seen));
  assert.deepEqual(seen, ['exportSession']);
});

test('visibility messages reject invalid state and revision values', () => {
  assert.deepEqual(parseHostToPanel({ type: 'visibility', visible: false, revision: 1 }), {
    type: 'visibility',
    visible: false,
    revision: 1,
  });
  for (const revision of [-1, 1.5, Infinity, NaN, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(parseHostToPanel({ type: 'visibility', visible: true, revision }), null);
  }
  assert.equal(parseHostToPanel({ type: 'visibility', visible: 'false', revision: 1 }), null);
  const seen: string[] = [];
  dispatchHostToPanel({ type: 'visibility', visible: true, revision: 2 }, hostRecorder(seen));
  assert.deepEqual(seen, ['visibility']);
});
import {
  HostToPanel,
  HostToPanelHandlers,
  PanelToHost,
  PanelToHostHandlers,
  dispatchHostToPanel,
  dispatchPanelToHost,
  parseHostToPanel,
  MAX_LINK_ICON_PATH,
  parsePanelToHost,
  USAGE_COUNT_LIMIT,
  USAGE_MESSAGE_ENTRIES,
  USAGE_NAME_LIMIT,
} from './protocol.ts';

const LIVE_FILE: Extract<HostToPanel, { type: 'live' }>['live'][number]['files'][number] = {
  id: 'file-1',
  label: 'notes.txt',
  name: 'notes.txt, document, 1 KB',
  size: 1024,
  preview: null,
  kind: 'document',
  stem: 'notes',
  ext: '.txt',
  sizeLabel: '1 KB',
};

const PIN_VALUES = { agent: 'claude', model: 'sonnet', effort: '', permissionMode: '' } as const;
const PIN_SAVE_ATTEMPT = 'a'.repeat(32);
const PIN_SAVE = {
  type: 'savePinnedSetup',
  id: 'migrated-id',
  original: PIN_VALUES,
  values: { ...PIN_VALUES, permissionMode: 'plan' },
  attempt: PIN_SAVE_ATTEMPT,
} as const;
const UNPIN = { type: 'unpinSetup', id: PIN_SAVE.id, values: PIN_VALUES } as const;

test('setup actions preserve displayed project ownership across parsing', () => {
  for (const message of [
    { type: 'newSession', request: { kind: 'row', key: 'recent:0' }, owner: 'A' },
    {
      type: 'pinSetup',
      request: { kind: 'custom', agent: 'claude', model: '', effort: '', permissionMode: '' },
      owner: 'A',
    },
    { type: 'newSession', request: { kind: 'row', key: 'pin:migrated-id', values: PIN_VALUES }, owner: 'A' },
    { type: 'newSession', owner: 'A', firstProject: 1 },
    { ...UNPIN, owner: 'A' },
    { ...PIN_SAVE, owner: 'A' },
  ]) {
    assert.deepEqual(parsePanelToHost(message), message);
    assert.equal(parsePanelToHost({ ...message, owner: 7 }), null);
  }
});

test('startup progress accepts known-source counters and rejects invalid totals', () => {
  const message = { type: 'startupProgress', generation: 1, epoch: 'accepted', sequence: 2, completed: 3, known: 4 };
  assert.deepEqual(parseHostToPanel(message), message);
  for (const added of [{ complete: true }, { failed: true }, { complete: true, firstProject: 1 }, { firstProject: 1 }])
    assert.deepEqual(parseHostToPanel({ ...message, ...added }), { ...message, ...added });
  for (const changed of [
    { complete: 'true' },
    { failed: 1 },
    { firstProject: 0 },
    { completed: 5 },
    { completed: -1 },
    { sequence: 1.5 },
    { known: NaN },
  ])
    assert.equal(parseHostToPanel({ ...message, ...changed }), null);
});

const LIVE: Extract<HostToPanel, { type: 'live' }>['live'][number] = {
  kind: 'prompt',
  state: 'running',
  tone: 'running',
  relative: 'now',
  absolute: 'now',
  agent: 'Claude',
  model: 'Opus',
  label: 'Claude, running',
  headline: 'Review this',
  status: 'Running',
  reply: 'Working',
  at: 1,
  since: 1,
  dismissLabel: '',
  dismissName: '',
  dismissControl: '',
  restoreLabel: '',
  restoreName: '',
  restoreControl: '',
  reason: '',
  files: [LIVE_FILE],
};

const LABEL_ROW: Extract<HostToPanel, { type: 'labelEditor' }>['rows'][number] = {
  name: 'perf',
  count: 1,
  countName: '1 session',
  applied: true,
};

const PATH_ROW: Extract<HostToPanel, { type: 'pathCompletion' }>['rows'][number] = {
  name: 'work',
  directory: true,
  label: 'work/',
  accessibleName: 'Folder work/',
  completion: '~/Projects/work/',
};

const VIEW_ROW: Extract<PanelToHost, { type: 'setViews' }>['views'][number] = {
  id: 'v1',
  name: 'Perf work',
  query: 'label:perf',
  archived: true,
};

// A saved filter retaining the legacy lens field, which the parser accepts.
const RAIL_FILTER_ROW: Extract<PanelToHost, { type: 'setRailFilters' }>['railFilters'][number] & { lens?: unknown } = {
  id: 'f1',
  name: 'Needs costs',
  query: 'is:unread cost:>5',
  sort: 'cost-desc',
  lens: 'active',
};

const RAIL: Extract<HostToPanel, { type: 'rail' }> = {
  type: 'rail',
  rail: [],
  stats: {},
  labels: [],
  views: [],
  railFilters: [],
  hidden: [],
  pinnedTop: [],
  sessionAdoptions: [],
};

const RENDER: Extract<HostToPanel, { type: 'render' }> = {
  type: 'render',
  cards: [],
  sessions: [],
  rail: [],
  stats: {},
  hidden: [],
  pinnedTop: [],
  comments: [],
  bookmarks: [],
  usage: null,
  labels: [],
  views: [VIEW_ROW],
  railFilters: [RAIL_FILTER_ROW],
  iconFonts: [],
  showing: null,
  sessionAdoptions: [],
  maxSessions: 1,
  olderHistory: null,
  projectSpend: null,
  diagnosis: null,
  startup: null,
  timelineLayout: { cardLayout: 'compact', promptPosition: 'above', response: 'latest' },
  autoCompact: { whenIdle: false, idleMinimum: 150_000 },
};

const SELECTION: Extract<HostToPanel, { type: 'selection' }> = {
  type: 'selection',
  cards: [],
  sessions: [],
  rail: [],
  stats: {},
  replaces: ['s1', 's2'],
  showing: 's2',
  olderHistory: null,
  diagnosis: null,
  usage: null,
  startup: null,
};

// An unavailable context reply with valid request identity.
const CONTEXT_DETAIL = unavailableContext({
  session: 's1',
  request: 1,
  generation: 0,
  provider: 'claude',
  model: 'opus',
  source: 'child',
});
// Valid host messages and their parsed results cover every variant through the typed handler count.
const HOST: Array<{ raw: unknown; parsed: HostToPanel }> = [
  {
    raw: {
      type: 'readerDocument',
      readerPageId: 'a'.repeat(32),
      documentId: 'b'.repeat(32),
      challenge: 'c'.repeat(32),
    },
    parsed: {
      type: 'readerDocument',
      readerPageId: 'a'.repeat(32),
      documentId: 'b'.repeat(32),
      challenge: 'c'.repeat(32),
    },
  },
  {
    raw: { type: 'readerReadAdmission', id: 'page:1', admitted: true },
    parsed: { type: 'readerReadAdmission', id: 'page:1', admitted: true },
  },
  {
    raw: { type: 'applySessionFilter', request: 'one', query: '', deadline: 1000 },
    parsed: { type: 'applySessionFilter', request: 'one', query: '', deadline: 1000 },
  },
  { raw: { type: 'health', sequence: 1 }, parsed: { type: 'health', sequence: 1 } },
  {
    raw: { type: 'visibility', visible: false, revision: 1 },
    parsed: { type: 'visibility', visible: false, revision: 1 },
  },
  {
    raw: {
      type: 'queryContext',
      queryContext: {
        identities: [{ sessionId: 's1', agent: 'claude' }],
        coverage: 'complete',
        scope: '[]',
        revision: 'r',
      },
    },
    parsed: {
      type: 'queryContext',
      queryContext: {
        identities: [{ sessionId: 's1', agent: 'claude' }],
        coverage: 'complete',
        scope: '[]',
        revision: 'r',
      },
    },
  },
  {
    raw: { type: 'startupProgress', generation: 1, epoch: 'epoch', sequence: 2, completed: 3, known: 4 },
    parsed: { type: 'startupProgress', generation: 1, epoch: 'epoch', sequence: 2, completed: 3, known: 4 },
  },
  { raw: { type: 'firstProjectInvalidated', epoch: 1 }, parsed: { type: 'firstProjectInvalidated', epoch: 1 } },
  { raw: { type: 'promptRecovery', submittedPrompts: [] }, parsed: { type: 'promptRecovery', submittedPrompts: [] } },
  { raw: { type: 'requestPromptRecovery', request: 'r' }, parsed: { type: 'requestPromptRecovery', request: 'r' } },
  { raw: { type: 'contextDetail', detail: CONTEXT_DETAIL }, parsed: { type: 'contextDetail', detail: CONTEXT_DETAIL } },
  { raw: { type: 'focusProjectSpend' }, parsed: { type: 'focusProjectSpend' } },
  { raw: { type: 'openLauncher', custom: true }, parsed: { type: 'openLauncher', custom: true } },
  {
    raw: { type: 'savePinnedSetupResult', attempt: PIN_SAVE_ATTEMPT, saved: false },
    parsed: { type: 'savePinnedSetupResult', attempt: PIN_SAVE_ATTEMPT, saved: false },
  },
  {
    raw: { type: 'linkIcon', path: 'src/a.ts', icon: { image: 'theme.svg', extra: 1 } },
    parsed: { type: 'linkIcon', path: 'src/a.ts', icon: { image: 'theme.svg' } },
  },
  { raw: { type: 'linkIconsChanged' }, parsed: { type: 'linkIconsChanged' } },
  {
    raw: { type: 'layout', layout: { cardLayout: 'one-column', promptPosition: 'below', response: 'replies' } },
    parsed: { type: 'layout', layout: { cardLayout: 'one-column', promptPosition: 'below', response: 'replies' } },
  },
  {
    raw: { type: 'autoCompact', autoCompact: { whenIdle: true, idleMinimum: 175_000, extra: 1 } },
    parsed: { type: 'autoCompact', autoCompact: { whenIdle: true, idleMinimum: 175_000 } },
  },
  {
    raw: { type: 'labelEditor', session: 's1', heading: 'Labels for one', rows: [LABEL_ROW] },
    parsed: { type: 'labelEditor', session: 's1', heading: 'Labels for one', rows: [LABEL_ROW] },
  },
  { raw: { type: 'labelsChanged', session: 's1' }, parsed: { type: 'labelsChanged', session: 's1' } },
  { raw: { type: 'openLabelEditor', session: 's1' }, parsed: { type: 'openLabelEditor', session: 's1' } },
  {
    raw: { type: 'openViewEditor', view: 'v1', mode: 'rename' },
    parsed: { type: 'openViewEditor', view: 'v1', mode: 'rename' },
  },
  {
    raw: { type: 'openSessionRename', session: 's1', title: 'Full name' },
    parsed: { type: 'openSessionRename', session: 's1', title: 'Full name' },
  },
  {
    raw: { type: 'sessionRenameResult', session: 's1', request: 3, title: 'Full name', error: '' },
    parsed: { type: 'sessionRenameResult', session: 's1', request: 3, title: 'Full name', error: '' },
  },
  { raw: { type: 'focusComposer', session: 's1' }, parsed: { type: 'focusComposer', session: 's1' } },
  {
    raw: { type: 'pathCompletion', session: 's1', request: 1, token: '~/Projects/wo', caret: 12, rows: [PATH_ROW] },
    parsed: { type: 'pathCompletion', session: 's1', request: 1, token: '~/Projects/wo', caret: 12, rows: [PATH_ROW] },
  },
  {
    raw: { type: 'insertPrompt', session: 's1', text: 'src/a.ts' },
    parsed: { type: 'insertPrompt', session: 's1', text: 'src/a.ts' },
  },
  {
    raw: { type: 'fileStaging', session: 's1', token: 't1', pending: true },
    parsed: { type: 'fileStaging', session: 's1', token: 't1', pending: true },
  },
  {
    raw: { type: 'fileStagingRejected', session: 's1', token: 't1' },
    parsed: { type: 'fileStagingRejected', session: 's1', token: 't1' },
  },
  {
    raw: { type: 'usage', usage: { bars: [] } },
    parsed: { type: 'usage', usage: { bars: [] } } as unknown as HostToPanel,
  },
  {
    raw: { type: 'askRejected', session: 's1', id: 'a1' },
    parsed: { type: 'askRejected', session: 's1', id: 'a1' },
  },
  {
    raw: { type: 'projectSpend', projectSpend: { total: 1 } },
    parsed: { type: 'projectSpend', projectSpend: { total: 1 } } as unknown as HostToPanel,
  },
  {
    raw: { type: 'live', session: 's1', live: [LIVE] },
    parsed: { type: 'live', session: 's1', live: [LIVE] },
  },
  {
    raw: { type: 'readState', state: { revision: 1, read: ['s1:10'], readTo: { s1: 10 }, since: 0, agentRead: [] } },
    parsed: { type: 'readState', state: { revision: 1, read: ['s1:10'], readTo: { s1: 10 }, since: 0, agentRead: [] } },
  },
  {
    raw: { type: 'activity', session: 's1', card: { key: 's1:1' } },
    parsed: { type: 'activity', session: 's1', card: { key: 's1:1' } } as unknown as HostToPanel,
  },
  {
    raw: {
      type: 'rail',
      rail: [],
      stats: {},
      labels: [],
      views: [VIEW_ROW],
      railFilters: [RAIL_FILTER_ROW],
      sessionAdoptions: [{ provisional: 'draft:s1', durable: 's1' }],
      hidden: ['s2'],
      pinnedTop: ['s1'],
      rows: { revision: 2, base: 1, railOrder: { head: 1, tail: 0, ids: ['s1'] }, statsRemoved: ['s2'] },
    },
    parsed: {
      type: 'rail',
      rail: [],
      stats: {},
      labels: [],
      views: [VIEW_ROW],
      railFilters: [RAIL_FILTER_ROW],
      sessionAdoptions: [{ provisional: 'draft:s1', durable: 's1' }],
      hidden: ['s2'],
      pinnedTop: ['s1'],
      rows: { revision: 2, base: 1, railOrder: { head: 1, tail: 0, ids: ['s1'] }, statsRemoved: ['s2'] },
    },
  },
  { raw: { type: 'openPick', control: 'model' }, parsed: { type: 'openPick', control: 'model' } },
  {
    raw: { type: 'takeDraft', session: 's1', text: 'hello' },
    parsed: { type: 'takeDraft', session: 's1', text: 'hello' },
  },
  {
    raw: { type: 'takeQueuedDraft', session: 's1', text: 'hello', revision: 3, value: 'q1', whenEmpty: 'ask' },
    parsed: { type: 'takeQueuedDraft', session: 's1', text: 'hello', revision: 3, value: 'q1', whenEmpty: 'ask' },
  },
  {
    raw: { type: 'restoreDraft', session: 's1', text: 'hello', revision: 3, notice: 'Not sent.' },
    parsed: { type: 'restoreDraft', session: 's1', text: 'hello', revision: 3, notice: 'Not sent.' },
  },
  { raw: { type: 'notes', comments: [] }, parsed: { type: 'notes', comments: [] } },
  { raw: { type: 'bookmarks', bookmarks: [] }, parsed: { type: 'bookmarks', bookmarks: [] } },
  {
    raw: { type: 'turnReveal', session: 's1', request: 'r1', outcome: 'absent' },
    parsed: { type: 'turnReveal', session: 's1', request: 'r1', outcome: 'absent' },
  },
  { raw: { type: 'openComment', key: 's1:1' }, parsed: { type: 'openComment', key: 's1:1' } },
  {
    raw: { type: 'sendSelectedText', key: 's1:1', copyLabels: true },
    parsed: { type: 'sendSelectedText', key: 's1:1', copyLabels: true },
  },
  {
    raw: { type: 'setRead', key: 's1:1', read: true },
    parsed: { type: 'setRead', key: 's1:1', read: true },
  },
  { raw: { type: 'forgetState', since: 17 }, parsed: { type: 'forgetState', since: 17 } },
  {
    raw: { type: 'setSessionRead', session: 's1', read: false },
    parsed: { type: 'setSessionRead', session: 's1', read: false },
  },
  {
    raw: { type: 'setSessionArchived', session: 's1', archived: true },
    parsed: { type: 'setSessionArchived', session: 's1', archived: true },
  },
  {
    raw: { type: 'setSessionPinned', session: 's1', pinned: true },
    parsed: { type: 'setSessionPinned', session: 's1', pinned: true },
  },
  {
    raw: { type: 'setSessionTurnsOpen', session: 's1', open: true },
    parsed: { type: 'setSessionTurnsOpen', session: 's1', open: true },
  },
  {
    raw: { type: 'setComposerHidden', hidden: true },
    parsed: { type: 'setComposerHidden', hidden: true },
  },
  {
    raw: { type: 'results', query: 'label:perf', hits: [], scope: 'workspace' },
    parsed: { type: 'results', query: 'label:perf', hits: [], scope: 'workspace' },
  },
  { raw: SELECTION, parsed: SELECTION },
  { raw: RENDER, parsed: RENDER },
];

const PANEL: Array<{ raw: Record<string, unknown>; parsed: PanelToHost }> = [
  {
    raw: {
      type: 'readerRead',
      operation: { id: 'tab:1', namespace: 'browser', observedRevision: 0, action: 'reset', since: 10 },
    },
    parsed: {
      type: 'readerRead',
      operation: { id: 'tab:1', observedRevision: 0, action: 'reset', since: 10 },
    },
  },
  {
    raw: { type: 'sessionFilterApplied', request: 'one', state: {} },
    parsed: { type: 'sessionFilterApplied', request: 'one', state: {} },
  },
  { raw: { type: 'exportSession', session: 's1' }, parsed: { type: 'exportSession', session: 's1' } },
  { raw: { type: 'health', sequence: 1 }, parsed: { type: 'health', sequence: 1 } },
  {
    raw: { type: 'requestDefaults', agent: 'claude', model: '' },
    parsed: { type: 'requestDefaults', agent: 'claude', model: '' },
  },
  {
    raw: { type: 'importPromptRecovery', submittedPrompts: [], request: 'r' },
    parsed: { type: 'importPromptRecovery', submittedPrompts: [], request: 'r' },
  },
  {
    raw: { type: 'contextDetail', session: 's1', request: 1, generation: 0 },
    parsed: { type: 'contextDetail', session: 's1', request: 1, generation: 0 },
  },
  { raw: { type: 'ready', readerPageId: 'a'.repeat(32) }, parsed: { type: 'ready', readerPageId: 'a'.repeat(32) } },
  { raw: { type: 'rowsGap' }, parsed: { type: 'rowsGap' } },
  {
    raw: { type: 'painted', generation: 3, stage: 'firstCard' },
    parsed: { type: 'painted', generation: 3, stage: 'firstCard' },
  },
  {
    raw: { type: 'painted', generation: 3, stage: 'railReady', usableRows: true, paintedAt: 4000 },
    parsed: { type: 'painted', generation: 3, stage: 'railReady', usableRows: true, paintedAt: 4000 },
  },
  ...[NaN, Infinity, '4000'].map((paintedAt) => ({
    raw: { type: 'painted', generation: 3, stage: 'firstCard', paintedAt },
    parsed: { type: 'painted' as const, generation: 3, stage: 'firstCard' as const },
  })),
  {
    raw: { type: 'selectionPainted', id: 1, sessionId: 's1', receivedAt: 100, paintedAt: 120 },
    parsed: { type: 'selectionPainted', id: 1, sessionId: 's1', receivedAt: 100, paintedAt: 120 },
  },
  { raw: { type: 'initialize' }, parsed: { type: 'initialize' } },
  { raw: { type: 'developmentReload' }, parsed: { type: 'developmentReload' } },
  { raw: { type: 'refresh' }, parsed: { type: 'refresh' } },
  {
    raw: { type: 'pathCompletion', session: 's1', request: 1, token: '~/Projects/wo', caret: 12 },
    parsed: { type: 'pathCompletion', session: 's1', request: 1, token: '~/Projects/wo', caret: 12 },
  },
  {
    raw: { type: 'perf', kind: 'render', ms: 12.5 },
    parsed: { type: 'perf', kind: 'render', ms: 12.5 },
  },
  { raw: { type: 'goBack' }, parsed: { type: 'goBack' } },
  { raw: { type: 'goForward' }, parsed: { type: 'goForward' } },
  {
    raw: { type: 'newSession', request: { kind: 'row', key: 'current' } },
    parsed: { type: 'newSession', request: { kind: 'row', key: 'current' } },
  },
  {
    raw: {
      type: 'pinSetup',
      request: {
        kind: 'row',
        key: 'recent:2',
        values: { agent: 'claude', model: 'opus', effort: 'high', permissionMode: 'default' },
      },
    },
    parsed: {
      type: 'pinSetup',
      request: {
        kind: 'row',
        key: 'recent:2',
        values: { agent: 'claude', model: 'opus', effort: 'high', permissionMode: 'default' },
      },
    },
  },
  { raw: UNPIN, parsed: UNPIN },
  { raw: PIN_SAVE, parsed: PIN_SAVE },
  {
    raw: { type: 'refreshUsage', agent: null, force: true },
    parsed: { type: 'refreshUsage', agent: null, force: true },
  },
  {
    raw: { type: 'openControl', control: 'mcp', session: 'draft-1' },
    parsed: { type: 'openControl', control: 'mcp', session: 'draft-1' },
  },
  {
    raw: {
      type: 'pick',
      control: 'model',
      agent: 'claude',
      session: 's1',
      model: 'opus',
      value: 'sonnet',
    },
    parsed: {
      type: 'pick',
      control: 'model',
      agent: 'claude',
      session: 's1',
      model: 'opus',
      value: 'sonnet',
    },
  },
  {
    raw: { type: 'draft', text: 'hi', keep: 'hi there', session: 's1' },
    parsed: { type: 'draft', text: 'hi', keep: 'hi there', session: 's1' },
  },
  {
    raw: { type: 'answerAsk', session: 's1', id: 'a1', answer: { decision: 'allow' } },
    parsed: { type: 'answerAsk', session: 's1', id: 'a1', answer: { decision: 'allow' } },
  },
  {
    raw: { type: 'beginFileStaging', session: 's1', token: 't1' },
    parsed: { type: 'beginFileStaging', session: 's1', token: 't1' },
  },
  {
    raw: {
      type: 'dropUris',
      session: 's1',
      types: ['resourceurls', 7],
      values: [
        { type: 'resourceurls', data: '[]' },
        { type: 'codeeditors', data: 5 },
      ],
    },
    parsed: {
      type: 'dropUris',
      session: 's1',
      types: ['resourceurls'],
      values: [{ type: 'resourceurls', data: '[]' }],
    },
  },
  {
    raw: { type: 'attachFiles', session: 's1', token: 't1', clipboard: true, files: [] },
    parsed: { type: 'attachFiles', session: 's1', token: 't1', clipboard: true, files: [] },
  },
  {
    raw: { type: 'fileReadError', session: 's1', token: 't1', name: 'one.png' },
    parsed: { type: 'fileReadError', session: 's1', token: 't1', name: 'one.png' },
  },
  {
    raw: {
      type: 'fileRejected',
      session: 's1',
      code: 'file-size',
      name: 'one.png',
      size: 900,
      rejected: 2,
    },
    parsed: {
      type: 'fileRejected',
      session: 's1',
      code: 'file-size',
      name: 'one.png',
      size: 900,
      rejected: 2,
    },
  },
  {
    raw: { type: 'removeFile', session: 's1', value: 'f1' },
    parsed: { type: 'removeFile', session: 's1', value: 'f1' },
  },
  {
    raw: { type: 'sendPrompt', text: 'go', session: 's1', revision: 2 },
    parsed: { type: 'sendPrompt', text: 'go', session: 's1', revision: 2 },
  },
  { raw: { type: 'compact', session: 's1' }, parsed: { type: 'compact', session: 's1' } },
  {
    raw: { type: 'compactWhenIdle', session: 's1', on: true, press: 7 },
    parsed: { type: 'compactWhenIdle', session: 's1', on: true, press: 7 },
  },
  {
    raw: { type: 'cancelCompaction', session: 's1', at: 123 },
    parsed: { type: 'cancelCompaction', session: 's1', at: 123 },
  },
  {
    raw: { type: 'dismissLive', session: 's1', kind: 'reply' },
    parsed: { type: 'dismissLive', session: 's1', kind: 'reply' },
  },
  {
    raw: { type: 'restoreLive', session: 's1', kind: 'reply' },
    parsed: { type: 'restoreLive', session: 's1', kind: 'reply' },
  },
  { raw: { type: 'stopTurn', session: 's1' }, parsed: { type: 'stopTurn', session: 's1' } },
  {
    raw: { type: 'dequeue', value: 'q1', session: 's1' },
    parsed: { type: 'dequeue', value: 'q1', session: 's1' },
  },
  {
    raw: { type: 'editQueued', value: 'q1', session: 's1', revision: 4 },
    parsed: { type: 'editQueued', value: 'q1', session: 's1', revision: 4 },
  },
  {
    raw: { type: 'acceptQueuedEdit', value: 'q1', session: 's1', revision: 4, currentRevision: 5, accepted: true },
    parsed: { type: 'acceptQueuedEdit', value: 'q1', session: 's1', revision: 4, currentRevision: 5, accepted: true },
  },
  { raw: { type: 'copy', text: 'words' }, parsed: { type: 'copy', text: 'words' } },
  {
    raw: { type: 'note', note: { op: 'write', note: { id: 'n1' } } },
    parsed: { type: 'note', note: { op: 'write', note: { id: 'n1' } } },
  },
  { raw: { type: 'noteEdit', session: 's1' }, parsed: { type: 'noteEdit', session: 's1' } },
  {
    raw: { type: 'armSelectedText', session: 's1', key: 's1:1' },
    parsed: { type: 'armSelectedText', session: 's1', key: 's1:1' },
  },
  {
    raw: { type: 'selectedTextHandoff', session: 's1', key: 's1:1', text: 'selected', copyLabels: false },
    parsed: { type: 'selectedTextHandoff', session: 's1', key: 's1:1', text: 'selected', copyLabels: false },
  },
  {
    raw: { type: 'armLinkMenu', token: 'menu', destination: { kind: 'path', path: 'a.html' } },
    parsed: { type: 'armLinkMenu', token: 'menu', destination: { kind: 'path', path: 'a.html' } },
  },
  { raw: { type: 'linkIcon', path: 'src/a.ts' }, parsed: { type: 'linkIcon', path: 'src/a.ts' } },
  {
    raw: { type: 'armSessionMenu', session: 's1' },
    parsed: { type: 'armSessionMenu', session: 's1' },
  },
  { raw: { type: 'armComposer' }, parsed: { type: 'armComposer' } },
  { raw: { type: 'showReaderParent', session: 's1' }, parsed: { type: 'showReaderParent', session: 's1' } },
  { raw: { type: 'showSession', session: 's1' }, parsed: { type: 'showSession', session: 's1' } },
  {
    raw: {
      type: 'showSession',
      session: 's1',
      responseLink: true,
      turn: { startedAt: 5, promptId: 'p1', request: 'r1' },
    },
    parsed: {
      type: 'showSession',
      session: 's1',
      responseLink: true,
      turn: { startedAt: 5, promptId: 'p1', request: 'r1' },
    },
  },
  {
    raw: { type: 'showSession', session: 's1', turn: { startedAt: 5, promptId: 'p1', request: 'r1' } },
    parsed: { type: 'showSession', session: 's1', turn: { startedAt: 5, promptId: 'p1', request: 'r1' } },
  },
  {
    raw: { type: 'showSession', session: 's1', turn: { startedAt: 5, request: 'r1' } },
    parsed: { type: 'showSession', session: 's1', turn: { startedAt: 5, request: 'r1' } },
  },
  { raw: { type: 'labelEditor', session: 's1' }, parsed: { type: 'labelEditor', session: 's1' } },
  {
    raw: { type: 'setLabels', session: 's1', names: ['perf', 'ui'] },
    parsed: { type: 'setLabels', session: 's1', names: ['perf', 'ui'] },
  },
  {
    raw: { type: 'setViews', views: [VIEW_ROW] },
    parsed: { type: 'setViews', views: [VIEW_ROW] },
  },
  {
    raw: { type: 'renameSession', session: 's1', request: 3, title: 'Full name' },
    parsed: { type: 'renameSession', session: 's1', request: 3, title: 'Full name' },
  },
  {
    raw: { type: 'setRailFilters', railFilters: [RAIL_FILTER_ROW] },
    parsed: { type: 'setRailFilters', railFilters: [RAIL_FILTER_ROW] },
  },
  {
    raw: { type: 'sessionMembership', action: 'pin', session: 's1', openPinned: true },
    parsed: { type: 'sessionMembership', action: 'pin', session: 's1', openPinned: true },
  },
  {
    raw: { type: 'setLayout', key: 'cardLayout', value: 'two-columns' },
    parsed: { type: 'setLayout', key: 'cardLayout', value: 'two-columns' },
  },
  {
    raw: { type: 'setAutoCompact', key: 'idleMinimum', value: 200_000 },
    parsed: { type: 'setAutoCompact', key: 'idleMinimum', value: 200_000 },
  },
  { raw: { type: 'openSettings', extra: 1 }, parsed: { type: 'openSettings' } },
  {
    raw: { type: 'saveState', state: { open: ['s1:1'] } },
    parsed: { type: 'saveState', state: { open: ['s1:1'] } },
  },
  {
    raw: { type: 'panelUsageMetrics', counts: { 'key:Ctrl+Enter': 2, 'view:sort=cost-desc': 1 }, queries: ['label:x'] },
    parsed: {
      type: 'panelUsageMetrics',
      counts: { 'key:Ctrl+Enter': 2, 'view:sort=cost-desc': 1 },
      queries: ['label:x'],
    },
  },
  { raw: { type: 'search', text: 'label:perf' }, parsed: { type: 'search', text: 'label:perf' } },
  {
    raw: { type: 'revealTurn', session: 's1', startedAt: 5, promptId: 'p1', request: 'r1' },
    parsed: { type: 'revealTurn', session: 's1', startedAt: 5, promptId: 'p1', request: 'r1' },
  },
  { raw: { type: 'stopReveal', request: 'r1' }, parsed: { type: 'stopReveal', request: 'r1' } },
  {
    raw: { type: 'pointBookmark', turn: { session: 's1', startedAt: 5, promptId: 'p1' } },
    parsed: { type: 'pointBookmark', turn: { session: 's1', startedAt: 5, promptId: 'p1' } },
  },
  { raw: { type: 'pointBookmark', turn: null }, parsed: { type: 'pointBookmark', turn: null } },
  {
    raw: { type: 'pointTurnLink', turn: { session: 's1', startedAt: 5, promptId: 'p1' } },
    parsed: { type: 'pointTurnLink', turn: { session: 's1', startedAt: 5, promptId: 'p1' } },
  },
  { raw: { type: 'pointTurnLink', turn: null }, parsed: { type: 'pointTurnLink', turn: null } },
  {
    raw: { type: 'bookmark', change: { op: 'set', sessionId: 's1', startedAt: 5, headline: 'Done' } },
    parsed: { type: 'bookmark', change: { op: 'set', sessionId: 's1', startedAt: 5, headline: 'Done' } },
  },
  {
    raw: { type: 'loadOlder', session: 's1', token: 's1:0:40' },
    parsed: { type: 'loadOlder', session: 's1', token: 's1:0:40' },
  },
  {
    raw: { type: 'loadOlder', session: 's1', token: 's1:far:7:0', part: 7, auto: true },
    parsed: { type: 'loadOlder', session: 's1', token: 's1:far:7:0', part: 7, auto: true },
  },
  {
    raw: { type: 'openLink', href: './notes.md', beside: true },
    parsed: { type: 'openLink', href: './notes.md', beside: true },
  },
  {
    raw: { type: 'openDirectory', path: '/Trees/é space#L10:42' },
    parsed: { type: 'openDirectory', path: '/Trees/é space#L10:42' },
  },
  {
    raw: { type: 'openVisualization', path: 'chart.html' },
    parsed: { type: 'openVisualization', path: 'chart.html' },
  },
  {
    raw: { type: 'openImage', path: 'shot.png', beside: false },
    parsed: { type: 'openImage', path: 'shot.png', beside: false },
  },
  {
    raw: { type: 'openTurnDiff', key: 's1:1', beside: true },
    parsed: { type: 'openTurnDiff', key: 's1:1', beside: true },
  },
  {
    raw: { type: 'openCommit', key: 's1:1', sha: 'abc1234', dir: 'C:/work', beside: false },
    parsed: { type: 'openCommit', key: 's1:1', sha: 'abc1234', dir: 'C:/work', beside: false },
  },
  {
    raw: { type: 'openFile', key: 's1:1', path: 'C:/work/one.ts', beside: true },
    parsed: { type: 'openFile', key: 's1:1', path: 'C:/work/one.ts', beside: true },
  },
  {
    raw: { type: 'openSkill', key: 's1:1', path: 'C:/work/.claude/skills/polish/SKILL.md', beside: true },
    parsed: { type: 'openSkill', key: 's1:1', path: 'C:/work/.claude/skills/polish/SKILL.md', beside: true },
  },
];

// The typed handler record requires every host-message variant. Count and routing tests read its keys.
function hostRecorder(seen: string[]): HostToPanelHandlers {
  const take = (name: string) => () => {
    seen.push(name);
  };
  return {
    readState: take('readState'),
    readerDocument: take('readerDocument'),
    readerReadAdmission: take('readerReadAdmission'),
    applySessionFilter: take('applySessionFilter'),
    visibility: take('visibility'),
    health: take('health'),
    contextDetail: take('contextDetail'),
    focusProjectSpend: take('focusProjectSpend'),
    openLauncher: take('openLauncher'),
    savePinnedSetupResult: take('savePinnedSetupResult'),
    labelEditor: take('labelEditor'),
    labelsChanged: take('labelsChanged'),
    openLabelEditor: take('openLabelEditor'),
    openViewEditor: take('openViewEditor'),
    openSessionRename: take('openSessionRename'),
    sessionRenameResult: take('sessionRenameResult'),
    focusComposer: take('focusComposer'),
    pathCompletion: take('pathCompletion'),
    insertPrompt: take('insertPrompt'),
    fileStaging: take('fileStaging'),
    fileStagingRejected: take('fileStagingRejected'),
    usage: take('usage'),
    askRejected: take('askRejected'),
    projectSpend: take('projectSpend'),
    layout: take('layout'),
    autoCompact: take('autoCompact'),
    linkIcon: take('linkIcon'),
    linkIconsChanged: take('linkIconsChanged'),
    live: take('live'),
    activity: take('activity'),
    rail: take('rail'),
    openPick: take('openPick'),
    takeDraft: take('takeDraft'),
    takeQueuedDraft: take('takeQueuedDraft'),
    promptRecovery: take('promptRecovery'),
    requestPromptRecovery: take('requestPromptRecovery'),
    restoreDraft: take('restoreDraft'),
    notes: take('notes'),
    bookmarks: take('bookmarks'),
    turnReveal: take('turnReveal'),
    openComment: take('openComment'),
    sendSelectedText: take('sendSelectedText'),
    setRead: take('setRead'),
    forgetState: take('forgetState'),
    setSessionRead: take('setSessionRead'),
    setSessionArchived: take('setSessionArchived'),
    setSessionPinned: take('setSessionPinned'),
    setSessionTurnsOpen: take('setSessionTurnsOpen'),
    setComposerHidden: take('setComposerHidden'),
    results: take('results'),
    selection: take('selection'),
    render: take('render'),
    queryContext: take('queryContext'),
    startupProgress: take('startupProgress'),
    firstProjectInvalidated: take('firstProjectInvalidated'),
  };
}

function panelRecorder(seen: string[]): PanelToHostHandlers<void> {
  const take = (name: string) => () => {
    seen.push(name);
  };
  return {
    readerRead: take('readerRead'),
    sessionFilterApplied: take('sessionFilterApplied'),
    contextDetail: take('contextDetail'),
    health: take('health'),
    ready: take('ready'),
    rowsGap: take('rowsGap'),
    painted: take('painted'),
    selectionPainted: take('selectionPainted'),
    initialize: take('initialize'),
    developmentReload: take('developmentReload'),
    refresh: take('refresh'),
    perf: take('perf'),
    goBack: take('goBack'),
    goForward: take('goForward'),
    newSession: take('newSession'),
    pinSetup: take('pinSetup'),
    unpinSetup: take('unpinSetup'),
    savePinnedSetup: take('savePinnedSetup'),
    refreshUsage: take('refreshUsage'),
    requestDefaults: take('requestDefaults'),
    openControl: take('openControl'),
    pick: take('pick'),
    draft: take('draft'),
    pathCompletion: take('pathCompletion'),
    answerAsk: take('answerAsk'),
    beginFileStaging: take('beginFileStaging'),
    attachFiles: take('attachFiles'),
    dropUris: take('dropUris'),
    fileReadError: take('fileReadError'),
    fileRejected: take('fileRejected'),
    removeFile: take('removeFile'),
    importPromptRecovery: take('importPromptRecovery'),
    sendPrompt: take('sendPrompt'),
    compact: take('compact'),
    compactWhenIdle: take('compactWhenIdle'),
    cancelCompaction: take('cancelCompaction'),
    dismissLive: take('dismissLive'),
    restoreLive: take('restoreLive'),
    stopTurn: take('stopTurn'),
    dequeue: take('dequeue'),
    editQueued: take('editQueued'),
    acceptQueuedEdit: take('acceptQueuedEdit'),
    copy: take('copy'),
    note: take('note'),
    noteEdit: take('noteEdit'),
    armSelectedText: take('armSelectedText'),
    selectedTextHandoff: take('selectedTextHandoff'),
    armLinkMenu: take('armLinkMenu'),
    linkIcon: take('linkIcon'),
    armSessionMenu: take('armSessionMenu'),
    armComposer: take('armComposer'),
    showReaderParent: take('showReaderParent'),
    showSession: take('showSession'),
    labelEditor: take('labelEditor'),
    setLabels: take('setLabels'),
    setViews: take('setViews'),
    renameSession: take('renameSession'),
    setRailFilters: take('setRailFilters'),
    sessionMembership: take('sessionMembership'),
    setLayout: take('setLayout'),
    setAutoCompact: take('setAutoCompact'),
    openSettings: take('openSettings'),
    exportSession: take('exportSession'),
    saveState: take('saveState'),
    panelUsageMetrics: take('panelUsageMetrics'),
    search: take('search'),
    loadOlder: take('loadOlder'),
    revealTurn: take('revealTurn'),
    stopReveal: take('stopReveal'),
    pointBookmark: take('pointBookmark'),
    pointTurnLink: take('pointTurnLink'),
    bookmark: take('bookmark'),
    openLink: take('openLink'),
    openDirectory: take('openDirectory'),
    openVisualization: take('openVisualization'),
    openImage: take('openImage'),
    openTurnDiff: take('openTurnDiff'),
    openCommit: take('openCommit'),
    openFile: take('openFile'),
    openSkill: take('openSkill'),
  };
}

test('every message the extension sends parses and reaches its own handler', () => {
  for (const one of HOST) {
    const raw = one.raw as Record<string, unknown>;
    const parsed = parseHostToPanel(one.raw);
    assert.deepEqual(parsed, one.parsed, `${String(raw.type)} did not parse to its variant`);
    const seen: string[] = [];
    dispatchHostToPanel(parsed!, hostRecorder(seen));
    assert.deepEqual(seen, [raw.type], `${String(raw.type)} reached the wrong handler`);
  }
});

test('query context posts carry a full identity list or name one by its base', () => {
  const context = { coverage: 'complete', scope: '[]', revision: 'r' };
  const full = { type: 'queryContext', queryContext: { ...context, identities: [] } };
  const omitted = { type: 'queryContext', queryContext: context };
  for (const message of [full, { ...full, identityBase: 1 }, { ...omitted, identityBase: 1 }]) {
    assert.deepEqual(parseHostToPanel(message), message);
  }
  assert.equal(parseHostToPanel(omitted), null);
  for (const identityBase of [0, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(parseHostToPanel({ ...full, identityBase }), null);
    assert.equal(parseHostToPanel({ ...omitted, identityBase }), null);
  }
});

test('every message the panel sends parses and reaches its own handler', () => {
  for (const one of PANEL) {
    const raw = one.raw;
    const parsed = parsePanelToHost(one.raw);
    assert.deepEqual(parsed, one.parsed, `${String(raw.type)} did not parse to its variant`);
    const seen: string[] = [];
    dispatchPanelToHost(parsed!, panelRecorder(seen));
    assert.deepEqual(seen, [raw.type], `${String(raw.type)} reached the wrong handler`);
  }
});

test('an Activity card list parses and reaches the existing handler', () => {
  const raw = {
    type: 'activity',
    cards: [
      { key: 's1:1', sessionId: 's1' },
      { key: 's2:1', sessionId: 's2' },
    ],
  };
  const parsed = parseHostToPanel(raw);
  assert.deepEqual(parsed, raw);
  const seen: string[] = [];
  dispatchHostToPanel(parsed!, hostRecorder(seen));
  assert.deepEqual(seen, ['activity']);
});

test('pin actions require the displayed setup and saves require an attempt to answer', () => {
  for (const raw of [
    { type: 'pinSetup' },
    { type: 'pinSetup', request: null },
    { type: 'pinSetup', request: { kind: 'row' } },
    { type: 'pinSetup', request: { kind: 'row', key: 'recent:0' } },
    { type: 'pinSetup', request: { kind: 'row', key: 'recent:0', values: { agent: 'claude', model: 'x' } } },
    {
      type: 'pinSetup',
      request: {
        kind: 'row',
        key: 'recent:0',
        values: { agent: 'claude', model: 'x'.repeat(201), effort: '', permissionMode: '' },
      },
    },
    { type: 'pinSetup', request: { kind: 'custom', agent: 'claude' } },
    { type: 'unpinSetup' },
    { ...UNPIN, id: '' },
    { ...UNPIN, id: '   ' },
    { ...UNPIN, id: 'x'.repeat(65) },
    { ...UNPIN, id: 7 },
    { ...UNPIN, values: undefined },
    { ...PIN_SAVE, id: '' },
    { ...PIN_SAVE, attempt: 7 },
    { ...PIN_SAVE, original: {} },
    { ...PIN_SAVE, values: { ...PIN_VALUES, permissionMode: 'x'.repeat(201) } },
    { type: 'newSession', request: { kind: 'row', key: 'pin:migrated-id' } },
    { type: 'newSession', request: { kind: 'row', key: 'pin:', values: PIN_VALUES } },
  ]) {
    assert.equal(parsePanelToHost(raw), null);
  }
  const result = { type: 'savePinnedSetupResult', attempt: PIN_SAVE_ATTEMPT, saved: true };
  assert.equal(parseHostToPanel({ ...result, attempt: '' }), null);
  assert.equal(parseHostToPanel({ ...result, saved: 'true' }), null);
});

test('the inventory covers every variant both dispatchers name', () => {
  assert.deepEqual(
    HOST.map((one) => (one.raw as Record<string, unknown>).type).sort(),
    Object.keys(hostRecorder([])).sort(),
    'a message the extension sends has no sample, or a sample names no variant',
  );
  assert.deepEqual(
    [...new Set(PANEL.map((one) => one.raw.type))].sort(),
    Object.keys(panelRecorder([])).sort(),
    'a message the panel sends has no sample, or a sample names no variant',
  );
});

test('a label editor refresh keeps its refresh mark through the parser', () => {
  assert.deepEqual(parsePanelToHost({ type: 'labelEditor', session: 's1', refresh: true }), {
    type: 'labelEditor',
    session: 's1',
    refresh: true,
  });
  assert.deepEqual(parsePanelToHost({ type: 'labelEditor', session: 's1', refresh: 'yes' }), {
    type: 'labelEditor',
    session: 's1',
  });
});

test('a panel usage metrics message refuses a malformed or oversized body', () => {
  const valid = { type: 'panelUsageMetrics', counts: { 'key:Escape': 1 }, queries: ['is:running', 'is:running'] };
  assert.ok(parsePanelToHost(valid));
  const many = (prefix: string) =>
    Object.fromEntries(Array.from({ length: USAGE_MESSAGE_ENTRIES + 1 }, (_, at) => [`${prefix}${at}`, 1]));
  for (const raw of [
    { ...valid, extra: 1 },
    { type: 'panelUsageMetrics', counts: { 'key:Escape': 1 } },
    { ...valid, counts: { 'msg:archive': 1 } },
    { ...valid, counts: { 'key:Escape': 0 } },
    { ...valid, counts: { 'key:Escape': 1.5 } },
    { ...valid, counts: { 'key:Escape': USAGE_COUNT_LIMIT + 1 } },
    { ...valid, queries: [''] },
    { ...valid, queries: ['x'.repeat(USAGE_NAME_LIMIT + 1)] },
    { ...valid, queries: { 'is:running': 1 } },
    { ...valid, queries: [1] },
    { ...valid, counts: many('key:') },
    { ...valid, queries: Array.from({ length: USAGE_MESSAGE_ENTRIES + 1 }, (_, at) => `q${at}`) },
  ])
    assert.equal(parsePanelToHost(raw), null, JSON.stringify(raw).slice(0, 80));
});

test('usage categories reject arbitrary payloads', () => {
  const base = { type: 'panelUsageMetrics', queries: [] as string[] };
  for (const name of [
    'view:card=toggle',
    'view:card',
    'view:popover=/home/reader/file.ts',
    'view:popover=Files',
    'view:link=https://example.test',
    'view:show=list-secret-label',
    'view:show=session-1234',
    'view:filter-ms=all',
    'view:start-sort=latest',
  ])
    assert.equal(parsePanelToHost({ ...base, counts: { [name]: 1 } }), null, name);
  for (const name of [
    'view:card=expand',
    'view:card=collapse',
    'view:popover=cache-expiry',
    'view:link=citation',
    'view:show=list-active-2d',
    'view:show=subagent',
    'view:lens=active',
  ])
    assert.ok(parsePanelToHost({ ...base, counts: { [name]: 1 } }), name);
  const settings = { filter: 'active-2d', window: '2d', sort: 'latest', group: 'time', rows: 'compact' };
  const focus = { document: 'abc', active: true, filter: 'custom', idle: 0, settings };
  assert.deepEqual(parsePanelToHost({ ...base, counts: {}, focus }), { ...base, counts: {}, focus });
  for (const bad of [
    { ...focus, filter: 'label:secret' },
    { ...focus, idle: 120_001 },
    { ...focus, idle: 1.5 },
    { ...focus, idle: -1 },
    { ...focus, document: '' },
    { ...focus, document: 'x'.repeat(USAGE_NAME_LIMIT + 1) },
    { ...focus, active: 'yes' },
    { ...focus, extra: 1 },
    { ...focus, settings: { ...settings, sort: 'by-name' } },
    { ...focus, settings: { ...settings, window: '7d' } },
    { ...focus, settings: { ...settings, extra: 'x' } },
    { ...focus, settings: { filter: 'all' } },
  ])
    assert.equal(parsePanelToHost({ ...base, counts: {}, focus: bad }), null, JSON.stringify(bad).slice(0, 80));
});

test('extra fields are dropped, and the render payload is handed back whole', () => {
  assert.deepEqual(parseHostToPanel({ type: 'focusComposer', session: 's1', extra: 1 }), {
    type: 'focusComposer',
    session: 's1',
  });
  assert.deepEqual(parsePanelToHost({ type: 'refresh', extra: 1 }), { type: 'refresh' });
  assert.deepEqual(parsePanelToHost({ type: 'ready' }), { type: 'ready' });
  assert.equal(parsePanelToHost({ type: 'ready', readerPageId: 'invalid' }), null);
  // Render parsing preserves the complete payload, including fields beyond the required contract.
  const render = { ...RENDER, anything: { deep: true } };
  assert.equal(parseHostToPanel(render), render);
});

test('context wire refuses invalid identity and reduces oversized detail to matching unavailable status', () => {
  assert.equal(
    parseHostToPanel({ type: 'contextDetail', detail: { ...CONTEXT_DETAIL, session: 'x'.repeat(257) } }),
    null,
  );
  const rejected = parseHostToPanel({
    type: 'contextDetail',
    detail: { ...CONTEXT_DETAIL, categories: Array(33).fill({ name: 'x', tokens: 1 }) },
  });
  assert.ok(rejected?.type === 'contextDetail');
  assert.equal(rejected.detail.status, 'unavailable');
  assert.equal(rejected.detail.request, CONTEXT_DETAIL.request);
  const oversized = parseHostToPanel({
    type: 'contextDetail',
    detail: { ...CONTEXT_DETAIL, extra: 'x'.repeat(32769) },
  });
  assert.ok(oversized?.type === 'contextDetail');
  assert.equal(oversized.detail.status, 'unavailable');
  assert.ok(JSON.stringify(oversized.detail).length < 32768);
  assert.equal('extra' in oversized.detail, false);
  assert.equal(parsePanelToHost({ type: 'contextDetail', session: 's1', request: -1, generation: 0 }), null);
});

test('context wire preserves valid Messages partitions and drops only invalid optional detail', () => {
  const detail = normalizeContext(
    {
      totalTokens: 100,
      rawMaxTokens: 1000,
      model: 'opus',
      categories: [{ name: 'Messages', kind: 'used', tokens: 100 }],
      messageBreakdown: {
        toolCallTokens: 10,
        toolResultTokens: 40,
        attachmentTokens: 0,
        assistantMessageTokens: 20,
        userMessageTokens: 10,
        redirectedContextTokens: 15,
        unattributedTokens: 5,
      },
    },
    CONTEXT_DETAIL,
  );
  assert.equal(detail.messageBreakdown?.length, 7);
  assert.deepEqual(parseHostToPanel({ type: 'contextDetail', detail }), { type: 'contextDetail', detail });
  const { messageBreakdown: _messages, ...categories } = detail;
  for (const messageBreakdown of [
    null,
    [],
    Array(33).fill({}),
    { text: 'x'.repeat(32769) },
    detail.messageBreakdown!.map((row) => ({ ...row, tokens: 0 })),
  ]) {
    assert.deepEqual(parseHostToPanel({ type: 'contextDetail', detail: { ...detail, messageBreakdown } }), {
      type: 'contextDetail',
      detail: categories,
    });
  }
});

test('context wire keeps the Messages breakdown of a Claude Code 2.1.310 reply', () => {
  const { reply } = JSON.parse(
    readFileSync(join(__dirname, '../../test/fixtures/claude-context-usage-2.1.310.json'), 'utf8'),
  );
  const detail = normalizeContext(reply, CONTEXT_DETAIL);
  assert.equal(detail.messageBreakdown?.length, 7);
  assert.deepEqual(parseHostToPanel({ type: 'contextDetail', detail }), { type: 'contextDetail', detail });
});

test('context wire preserves the Claude no-source reason only for unavailable Claude detail', () => {
  const detail = { ...CONTEXT_DETAIL, reason: 'claude-no-live-session' };
  assert.deepEqual(parseHostToPanel({ type: 'contextDetail', detail }), { type: 'contextDetail', detail });
  for (const invalid of [
    { ...detail, provider: 'codex' },
    ...['loading', 'available', 'mismatch', 'stale'].map((status) => ({ ...detail, status })),
  ]) {
    const parsed = parseHostToPanel({ type: 'contextDetail', detail: invalid });
    assert.ok(parsed?.type === 'contextDetail');
    assert.equal(parsed.detail.status, 'unavailable');
    assert.equal(parsed.detail.reason, undefined);
  }
});

test('context wire preserves bounded active reasons and rejects invented explanations', () => {
  const identity = { ...CONTEXT_DETAIL, provider: 'codex' as const };
  for (const reason of ['pending-tools', 'awaiting-measurement']) {
    const detail = { ...unavailableContext(identity), reason };
    assert.deepEqual(parseHostToPanel({ type: 'contextDetail', detail }), { type: 'contextDetail', detail });
  }
  for (const reason of ['unknown', '', null, ['pending-tools'], 'x'.repeat(32769)]) {
    const parsed = parseHostToPanel({ type: 'contextDetail', detail: { ...unavailableContext(identity), reason } });
    assert.ok(parsed?.type === 'contextDetail');
    assert.equal(parsed.detail.status, 'unavailable');
    assert.equal(parsed.detail.reason, undefined);
  }
});

// Change one field at a time so a second invalid field cannot hide a missed check.
const MALFORMED_HOST_CONTAINERS: unknown[] = [
  { ...RAIL, rows: { revision: 1, base: 'x' } },
  { ...RAIL, rows: { revision: 2, base: 1, railOrder: { head: -1, tail: 0, ids: [] } } },
  { ...RAIL, rows: { revision: 2, base: 1, sessionsBase: 'x' } },
  { ...RAIL, rail: {} },
  { ...RAIL, stats: [] },
  { ...RAIL, labels: {} },
  { ...RAIL, labels: [{ name: 'perf' }] },
  { ...RAIL, views: undefined },
  { ...RAIL, views: {} },
  { ...RAIL, views: [null] },
  { ...RAIL, views: [{ id: 'v1', name: 'Perf work', query: 'label:perf' }] },
  { ...RAIL, views: [VIEW_ROW], railFilters: undefined },
  { ...RAIL, railFilters: {} },
  { ...RAIL, railFilters: [null] },
  { ...RAIL, railFilters: [{ ...RAIL_FILTER_ROW, sort: 'sideways' }] },
  { ...RAIL, sessionAdoptions: {} },
  { ...RAIL, sessionAdoptions: [{}] },
  { ...RAIL, hidden: undefined },
  { ...RAIL, pinnedTop: undefined },
  { ...RAIL, hidden: [7] },
  { ...RAIL, pinnedTop: {} },
  { ...SELECTION, cards: [null] },
  { ...SELECTION, sessions: [null] },
  { ...SELECTION, rail: [null] },
  { ...SELECTION, stats: [] },
  { ...SELECTION, replaces: [7] },
  { ...RENDER, cards: [null] },
  { ...RENDER, sessions: [null] },
  { ...RENDER, rail: {} },
  { ...RENDER, stats: [] },
  { ...RENDER, hidden: {} },
  { ...RENDER, pinnedTop: [7] },
  { ...RENDER, comments: {} },
  { ...RENDER, comments: [null] },
  { ...RENDER, labels: {} },
  { ...RENDER, labels: [{ name: 'perf' }] },
  { ...RENDER, views: 'v1' },
  { ...RENDER, railFilters: [null] },
  { ...RENDER, iconFonts: 'not-a-list' },
  { ...RENDER, iconFonts: [7] },
  { ...RENDER, sessionAdoptions: {} },
  { ...RENDER, sessionAdoptions: [{ provisional: 7, durable: 's1' }] },
  { ...RENDER, rows: { revision: 1, base: 'x' } },
];

test('a staging notice keeps a positive whole file count and drops any other', () => {
  const staging = { type: 'fileStaging', session: 's1', token: 't1', pending: true };
  assert.deepEqual(parseHostToPanel({ ...staging, count: 3 }), { ...staging, count: 3 });
  for (const count of [0, -1, 1.5, '3', null]) {
    assert.deepEqual(parseHostToPanel({ ...staging, count }), staging);
  }
});

test('a field the reader treated as missing arrives with the value it always had', () => {
  assert.deepEqual(parseHostToPanel({ type: 'fileStaging', session: 's1' }), {
    type: 'fileStaging',
    session: 's1',
    token: '',
    pending: false,
  });
  assert.deepEqual(parsePanelToHost({ type: 'draft', text: 'hi', session: 's1' }), {
    type: 'draft',
    text: 'hi',
    keep: 'hi',
    session: 's1',
  });
  assert.deepEqual(parsePanelToHost({ type: 'refreshUsage' }), { type: 'refreshUsage', agent: null, force: false });
  assert.deepEqual(parsePanelToHost({ type: 'search' }), { type: 'search', text: '' });
  assert.deepEqual(parsePanelToHost({ type: 'fileRejected', session: 's1' }), {
    type: 'fileRejected',
    session: 's1',
    code: 'read',
    name: '',
    size: 0,
    rejected: 0,
  });
  assert.deepEqual(parsePanelToHost({ type: 'openCommit', key: 's1:1', sha: 'abc' }), {
    type: 'openCommit',
    key: 's1:1',
    sha: 'abc',
    dir: null,
    beside: false,
  });
  assert.deepEqual(parsePanelToHost({ type: 'sendPrompt', text: 'go', session: 's1', revision: -2 }), {
    type: 'sendPrompt',
    text: 'go',
    session: 's1',
    revision: 0,
  });
});

test('a malformed message from the extension is refused', () => {
  const refused: unknown[] = [
    null,
    undefined,
    42,
    'render',
    [],
    [{ type: 'render' }],
    { type: 'ghost' },
    { type: 7 },
    {},
    { type: 'focusComposer' },
    { type: 'focusComposer', session: { id: 's1' } },
    { type: 'focusComposer', session: ['s1'] },
    { type: 'focusComposer', session: { toString: () => 's1' } },
    { type: 'labelEditor', session: 7, heading: 'Labels', rows: [] },
    { type: 'labelEditor', session: 's1', rows: [] },
    { type: 'labelEditor', session: 's1', heading: 'Labels', rows: [null] },
    { type: 'labelEditor', session: 's1', heading: 'Labels', rows: [{ name: 'perf' }] },
    { type: 'fileStaging', session: null, token: 't1', pending: true },
    { type: 'fileStagingRejected', session: 's1' },
    { type: 'askRejected', session: 's1', id: 1 },
    { type: 'layout', layout: { cardLayout: 'three-columns', promptPosition: 'above', response: 'latest' } },
    { type: 'layout', layout: { cardLayout: 'one-column', promptPosition: 'beside', response: 'latest' } },
    { type: 'layout', layout: { cardLayout: 'one-column', promptPosition: 'above', response: 'above' } },
    { type: 'layout', layout: { cardLayout: 'one-column', promptPosition: 'above' } },
    { type: 'autoCompact', autoCompact: { whenIdle: 'on', idleMinimum: 150_000 } },
    { type: 'autoCompact', autoCompact: { whenIdle: true } },
    { type: 'live', live: [LIVE] },
    { type: 'live', session: 's1' },
    { type: 'live', session: 's1', live: { kind: 'prompt' } },
    { type: 'live', session: 's1', live: [{ ...LIVE, reply: 7 }] },
    { type: 'live', session: 's1', live: [{ ...LIVE, files: [{ ...LIVE_FILE, id: 7 }] }] },
    { type: 'live', session: 's1', live: [{ ...LIVE, files: [{ ...LIVE_FILE, preview: 7 }] }] },
    { type: 'live', session: 's1', live: [{ ...LIVE, files: [{ ...LIVE_FILE, removeControl: 7 }] }] },
    ...MALFORMED_HOST_CONTAINERS,
    { type: 'restoreDraft', session: 's1', text: 'hi', revision: '3' },
    { type: 'takeDraft', session: 's1' },
    { type: 'forgetState', since: '17' },
    { type: 'openComment', key: { key: 's1:1' } },
    { type: 'sendSelectedText', key: '', copyLabels: true },
    { type: 'sendSelectedText', key: 's1:1' },
    { type: 'sendSelectedText', key: 's1:1', copyLabels: 'yes' },
    { type: 'results', query: 'one', hits: [], scope: 7 },
    { type: 'openPick', control: null },
    { type: 'queryContext' },
    { type: 'queryContext', queryContext: { identities: [], coverage: 'partial', scope: '[]', revision: 'r' } },
  ];
  for (const raw of refused) {
    assert.equal(parseHostToPanel(raw), null, JSON.stringify(raw) ?? String(raw));
  }
});

test('malformed state containers never reach a panel handler', () => {
  for (const message of [RAIL, SELECTION, RENDER]) assert.deepEqual(parseHostToPanel(message), message);
  const seen: string[] = [];
  const handlers = hostRecorder(seen);
  for (const raw of MALFORMED_HOST_CONTAINERS) {
    const parsed = parseHostToPanel(raw);
    if (parsed) {
      dispatchHostToPanel(parsed, handlers);
    }
  }
  assert.deepEqual(seen, []);
});

test('a malformed message from the panel is refused', () => {
  const refused: unknown[] = [
    null,
    undefined,
    0,
    'refresh',
    [],
    { type: 'ghost' },
    { type: null },
    { type: 'pick', agent: 'claude', value: 'sonnet' },
    { type: 'pick', agent: ['claude'], value: 'sonnet', session: 's1' },
    { type: 'pick', agent: 'claude', value: null, session: 's1' },
    { type: 'draft', text: 'hi', session: { id: 's1' } },
    { type: 'sendPrompt', text: 'go' },
    { type: 'copy' },
    { type: 'copy', text: 7 },
    { type: 'showSession', session: null },
    { type: 'showSession', session: 's1', responseLink: true, turn: { startedAt: 5, request: 'r1' } },
    { type: 'showSession', session: 's1', turn: { startedAt: 5, promptId: 7, request: 'r1' } },
    { type: 'showSession', session: 's1', turn: { startedAt: 5, promptId: 'p1' } },
    { type: 'sessionMembership' },
    { type: 'sessionMembership', action: 'archive' },
    { type: 'sessionMembership', action: 'archive', session: 7 },
    { type: 'sessionMembership', action: 'erase', session: 's1' },
    { type: 'sessionMembership', action: 'pin', session: 's1', openPinned: 'yes' },
    { type: 'armSessionMenu' },
    { type: 'armSessionMenu', session: '' },
    { type: 'armSessionMenu', session: 7 },
    { type: 'setLabels', session: 's1', names: 'perf' },
    { type: 'openFile', key: 's1:1' },
    { type: 'openFile', path: 'C:/work/one.ts' },
    { type: 'openSkill', key: 's1:1' },
    { type: 'openSkill', path: 'C:/work/.claude/skills/polish/SKILL.md' },
    { type: 'perf', kind: '', ms: 1 },
    { type: 'perf', kind: 'reader-owned text', ms: 1 },
    { type: 'perf', kind: 'render', ms: -1 },
    { type: 'perf', kind: 'render', ms: Number.NaN },
    { type: 'perf', kind: 'render', ms: Number.POSITIVE_INFINITY },
    { type: 'openLink', href: { href: './notes.md' } },
    { type: 'loadOlder' },
    { type: 'loadOlder', session: 's1', token: 't', part: 'far' },
    { type: 'revealTurn', session: 's1', startedAt: 'x', request: 'r1' },
    { type: 'pointBookmark' },
    { type: 'pointBookmark', turn: { session: 's1', startedAt: 'x' } },
    { type: 'pointTurnLink', turn: { session: 's1', startedAt: 5 } },
    { type: 'bookmark', change: { op: 'other', sessionId: 's1', startedAt: 5 } },
    { type: 'removeFile', session: 's1' },
    { type: 'stopTurn', session: 7 },
    { type: 'attachFiles', token: 't1', files: [] },
    { type: 'armSelectedText', session: '', key: 's1:1' },
    { type: 'armSelectedText', session: 's1', key: '' },
    { type: 'armSelectedText', session: 's1' },
    { type: 'selectedTextHandoff', session: '', key: 's1:1', text: 'selected', copyLabels: true },
    { type: 'selectedTextHandoff', session: 's1', key: '', text: 'selected', copyLabels: true },
    { type: 'selectedTextHandoff', session: 's1', key: 's1:1', text: '', copyLabels: true },
    { type: 'selectedTextHandoff', session: 's1', key: 's1:1', text: '   ', copyLabels: true },
    { type: 'selectedTextHandoff', session: 's1', key: 's1:1', text: 'selected' },
    { type: 'selectedTextHandoff', session: 's1', key: 's1:1', text: 'selected', copyLabels: 1 },
  ];
  for (const raw of refused) {
    assert.equal(parsePanelToHost(raw), null, JSON.stringify(raw) ?? String(raw));
  }
});

test('a launcher request that names no offered shape is refused', () => {
  assert.deepEqual(parsePanelToHost({ type: 'newSession' }), { type: 'newSession' });
  const refused: unknown[] = [
    { type: 'newSession', request: null },
    { type: 'newSession', request: 'row' },
    { type: 'newSession', request: { kind: 'row' } },
    { type: 'newSession', request: { kind: 'row', key: 7 } },
    { type: 'newSession', request: { kind: 'custom', agent: 'claude' } },
    {
      type: 'newSession',
      request: { kind: 'custom', agent: 'claude', model: 'opus', effort: 'high', permissionMode: 7 },
    },
  ];
  for (const raw of refused) {
    assert.equal(parsePanelToHost(raw), null, JSON.stringify(raw));
  }
});

// The panel posts the whole saved-view list back. The host normalizes stored views, while the message parser checks each field's type.
test('a saved view crossing the wire is checked field by field', () => {
  // Check empty and populated saved-view lists.
  assert.deepEqual(parsePanelToHost({ type: 'setViews', views: [] }), { type: 'setViews', views: [] });
  assert.deepEqual(parsePanelToHost({ type: 'setViews', views: [VIEW_ROW, { ...VIEW_ROW, id: 'v2', name: 'Mine' }] }), {
    type: 'setViews',
    views: [VIEW_ROW, { ...VIEW_ROW, id: 'v2', name: 'Mine' }],
  });
  const broken: Record<string, unknown>[] = [
    { ...VIEW_ROW, id: '' },
    { ...VIEW_ROW, id: 7 },
    { ...VIEW_ROW, name: null },
    { ...VIEW_ROW, query: 7 },
    { ...VIEW_ROW, archived: 'yes' },
    { id: 'v1', name: 'Perf work' },
  ];
  for (const row of broken) {
    assert.equal(parsePanelToHost({ type: 'setViews', views: [row] }), null, JSON.stringify(row));
    // Reject the whole list when any row is invalid, so parsing cannot silently remove a displayed view.
    assert.equal(parsePanelToHost({ type: 'setViews', views: [VIEW_ROW, row] }), null, JSON.stringify(row));
  }
  for (const views of [undefined, null, 'v1', 42, {}, [null], [[VIEW_ROW]]]) {
    assert.equal(parsePanelToHost({ type: 'setViews', views }), null, JSON.stringify(views) ?? 'undefined');
  }
});

test('a saved rail filter crossing the wire is checked field by field', () => {
  // Reject unknown layout values and values belonging to another setting.
  assert.deepEqual(parsePanelToHost({ type: 'setLayout', key: 'promptPosition', value: 'below' }), {
    type: 'setLayout',
    key: 'promptPosition',
    value: 'below',
  });
  assert.deepEqual(parsePanelToHost({ type: 'setLayout', key: 'response', value: 'replies' }), {
    type: 'setLayout',
    key: 'response',
    value: 'replies',
  });
  for (const raw of [
    { type: 'setLayout', key: 'response', value: 'below' },
    { type: 'setLayout', key: 'cardLayout', value: 'below' },
    { type: 'setLayout', key: 'details', value: 'chips' },
    { type: 'setLayout', key: 'prompt', value: 'after' },
    { type: 'setLayout', key: 'promptPosition', value: 'compact' },
    { type: 'setLayout', key: 'maxSessions', value: 'chips' },
    { type: 'setLayout', key: 'cardLayout' },
    { type: 'setAutoCompact', key: 'whenIdle', value: 150_000 },
    { type: 'setAutoCompact', key: 'idleMinimum', value: true },
    { type: 'setAutoCompact', key: 'idleMinimum', value: 49_999 },
    { type: 'setAutoCompact', key: 'maxSessions', value: 150_000 },
  ]) {
    assert.equal(parsePanelToHost(raw), null, JSON.stringify(raw));
  }
  assert.deepEqual(parsePanelToHost({ type: 'setRailFilters', railFilters: [] }), {
    type: 'setRailFilters',
    railFilters: [],
  });
  // Retained lens fields do not change the parsed filter query.
  const { lens: _lens, ...noLens } = RAIL_FILTER_ROW;
  for (const row of [noLens, { ...RAIL_FILTER_ROW, lens: null }, { ...RAIL_FILTER_ROW, lens: 'needs-you' }]) {
    assert.deepEqual(
      parsePanelToHost({ type: 'setRailFilters', railFilters: [row] }),
      { type: 'setRailFilters', railFilters: [row] },
      JSON.stringify(row),
    );
  }
  const broken: Record<string, unknown>[] = [
    { ...RAIL_FILTER_ROW, id: '' },
    { ...RAIL_FILTER_ROW, id: 7 },
    { ...RAIL_FILTER_ROW, name: null },
    { ...RAIL_FILTER_ROW, query: 7 },
    { ...RAIL_FILTER_ROW, sort: 'sideways' },
    { ...RAIL_FILTER_ROW, lens: 'warm' },
    { ...RAIL_FILTER_ROW, lens: 7 },
    { id: 'f1', name: 'Unread costs' },
  ];
  for (const row of broken) {
    assert.equal(parsePanelToHost({ type: 'setRailFilters', railFilters: [row] }), null, JSON.stringify(row));
    assert.equal(
      parsePanelToHost({ type: 'setRailFilters', railFilters: [RAIL_FILTER_ROW, row] }),
      null,
      JSON.stringify(row),
    );
  }
  for (const railFilters of [undefined, null, 'f1', 42, {}, [null], [[RAIL_FILTER_ROW]]]) {
    assert.equal(
      parsePanelToHost({ type: 'setRailFilters', railFilters }),
      null,
      JSON.stringify(railFilters) ?? 'undefined',
    );
  }
});

// Native view commands carry the view id and editor mode. Form values stay in the panel.
test('the view editor opens on a named view and one of two presses', () => {
  assert.deepEqual(parseHostToPanel({ type: 'openViewEditor', view: 'v1', mode: 'delete' }), {
    type: 'openViewEditor',
    view: 'v1',
    mode: 'delete',
  });
  const refused: unknown[] = [
    { type: 'openViewEditor', view: 'v1' },
    { type: 'openViewEditor', view: 'v1', mode: 'remove' },
    { type: 'openViewEditor', view: 'v1', mode: null },
    { type: 'openViewEditor', view: 'v1', mode: ['rename'] },
    { type: 'openViewEditor', mode: 'rename' },
    { type: 'openViewEditor', view: 7, mode: 'rename' },
  ];
  for (const raw of refused) {
    assert.equal(parseHostToPanel(raw), null, JSON.stringify(raw));
  }
});

// Rename requests and results require session and request identities.
// Open-editor messages require session identity and a text title.
test('a session rename message names a session and a request and carries text', () => {
  for (const raw of [
    { type: 'renameSession', session: '', request: 1, title: 'Name' },
    { type: 'renameSession', session: 's1', request: 1 },
    { type: 'renameSession', session: 's1', request: 1, title: 7 },
    { type: 'renameSession', session: 's1', title: 'Name' },
    { type: 'renameSession', session: 's1', request: '1', title: 'Name' },
  ]) {
    assert.equal(parsePanelToHost(raw), null, JSON.stringify(raw));
  }
  for (const raw of [
    { type: 'openSessionRename', session: '', title: 'Name' },
    { type: 'openSessionRename', session: 's1', title: null },
    { type: 'sessionRenameResult', session: 's1', request: 1, title: 'Name' },
    { type: 'sessionRenameResult', session: '', request: 1, title: 'Name', error: '' },
    { type: 'sessionRenameResult', session: 's1', title: 'Name', error: '' },
  ]) {
    assert.equal(parseHostToPanel(raw), null, JSON.stringify(raw));
  }
});

test('an answer to an ask is read down to what the reader picked and what they wrote', () => {
  assert.deepEqual(
    parsePanelToHost({
      type: 'answerAsk',
      session: 's1',
      id: 'a1',
      answer: {
        decision: 'answer',
        answers: { q1: { labels: ['one', 'two'], written: '' }, q2: { labels: [], written: 'my own' } },
      },
    }),
    {
      type: 'answerAsk',
      session: 's1',
      id: 'a1',
      answer: {
        decision: 'answer',
        answers: { q1: { labels: ['one', 'two'], written: '' }, q2: { labels: [], written: 'my own' } },
      },
    },
  );
  assert.deepEqual(
    parsePanelToHost({ type: 'answerAsk', session: 's1', id: 'a1', answer: { decision: 'deny', reason: 'no' } }),
    { type: 'answerAsk', session: 's1', id: 'a1', answer: { decision: 'deny', reason: 'no' } },
  );
  const refused: unknown[] = [
    { type: 'answerAsk', session: 's1', id: 'a1', answer: {} },
    { type: 'answerAsk', session: 's1', id: 'a1', answer: { decision: 'deny' } },
    { type: 'answerAsk', session: 's1', id: 'a1', answer: { decision: 'allowed' } },
    { type: 'answerAsk', session: 's1', id: 'a1', answer: { decision: 'answer' } },
    {
      type: 'answerAsk',
      session: 's1',
      id: 'a1',
      answer: { decision: 'answer', answers: { q1: 'one' } },
    },
    {
      type: 'answerAsk',
      session: 's1',
      id: 'a1',
      answer: { decision: 'answer', answers: { q1: ['one', 'two'] } },
    },
    {
      type: 'answerAsk',
      session: 's1',
      id: 'a1',
      answer: { decision: 'answer', answers: { q1: { labels: ['one', 7], written: '' } } },
    },
    {
      type: 'answerAsk',
      session: 's1',
      id: 'a1',
      answer: { decision: 'answer', answers: { q1: { labels: ['one'] } } },
    },
  ];
  for (const raw of refused) {
    assert.equal(parsePanelToHost(raw), null, JSON.stringify(raw));
  }
});

test('external session filter messages require bounded queries and correlation', () => {
  const apply = {
    type: 'applySessionFilter',
    request: 'window:one',
    query: 'session:one OR session:codex:two',
    deadline: 1234,
  };
  assert.deepEqual(parseHostToPanel(apply), apply);
  const ack = { type: 'sessionFilterApplied', request: 'window:one', state: { railFilter: apply.query } };
  assert.deepEqual(parsePanelToHost(ack), ack);
  for (const bad of [
    { ...apply, extra: true },
    { ...apply, query: 'session:one OR' },
    { ...apply, query: 'x'.repeat(201) },
    { ...apply, request: '' },
    { ...apply, deadline: NaN },
  ])
    assert.equal(parseHostToPanel(bad), null);
  for (const bad of [
    { ...ack, extra: true },
    { ...ack, request: '' },
    { ...ack, state: null },
  ])
    assert.equal(parsePanelToHost(bad), null);
});

test('an answer to a health message counts with a valid heap, without one and with an unusable one', () => {
  const answer = { type: 'health', sequence: 1 };
  assert.deepEqual(parsePanelToHost(answer), answer);
  for (const heapBytes of [0, 52_428_800])
    assert.deepEqual(parsePanelToHost({ ...answer, heapBytes }), { ...answer, heapBytes });
  for (const heapBytes of [-1, 1.5, Number.NaN, 2 ** 53, '1', null, {}])
    assert.deepEqual(parsePanelToHost({ ...answer, heapBytes }), answer);
});
