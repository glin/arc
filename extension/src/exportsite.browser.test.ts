import { createServer, type Server } from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserOrNone } from '../test/browser.ts';
import { tempDir } from './temproot';
import { ExportTransaction } from './exportwriter';
import { exportedSiteData, openCodexTurn, sessionSiteFixture, turn, subagent } from './turnfixtures';
import { captureSessionExport, projectTurn, type ExportPage } from './exportdata';
import { projectSessionSite } from './exportsite';
import { exportBrowserAssets } from './panelbundle';
import { EXPORT_LIMITS } from './exportlimits';

describe('portable saved-session site', () => {
  let browser: Awaited<ReturnType<typeof browserOrNone>>;
  let directory: string;
  let server: Server;
  let base: string;
  beforeAll(async () => {
    browser = await browserOrNone();
    if (!browser) return;
    const writer = await ExportTransaction.create(tempDir('arc-site-browser-'));
    const model = await sessionSiteFixture(writer);
    const page = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages[0]);
    page.turns[0].finished = true;
    model.sessions[0].pages[0] = await writer.spool(page);
    const messages = await writer.readSpool<ExportPage>(model.sessions[0].pages[1]);
    messages.turns[0].activity = {
      calls: 0,
      failures: 0,
      categories: [],
      counts: { edits: 0, reads: 0, searches: 0, commands: 0, agents: 0, coordination: 0, web: 0, other: 0 },
    };
    model.sessions[0].pages[1] = await writer.spool(messages);
    await openCodexTurn(writer, model);
    const several = await writer.readSpool<ExportPage>(model.sessions[0].pages[2]);
    const [replied] = several.turns;
    replied.blocks = [
      ...[1, 2, 3].map((n) => ({
        key: `reply-${n}`,
        kind: 'answer' as const,
        text: `Reply **${n}**`,
        at: replied.startedAt + n,
        sourceOrder: n + 1,
        notResponse: null,
      })),
      ...replied.blocks,
    ];
    model.sessions[0].pages[2] = await writer.spool(several);
    await projectSessionSite(model, writer, exportBrowserAssets());
    directory = (await writer.publish(async () => {})).directory;
    server = createServer((request, response) => {
      const name = path.basename(new URL(request.url ?? '/', 'http://localhost').pathname);
      const file = path.join(directory, name || 'index.html');
      if (!fs.existsSync(file)) {
        response.writeHead(404).end();
        return;
      }
      response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/html');
      response.end(fs.readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('The test server has no address.');
    base = `http://127.0.0.1:${address.port}`;
  });
  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('reveals captured commands and keyboard figure details without quick filters across render and page changes', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const writer = await ExportTransaction.create(tempDir('arc-site-activity-figures-'));
    try {
      const model = await sessionSiteFixture(writer);
      const source = await writer.readSpool<ExportPage>(model.sessions[0].pages[0]);
      const long = "printf '" + 'command '.repeat(70) + "'";
      const original = turn({
        finished: true,
        steps: [
          { ordinal: 1, name: 'Bash', detail: "printf 'first'", at: 2, status: 'done' },
          { ordinal: 2, name: 'Bash', detail: long.slice(0, 80), fullDetail: long, at: 4, status: 'failed' },
        ],
        stepCount: 2,
        stepKinds: ['commands', 'commands'],
        toolUses: 2,
        toolCounts: { edits: 0, reads: 0, searches: 0, commands: 2, agents: 0, coordination: 0, web: 0, other: 0 },
        failedOrdinals: [2],
        updates: [
          { sourceId: 'middle', kind: 'commentary', text: 'Between commands', at: 3, stepsBefore: 1, status: 'done' },
        ],
        agents: [
          subagent({
            durationMs: 123_000,
            spendFound: true,
            spend: [
              {
                model: 'claude-sonnet-4-5',
                usage: {
                  requests: 1,
                  input: 100_000,
                  cacheRead: 0,
                  cacheWrite1h: 0,
                  cacheWrite5m: 0,
                  output: 1000,
                  thinking: 0,
                },
              },
            ],
          }),
          ...Array.from({ length: 20 }, (_, index) =>
            subagent({ id: `saved-agent-${index + 1}`, description: `Saved agent ${index + 1}` }),
          ),
        ],
      });
      const captured = projectTurn(original, 'root-21', { cwd: '/project' }, [], 'root', new Map());
      captured.relationships = source.turns[0].relationships;
      source.turns[0] = captured;
      model.sessions[0].pages[0] = await writer.spool(source);
      await projectSessionSite(model, writer, exportBrowserAssets());
      const output = (await writer.publish(async () => {})).directory;
      const page = await browser!.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(pathToFileURL(path.join(output, 'index.html')).href);
      const card = page.locator('article[data-key="root-21"]');
      await card.locator('.head').click();
      await card.locator('.recordagents .agentrow').nth(21).waitFor();
      expect(await card.locator('.recordagents .agentrow').count()).toBe(22);
      expect(await card.locator('.recordagents .more').count()).toBe(0);
      expect(await page.locator('[data-control^="railcount:"]').count()).toBe(0);
      expect(await card.locator('.actrow.step').count()).toBe(0);
      await card.locator('.actviewaction').click();
      await page.waitForFunction(
        () => document.querySelectorAll('article[data-key="root-21"] .actrow.step').length === 2,
      );
      expect(await card.locator('.actrow.step.failed').count()).toBe(1);
      const command = card.locator('[data-control^="activity-line:"]');
      await command.focus();
      await page.keyboard.press('Enter');
      await card.locator('.actfull:visible').waitFor();
      expect(await card.locator('.actfull:visible').textContent()).toBe(long);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('article[data-key="root-21"] .actfull:not([hidden])'));
      const cost = card.locator('.statchip[data-metric="cost"]');
      await cost.focus();
      await page.keyboard.press('Enter');
      await page.locator('.chippop:not([hidden])').waitFor();
      expect(await page.locator('.chippop [data-control^="file:"], .chippop [data-control^="diff:"]').count()).toBe(0);
      await page.keyboard.press('Escape');
      const childCost = card.locator('.agentrow [data-metric="cost"]').first();
      await childCost.focus();
      await page.keyboard.press('Enter');
      await page.locator('.chippop:not([hidden])').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('[data-control="railfilters"]').click();
      expect(await page.locator('[data-control^="railheadlens:"]').count()).toBe(0);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Older turns', exact: true }).click();
      await page.locator('article[data-key="root-0"]').waitFor();
      expect(await page.locator('[data-control^="railcount:"]').count()).toBe(0);
      await card.locator('[data-control^="session:"]').filter({ hasText: 'Linked session' }).focus();
      await page.keyboard.press('Enter');
      await page.locator('article[data-key="child-0"]').waitFor();
      await page.locator('.sessionparent').click();
      await card.waitFor();
      expect(await page.locator('[data-control^="railcount:"]').count()).toBe(0);
      await page.close();
    } finally {
      await writer.dispose();
    }
  });

  it('opens file and root or nested HTTP sites with complete inert text and retained older turns', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    for (const address of [
      pathToFileURL(path.join(directory, 'index.html')).href,
      `${base}/index.html`,
      `${base}/nested/site/index.html`,
    ]) {
      const page = await browser!.newPage();
      const outside: string[] = [];
      const errors: string[] = [];
      page.on('request', (request) => {
        if (!request.url().startsWith('file:') && !request.url().startsWith(base)) outside.push(request.url());
      });
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(address);
      const first = page.locator('article[data-key="root-21"]');
      await first.locator('.head').waitFor();
      expect(await page.locator('article').count()).toBe(20);
      await first.locator('.head').click();
      await page.waitForFunction(() =>
        document.querySelector('article[data-key="root-21"] .summary')?.textContent?.includes('final sentinel'),
      );
      const messageOnly = page.locator('article[data-key="root-20"]');
      await messageOnly.locator('.head').click();
      await messageOnly.locator('.actviewstate').waitFor();
      expect(await messageOnly.locator('.actviewaction').count()).toBe(0);
      expect(await first.locator('.actlist .ask').count()).toBe(0);
      expect(await first.locator('.actviewaction').count()).toBe(1);
      await first.locator('.actviewaction').click();
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll('article[data-key="root-21"] .actlist .ask'))
          .at(-1)
          ?.textContent?.includes('Later prompt 12'),
      );
      expect(await first.locator('.actlist .ask').count()).toBe(13);
      expect(await first.locator('.actlist .run').count()).toBe(1);
      expect(await first.locator('.actlist .step, .actlist .reasoning').count()).toBe(0);
      await first.locator('.actviewaction').click();
      await page.waitForFunction(
        () => document.querySelectorAll('article[data-key="root-21"] .actlist .ask').length === 0,
      );
      const asks = first.locator('[data-control="asks:root-21"]');
      if (await asks.count()) await asks.click();
      await page.waitForFunction(() =>
        document.querySelector('article[data-key="root-21"]')?.textContent?.includes('Later prompt 12'),
      );
      expect(
        await first.locator('.summary a, .summary img, .summary iframe, .summary script, .summary [data-link]').count(),
      ).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { attacked?: boolean }).attacked)).toBeUndefined();
      expect(
        await page
          .locator('#composer:visible, .sessionlabelact:visible, .railact:visible, .railnewsplit:visible')
          .count(),
      ).toBe(0);
      await page.getByRole('button', { name: 'Older turns', exact: true }).click();
      await page.locator('article[data-key="root-0"]').waitFor();
      expect(await page.locator('article').count()).toBe(22);
      expect(await first.count()).toBe(1);
      await page.locator('#rail button.railcard').filter({ hasText: 'Linked session' }).click();
      await page.locator('article[data-key="child-0"]').waitFor();
      // An open Codex turn has no response, so its card shows the final answer that it recorded.
      const open = page.locator('article[data-key="child-0"]');
      await open.locator('.head').click();
      await open.locator('.sec > .summary').getByText('The final answer.').waitFor();
      await open.locator('.actviewstate').waitFor();
      expect(await open.locator('.headline').textContent()).toBe('The final answer.');
      expect(await open.locator('.head').getAttribute('aria-label')).toMatch(/\. The final answer\.(\n|$)/);
      expect(await open.getByText('Recorded details').count()).toBe(0);
      expect(await open.locator('.actrow.said .summary').textContent()).toContain('An ordinary message.');
      expect(await open.locator('.summary').locator('a, img, button, [data-link], [data-image]').count()).toBe(0);
      const retained = await page.evaluate(
        () => (window as unknown as { __arcExportMetrics: { retainedBytes: number } }).__arcExportMetrics.retainedBytes,
      );
      expect(retained).toBeLessThanOrEqual(EXPORT_LIMITS.retainedBytes);
      expect(outside).toEqual([]);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  it('copies every reply that a card draws, oldest first, with the ones behind its control', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto(`${base}/index.html`);
    // The Windows clipboard stores line breaks as CRLF.
    const clipboard = () => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'));
    const copy = async (key: string) => {
      const head = page.locator(`article[data-key="${key}"] .head`);
      await head.click({ button: 'right' });
      await page.locator('.demo-menu').getByRole('menuitem', { name: 'Copy Response' }).click({ timeout: 5_000 });
    };
    await page.locator('article[data-key="root-19"] .head').click();
    await page.locator('article[data-key="root-19"] .earlierreplies').waitFor();
    await copy('root-19');
    await expect.poll(clipboard).toBe(['Reply **1**', 'Reply **2**', 'Reply **3**', 'Answer 19'].join('\n\n---\n\n'));
    await copy('root-18');
    await expect.poll(clipboard).toBe('Answer 18');
    // An open Codex turn has a reply and no response of its own.
    await page.locator('#rail button.railcard').filter({ hasText: 'Linked session' }).click();
    await page.locator('article[data-key="child-0"]').waitFor();
    await copy('child-0');
    await expect.poll(clipboard).toBe('The final answer.\n\n![a shot](shot.png) and [a file](src/a.ts)');
    await page.close();
  });

  it('uses the production relationship navigation and local layout without mutation controls', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    await page.goto(pathToFileURL(path.join(directory, 'index.html')).href);
    const first = page.locator('article[data-key="root-21"]');
    await first.locator('.head').waitFor();
    await first.locator('.head').click();
    await first.locator('[data-control^="session:"]').filter({ hasText: 'Linked session' }).click();
    await page.locator('article[data-key="child-0"]').waitFor();
    await page.locator('.sessionparent').click();
    await first.waitFor();
    await page.locator('.sessionlayout').click();
    expect(await page.locator('[data-control="exportSession"]').count()).toBe(0);
    const one = page.locator('[data-control="layout:cardLayout:one-column"]');
    await one.click();
    await page.waitForFunction(() =>
      document.querySelector('[role="radio"][aria-checked="true"]')?.textContent?.includes('One column'),
    );
    await page.keyboard.press('Escape');
    await page.locator('[data-control="railsearch"]').click();
    const filter = page.locator('[data-control="railfilter"]');
    await filter.fill('agent:codex title:Linked');
    await page.waitForFunction(() => document.querySelectorAll('#rail button.railcard').length === 1);
    await filter.fill('');
    await page.evaluate(() => {
      const text = document.querySelector('article .summary');
      if (!text) throw new Error('The response is unavailable.');
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(await page.locator('.quotefloat:visible, .noteedit:visible').count()).toBe(0);
    expect(await page.locator('[data-control^="diff:"]').count()).toBe(0);
    await page.close();
  });

  it('keeps decoded compaction ages fixed and the selected archived root reachable across render phases and visits', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const writer = await ExportTransaction.create(tempDir('arc-site-clock-'));
    try {
      const capturedAt = Date.parse('2026-09-29T12:00:00Z');
      const at = capturedAt - 120_000;
      const sources = tempDir('arc-site-clock-sources-');
      const claude = path.join(sources, 'projects');
      const codex = path.join(sources, 'sessions');
      fs.mkdirSync(path.join(claude, 'project'), { recursive: true });
      fs.mkdirSync(codex);
      const rootFile = path.join(claude, 'project', 'root.jsonl');
      const childFile = path.join(claude, 'project', 'child.jsonl');
      fs.writeFileSync(
        rootFile,
        [
          {
            type: 'user',
            uuid: 'root-p',
            promptId: 'root-p',
            timestamp: new Date(at - 2000).toISOString(),
            message: { role: 'user', content: 'Review this session' },
          },
          {
            type: 'assistant',
            uuid: 'root-a',
            timestamp: new Date(at - 1000).toISOString(),
            message: {
              id: 'root-a',
              role: 'assistant',
              model: 'claude-sonnet-4-5',
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: 'Reviewed the session' }],
            },
          },
          {
            type: 'system',
            subtype: 'compact_boundary',
            timestamp: new Date(at).toISOString(),
            compactMetadata: { trigger: 'manual', preTokens: 1000, postTokens: 100 },
          },
          {
            type: 'user',
            uuid: 'empty-summary',
            isCompactSummary: true,
            timestamp: new Date(at).toISOString(),
            message: { role: 'user', content: '' },
          },
          {
            type: 'user',
            uuid: 'root-followup-p',
            promptId: 'root-followup-p',
            timestamp: new Date(at).toISOString(),
            message: { role: 'user', content: 'Continue reviewing' },
          },
          {
            type: 'assistant',
            uuid: 'root-followup-a',
            timestamp: new Date(at).toISOString(),
            message: {
              id: 'root-followup-a',
              role: 'assistant',
              model: 'claude-sonnet-4-5',
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: 'Continued reviewing' }],
            },
          },
          {
            type: 'system',
            subtype: 'compact_boundary',
            timestamp: new Date(at + 1).toISOString(),
            compactMetadata: { trigger: 'manual', preTokens: 1000, postTokens: 100 },
          },
          {
            type: 'user',
            uuid: 'summary',
            isCompactSummary: true,
            timestamp: new Date(at + 1).toISOString(),
            message: { role: 'user', content: 'Keep this recorded summary' },
          },
        ]
          .map((record) => JSON.stringify(record))
          .join('\n') + '\n',
      );
      fs.writeFileSync(
        childFile,
        [
          { type: 'custom-title', customTitle: 'Linked session' },
          {
            type: 'user',
            uuid: 'child-p',
            promptId: 'child-p',
            timestamp: new Date(at).toISOString(),
            message: { role: 'user', content: 'Inspect linked work' },
          },
          {
            type: 'assistant',
            uuid: 'child-a',
            timestamp: new Date(at + 1).toISOString(),
            message: {
              id: 'child-a',
              role: 'assistant',
              model: 'claude-sonnet-4-5',
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: 'Inspected linked work' }],
            },
          },
        ]
          .map((record) => JSON.stringify(record))
          .join('\n') + '\n',
      );
      const capture = await captureSessionExport(
        {
          root: {
            agent: 'claude',
            file: rootFile,
            sessionId: 'root',
            size: fs.statSync(rootFile).size,
            mtimeMs: fs.statSync(rootFile).mtimeMs,
          },
          roots: { claude, codex },
          capturedAt,
          readerLinks: [
            { parent: { agent: 'claude', sessionId: 'root' }, child: { agent: 'claude', sessionId: 'child' } },
          ],
          readerState: {
            archived: [{ agent: 'claude', sessionId: 'root' }],
            startedHere: [{ agent: 'claude', sessionId: 'root' }],
            agentRuns: [{ agent: 'claude', sessionId: 'child' }],
            prompted: [],
          },
        },
        writer,
      );
      const model = capture.model;
      const compactions = (
        await Promise.all(model.sessions[0].pages.map((key) => writer.readSpool<ExportPage>(key)))
      ).flatMap((page) => page.compactions);
      const empty = compactions.find((compaction) => compaction.summary === '')!;
      const real = compactions.find((compaction) => compaction.summary !== '')!;
      expect(empty).toBeDefined();
      expect(real).toBeDefined();
      const childKey = model.sessions[1].key;
      const childTurn = (await writer.readSpool<ExportPage>(model.sessions[1].pages[0])).turns[0].key;
      await projectSessionSite(model, writer, exportBrowserAssets());
      const captured = await writer.publish(capture.recheck);
      const page = await browser!.newPage();
      await page.emulateMedia({ colorScheme: 'light' });
      await page.clock.install();
      await page.addInitScript(() => {
        (window as unknown as { framesSeen: string[][] }).framesSeen = [];
        window.addEventListener('message', (event) => {
          if (event.data.type === 'render')
            (window as unknown as { framesSeen: string[][] }).framesSeen.push(event.data.hidden);
        });
      });
      await page.goto(pathToFileURL(captured.index).href);
      const card = page.locator(`[data-key="${empty.key}"]`);
      await card.waitFor();
      expect(await page.locator('html').getAttribute('data-theme')).toBe('light');
      expect(await page.locator('#demo-theme').inputValue()).toBe('light');
      await card.locator('[data-at]').evaluate((node) => {
        node.textContent = '';
      });
      await page.clock.runFor(2000);
      expect(await card.locator('[data-at]').getAttribute('data-at')).toBe(String(at));
      expect(await card.locator('[data-at]').innerText()).toBe('2 mins ago');
      await card.locator('.head').click();
      expect(await card.locator('.summary').count()).toBe(0);
      const summaryCard = page.locator(`[data-key="${real.key}"]`);
      await summaryCard.locator('.head').click();
      expect(await summaryCard.locator('.summary').innerText()).toBe('Keep this recorded summary');
      await page.locator('.railbucket').filter({ hasText: 'Archived' }).getByRole('button').click();
      const root = page.locator(`#rail .railcard[data-session="${model.root}"]`);
      await root.waitFor();
      expect(await root.getAttribute('aria-current')).toBe('true');
      await page.locator('#rail .railcard').filter({ hasText: 'Linked session' }).click();
      await page.locator(`article[data-key="${childTurn}"]`).waitFor();
      expect(await page.locator(`#rail .railcard[data-session="${childKey}"]`).getAttribute('aria-current')).toBe(
        'true',
      );
      await page.goBack();
      await card.waitFor();
      expect(await root.getAttribute('aria-current')).toBe('true');
      await page.goForward();
      await page.locator(`article[data-key="${childTurn}"]`).waitFor();
      const frames = await page.evaluate(() => (window as unknown as { framesSeen: string[][] }).framesSeen);
      expect(frames.length).toBeGreaterThanOrEqual(8);
      expect(frames.every((hidden) => hidden.length === 1 && hidden[0] === model.root)).toBe(true);
      expect(await page.locator('.railact:visible, #composer:visible, .railnewsplit:visible').count()).toBe(0);
      await page.close();
    } finally {
      await writer.dispose();
    }
  });

  it('restores real browser visits and page ranges with platform shortcuts and editable exclusions', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    for (const platform of ['Win32', 'MacIntel', 'Linux x86_64']) {
      const page = await browser!.newPage();
      await page.addInitScript(
        (platform) => Object.defineProperty(navigator, 'platform', { value: platform }),
        platform,
      );
      await page.goto(pathToFileURL(path.join(directory, 'index.html')).href);
      const newest = page.locator('article[data-key="root-21"]');
      const oldest = page.locator('article[data-key="root-0"]');
      const child = page.locator('article[data-key="child-0"]');
      await newest.waitFor();
      const initialLength = await page.evaluate(() => history.length);
      await page.getByRole('button', { name: 'Older turns', exact: true }).click();
      await oldest.waitFor();
      await page.locator('#rail button.railcard').filter({ hasText: 'Linked session' }).click();
      await child.waitFor();
      await page.goBack();
      await oldest.waitFor();
      expect(await newest.count()).toBe(1);
      await page.goBack();
      await newest.waitFor();
      expect(await oldest.count()).toBe(0);
      await page.goForward();
      await oldest.waitFor();
      await page.goForward();
      await child.waitFor();
      expect(await page.evaluate(() => history.length)).toBe(initialLength + 2);
      const back = platform === 'Win32' ? 'Alt+ArrowLeft' : platform === 'MacIntel' ? 'Control+-' : 'Control+Alt+-';
      const forward = platform === 'Win32' ? 'Alt+ArrowRight' : 'Control+Shift+-';
      await page.locator('[data-control="railsearch"]').click();
      const input = page.locator('[data-control="railfilter"]');
      await input.focus();
      const before = await page.evaluate(() => JSON.stringify(history.state));
      await page.keyboard.press(back);
      await page.keyboard.press(forward);
      expect(await page.evaluate(() => JSON.stringify(history.state))).toBe(before);
      await child.locator('.head').focus();
      await page.keyboard.press(back);
      await oldest.waitFor();
      await page.keyboard.press(forward);
      await child.waitFor();
      await page.goBack();
      await oldest.waitFor();
      await page.locator('#rail button.railcard').filter({ hasText: 'Review export' }).click();
      await newest.waitFor();
      expect(await oldest.count()).toBe(0);
      expect(await page.evaluate(() => history.state.arcExport.session)).toBe('root');
      expect(await page.evaluate(() => history.length)).toBe(initialLength + 2);
      await page.close();
    }
  });

  it('returns native and dispatched child headings to their older launching turn', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    for (const kind of ['subagent', 'dispatched'] as const) {
      const writer = await ExportTransaction.create(tempDir('arc-site-parent-'));
      const model = await sessionSiteFixture(writer);
      model.relationships[0] = { ...model.relationships[0], kind, turn: 'root-0' };
      const spool = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages.at(-1)!);
      spool.turns[0].relationships = ['reader-link'];
      model.sessions[0].pages[model.sessions[0].pages.length - 1] = await writer.spool(spool);
      await projectSessionSite(model, writer, exportBrowserAssets());
      const captured = await writer.publish(async () => {});
      const page = await browser!.newPage();
      await page.goto(pathToFileURL(captured.index).href);
      await page.locator('article[data-key="root-21"]').waitFor();
      await page.getByRole('button', { name: 'Older turns', exact: true }).click();
      const launch = page.locator('article[data-key="root-0"]');
      await launch.locator('.head').click();
      await launch.locator('[data-control^="session:"]').filter({ hasText: 'Linked session' }).click();
      await page.locator('article[data-key="child-0"]').waitFor();
      await page.locator('.sessionparent').click();
      await launch.waitFor();
      expect(await page.locator('article[data-key="root-21"]').count()).toBe(0);
      await page.close();
    }
  });

  it('rolls a bounded decoded page over and restores it through native history', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const writer = await ExportTransaction.create(tempDir('arc-site-rollover-'));
    const model = await sessionSiteFixture(writer);
    model.sessions = [model.sessions[0]];
    // The viewer drops the newer page only when both pages together exceed the retained byte limit.
    // A card holds its answer text about five times, so each page lands just above half of the limit.
    for (const index of [0, 1]) {
      const spool = await writer.readSpool<import('./exportdata').ExportPage>(model.sessions[0].pages[index]);
      spool.turns[0].blocks.find((block) => block.kind === 'answer')!.text =
        'x'.repeat(3.5 * 1024 * 1024) + ` complete ${index}`;
      model.sessions[0].pages[index] = await writer.spool(spool);
    }
    model.sessions[0].pages = model.sessions[0].pages.slice(0, 2);
    await projectSessionSite(model, writer, exportBrowserAssets());
    const captured = await writer.publish(async () => {});
    const pageBytes = exportedSiteData(captured.directory).manifest.sessions[0].pages.map((value) => value.bytes);
    expect(pageBytes).toHaveLength(2);
    expect(pageBytes[0] + pageBytes[1]).toBeGreaterThan(EXPORT_LIMITS.retainedBytes);
    const page = await browser!.newPage();
    await page.goto(pathToFileURL(captured.index).href);
    const newer = page.locator('article[data-key="root-21"]');
    const older = page.locator('article[data-key="root-20"]');
    await newer.waitFor();
    await page.getByRole('button', { name: 'Older turns', exact: true }).click();
    await older.waitFor();
    expect(await newer.count()).toBe(0);
    expect(
      await page.evaluate(
        () => (window as unknown as { __arcExportMetrics: { retainedBytes: number } }).__arcExportMetrics.retainedBytes,
      ),
    ).toBeLessThanOrEqual(EXPORT_LIMITS.retainedBytes);
    await page.goBack();
    await newer.waitFor();
    expect(await older.count()).toBe(0);
    await page.goForward();
    await older.waitFor();
    expect(await newer.count()).toBe(0);
    await page.close();
  }, 90_000);
});
