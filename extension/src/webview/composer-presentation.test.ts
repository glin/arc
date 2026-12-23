import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, vi } from 'vitest';
import { SEND_HINT } from '../domain/composer-editing.ts';
import { createComposerAction } from './composer-presentation.ts';

// The send button's name is drawn on a stand-in button. Text scans check its staging decision and draft-update
// subscriptions without mounting a browser document.

function functionBody(source: string, startMarker: string, nextMarker: string | null): string {
  const at = source.indexOf(startMarker);
  assert.ok(at >= 0, `${startMarker} is no longer in composer-presentation.ts`);
  const nextAt = nextMarker ? source.indexOf(nextMarker, at + startMarker.length) : -1;
  return nextAt > at ? source.slice(at, nextAt) : source.slice(at);
}

test('the send button gates on sendWaitsForStaging, not on isStaging alone', () => {
  const source = fs.readFileSync(path.join(__dirname, 'composer-presentation.ts'), 'utf8');
  const body = functionBody(
    source,
    'export function createComposerAction',
    'export function createComposerPresentation',
  );
  assert.match(
    body,
    /const waits =\s*view\.box\.cancelCompactionAt === undefined\s*&&\s*sendWaitsForStaging\(/,
    'staging blocks compaction cancellation or bypasses the Send staging decision',
  );
  assert.equal(
    (body.match(/isStaging\(/g) ?? []).length,
    1,
    'the button reads attachments.isStaging(...) outside the one call sendWaitsForStaging makes',
  );
  assert.match(
    body,
    /node\.disabled = !view\.box\.actionEnabled \|\| waits;/,
    'the disabled state no longer follows the sendWaitsForStaging decision',
  );
  assert.match(
    body,
    /const sends = !waits && /,
    'the accessible name and keyboard shortcut no longer follow the sendWaitsForStaging decision',
  );
});

test('the button redraws while a file stages, since the host does not repaint on every keystroke', () => {
  const source = fs.readFileSync(path.join(__dirname, 'composer-presentation.ts'), 'utf8');
  const body = functionBody(source, 'export function createComposerPresentation', null);
  const redrawAt = body.indexOf('const redrawWhileStaging = () => {');
  assert.ok(redrawAt >= 0, 'nothing redraws the button while the reader keeps typing a staged draft');
  const stagingAt = body.indexOf('attachments.isStaging(', redrawAt);
  assert.ok(
    stagingAt > redrawAt && stagingAt - redrawAt < 200,
    'the redraw no longer checks attachments.isStaging before it runs',
  );
  const updateAt = body.indexOf('controls.update(', stagingAt);
  assert.ok(
    updateAt > stagingAt && updateAt - stagingAt < 120,
    'the redraw no longer calls controls.update to repaint the button',
  );
  assert.match(
    body,
    /prompt\.addEventListener\('input', redrawWhileStaging\);/,
    'a keystroke no longer redraws the button',
  );
});

test('a draft the composer sets itself redraws the button, since it sends no input event', () => {
  const presentation = fs.readFileSync(path.join(__dirname, 'composer-presentation.ts'), 'utf8');
  assert.match(
    functionBody(presentation, 'export function createComposerPresentation', null),
    /composer\.onDraftSet\(redrawWhileStaging\);/,
    'the presentation no longer listens for drafts the composer sets itself',
  );
  const composer = fs.readFileSync(path.join(__dirname, 'composer.ts'), 'utf8');
  const setter = functionBody(composer, 'const setPromptValue = (value: string) => {', 'const showMenuHighlight');
  assert.match(
    setter,
    /prompt\.value = value;\s*draftSetListener\?\.\(\);/,
    'setPromptValue no longer reports the new draft, so history, undo, completion and the clear after send leave the button stale',
  );
  assert.match(
    composer,
    /onDraftSet\(listener\) \{\s*draftSetListener = listener;/,
    'the renderer no longer stores the draft listener',
  );
});

test('the composer writes the prompt value only through setPromptValue', () => {
  const composer = fs.readFileSync(path.join(__dirname, 'composer.ts'), 'utf8');
  const setterStart = 'const setPromptValue = (value: string) => {';
  const setterAt = composer.indexOf(setterStart);
  assert.ok(setterAt >= 0, `${setterStart} is no longer in composer.ts`);
  const setterEnd = composer.indexOf('\n  };', setterAt);
  const outside = composer.slice(0, setterAt) + composer.slice(setterEnd);
  assert.doesNotMatch(
    outside,
    /\bprompt\.value\s*=(?!=)/,
    'a direct prompt.value write skips setPromptValue, so the Send button stays stale until the next keystroke',
  );
  const boxWrites = [...outside.matchAll(/\bslashBox\.value\s*=(?!=)/g)];
  assert.equal(boxWrites.length, 1, 'slashBox.value is written outside the guarded non-prompt branch of takeCommand');
  assert.match(
    outside.slice(0, boxWrites[0].index),
    /if \(slashBox === prompt\) \{\s*setPromptValue\(completed\);\s*\} else \{\s*$/,
    'takeCommand writes slashBox.value directly when slashBox is the prompt',
  );
});

test("the send button's name words its keys for the platform", () => {
  class Button {
    dataset: Record<string, string> = {};
    classList = { toggle() {} };
    attributes = new Map<string, string>();
    disabled = false;
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
    }
    removeAttribute(name: string) {
      this.attributes.delete(name);
    }
  }
  vi.stubGlobal('HTMLButtonElement', Button);
  try {
    for (const [platform, enter] of [
      ['MacIntel', '\u21e7Enter'],
      ['Win32', 'Shift and Enter'],
      ['Linux x86_64', 'Shift and Enter'],
    ] as const) {
      const action = createComposerAction(
        {} as Document,
        platform,
        { prompt: { value: '' } } as never,
        { isStaging: () => false } as never,
      );
      const view = {
        agent: 'claude',
        sessionId: 'session',
        box: { actionKind: 'send', actionEnabled: false, actionName: `Send. ${SEND_HINT}.` },
      };
      const node = action(view as never, new Button() as never);
      assert.equal(
        (node as unknown as Button).attributes.get('aria-label'),
        `Send. Enter sends, ${enter} for a new line.`,
        platform,
      );
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
