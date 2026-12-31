import { createServer, type Server } from 'node:http';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserOrNone, LINE_END, MENU_KEY } from '../test/browser.ts';
import { tempDir } from './temproot.ts';
import { demoPayload } from '../scripts/readme-fixture.ts';
import type { SessionStatChip } from './turncard';

describe('read-only web demo', () => {
  let browser: Awaited<ReturnType<typeof browserOrNone>>;
  let directory: string;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    browser = await browserOrNone();
    if (!browser) return;
    directory = tempDir('arc-web-demo-');
    const build = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/web-demo.ts', directory], {
      cwd: path.resolve(__dirname, '..'),
      encoding: 'utf8',
    });
    if (build.status !== 0) throw new Error(build.stderr || build.stdout);
    server = createServer((request, response) => {
      const name = path.basename(new URL(request.url ?? '/', 'http://localhost').pathname);
      const file = path.join(directory, name === 'arc-vscode' || !name ? 'index.html' : name);
      if (!fs.existsSync(file)) {
        response.writeHead(404).end();
        return;
      }
      response.setHeader(
        'Content-Type',
        name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html',
      );
      response.end(fs.readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    let address = server.address();
    while (
      address &&
      typeof address !== 'string' &&
      [6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080].includes(address.port)
    ) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      address = server.address();
    }
    if (!address || typeof address === 'string') throw new Error('Demo server has no port');
    base = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // The demo starts on the default Quick filters, which leave Unread off the head. These cases
  // add it with its pin in View, as a reader would, before they read the Unread count.
  const showUnread = async (page: Awaited<ReturnType<NonNullable<typeof browser>['newPage']>>) => {
    await page.locator('[data-control="railfilters"]').click();
    await page.locator('[data-control="railheadlens:unread"]').click();
    await page.keyboard.press('Escape');
  };

  it('downloads the selected invented graph and opens it offline with export restrictions', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const downloadPage = await browser!.newPage();
    downloadPage.setDefaultTimeout(5_000);
    await downloadPage.setViewportSize({ width: 390, height: 850 });
    for (const session of [
      '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91',
      '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60',
      '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12',
      'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43',
    ]) {
      await downloadPage.goto(`${base}/`);
      await downloadPage.locator('[data-control="picker"]').selectOption(session);
      await downloadPage.locator(`[data-control="sessionmenu:${session}"]`).click();
      const pending = downloadPage.waitForEvent('download');
      await downloadPage
        .locator('.demo-menu')
        .getByRole('menuitem', { name: 'Export Session as HTML...', exact: true })
        .click();
      const download = await pending;
      expect(download.suggestedFilename()).toBe(`export-${session}.html`);
      const file = path.join(directory, `download-${session}.html`);
      await download.saveAs(file);
      const html = fs.readFileSync(file, 'utf8');
      const manifest = JSON.parse(
        Buffer.from(html.match(/id="arc-data-manifest">([^<]+)<\/script>/)![1], 'base64').toString('utf8'),
      );
      expect(manifest.root).toBe(session);
      for (const captured of manifest.sessions) {
        const cost = manifest.stats[captured.key].find((stat: SessionStatChip) => stat.metric === 'cost');
        const live = (demoPayload(captured.key) as { stats: Record<string, SessionStatChip[]> }).stats[
          captured.key
        ].find((stat) => stat.metric === 'cost')!;
        expect(cost.dollars).toBe(live.dollars);
        expect(cost.partial).toBe(live.partial);
        expect(cost.detailList.heading.value).toBe(live.label);
        expect(cost.detail.startsWith(`Estimated total: ${live.label}`)).toBe(true);
        if (captured.key === '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12') {
          assert.deepEqual(captured.numbers.coverage, { usage: 'complete', cost: 'complete' });
          assert.doesNotMatch(cost.detail, /usage is incomplete|cost unavailable/);
          // A saved session carries no cache-expiry facts, so its cost detail has no expiry lead.
          assert.deepEqual(
            cost.detailList.entries,
            live.detailList!.entries.filter((entry) => !/^\d+ cache expir/.test(entry.label)),
          );
        }
      }
      expect(
        manifest.sessions
          .find((item: { key: string }) => item.key === session)
          .numbers.parts.every(
            (part: { scope: string }) =>
              part.scope !== 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43' ||
              session === 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43',
          ),
      ).toBe(true);
      const expectedSessions: Record<string, string[]> = {
        '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91': [
          '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91',
          'arc-demo-sketch',
          'arc-luna-read-state-tests',
          'arc-sol-read-state',
        ],
        '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60': [
          '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60',
          'arc-demo-review',
          'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43',
        ],
        '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12': ['9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12'],
        'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43': ['c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43'],
      };
      expect(manifest.sessions.map((item: { key: string }) => item.key).sort()).toEqual(expectedSessions[session]);
      expect(manifest.relationships.find((edge: { kind: string }) => edge.kind === 'reader-started')?.ownership).toBe(
        session === '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60' ? 'navigation' : undefined,
      );
      const offline = await browser!.newPage();
      const requests: string[] = [];
      offline.on('request', (request) => requests.push(request.url()));
      await offline.goto(pathToFileURL(file).href);
      await offline.locator(`article[data-key="${session}-t0"]`).waitFor();
      expect(await offline.locator('#list .turn').count()).toBeGreaterThan(0);
      expect(requests.every((url) => url === pathToFileURL(file).href)).toBe(true);
      expect(
        await offline
          .locator(
            '#prompt:visible,.quotefloat:visible,[data-control^="resume:"]:visible,[data-control^="diff:"]:visible',
          )
          .count(),
      ).toBe(0);
      await offline.locator('.sessionstats [data-metric="cost"]').click();
      const expectedDetail =
        session === 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43'
          ? ['Included above', '1 compaction', 'Claude Code records no usage for a compaction.']
          : ['Estimated total'];
      for (const text of expectedDetail)
        await expect.poll(() => offline.locator('#chippop').textContent()).toContain(text);
      if (session === 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43' && process.env.ARC_DEMO_SHOTS)
        await offline.screenshot({
          path: path.join(process.env.ARC_DEMO_SHOTS, 'offline-compaction-cost.png'),
          fullPage: true,
        });
      await offline.keyboard.press('Escape');
      if (session === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91') {
        const card = offline.locator(`article[data-key="${session}-t0"]`);
        const heading = card.locator('h3.cardheading button.head');
        if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click();
        const replies = card.locator('.sec > .summary');
        await replies.nth(1).waitFor();
        const texts = await replies.allTextContents();
        assert.equal(texts.length, 2);
        assert.match(texts[0], /The first regression test passes\./);
        assert.match(texts[1], /Finished sessions stay unread when you switch views\./);
        const history = offline.locator('#list .cardrecord .agentrow').filter({ hasText: 'Find earlier unread fixes' });
        const name = await history.locator('[data-metric="cost"]').getAttribute('aria-label');
        assert.match(name!, /Warning: 17% cached/);
        assert.doesNotMatch(name!, /Cache expiry affected/);
        if (process.env.ARC_DEMO_SHOTS)
          await offline.screenshot({
            path: path.join(process.env.ARC_DEMO_SHOTS, 'offline-subagent-cost.png'),
            fullPage: true,
          });
      }
      await offline.locator(`[data-control="sessionmenu:${session}"]`).click();
      expect(
        await offline
          .locator('.demo-menu')
          .getByRole('menuitem', { name: 'Export Session as HTML...', exact: true })
          .count(),
      ).toBe(0);
      expect(manifest.deliberatelyOmitted).toEqual(
        expect.arrayContaining(['raw-tools', 'reasoning', 'commands', 'patches', 'attachments', 'comments', 'drafts']),
      );
      if (process.env.ARC_DEMO_SHOTS) {
        fs.mkdirSync(process.env.ARC_DEMO_SHOTS, { recursive: true });
        fs.copyFileSync(file, path.join(process.env.ARC_DEMO_SHOTS, download.suggestedFilename()));
        await offline.screenshot({
          path: path.join(process.env.ARC_DEMO_SHOTS, `offline-${session}.png`),
          fullPage: true,
        });
      }
      await offline.close();
    }
    await downloadPage.close();
  }, 60_000);

  it('moves back and forward through selected sessions and parent links without changing saved labels or read marks', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    for (const width of [1280, 390]) {
      const page = await browser!.newPage();
      page.setDefaultTimeout(5_000);
      await page.setViewportSize({ width, height: 850 });
      await page.goto(`${base}/`);
      const picker = page.locator('[data-control="picker"]');
      await page.locator('[data-control="session:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').waitFor();
      const unchanged = async (messages: unknown[]) => {
        expect(
          await page.evaluate((messages) => {
            const api = (
              window as unknown as { acquireVsCodeApi(): { postMessage(message: unknown): void } }
            ).acquireVsCodeApi();
            let replies = 0;
            const count = () => replies++;
            window.addEventListener('message', count);
            for (const message of messages) api.postMessage(message);
            window.removeEventListener('message', count);
            return replies;
          }, messages),
        ).toBe(0);
      };
      const choose = async (session: string) => {
        if (width === 1280) await page.locator(`[data-control="rail:${session}"]`).first().click();
        else await picker.selectOption(session);
        await page.locator(`[data-control="session:${session}"]`).waitFor();
      };
      const move = async (button: number, session: string) => {
        await page.dispatchEvent('#list', 'mousedown', { button });
        await page.dispatchEvent('#list', 'mouseup', { button });
        await page.locator(`[data-control="session:${session}"]`).waitFor();
        expect(await picker.inputValue()).toBe(session);
      };
      await unchanged([
        { type: 'goBack' },
        { type: 'goForward' },
        { type: 'showSession', session: '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91' },
        { type: 'showSession', session: 'unknown-session' },
      ]);
      await choose('c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43');
      await page.locator('[data-control="sessionlabels:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]').click();
      await page.locator('#labelpop [data-control="label-find"]').fill('navigation');
      await page.locator('#labelpop input[data-control="label:navigation"]').check();
      await page
        .locator('.sessionlabels .sessionlabel')
        .filter({ hasText: /^navigation$/ })
        .waitFor();
      await page.keyboard.press('Escape');
      const readKeys = await page.evaluate(() => {
        const state = (window as unknown as { acquireVsCodeApi(): { getState(): { read: string[] } } })
          .acquireVsCodeApi()
          .getState();
        return state.read.filter((key) => key.startsWith('c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43:'));
      });
      expect(readKeys.length).toBeGreaterThan(0);
      await page.locator('[data-control="sessionparent:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').click();
      await page.locator('[data-control="session:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').waitFor();
      const responseLink = page.getByRole('link', { name: 'Open session: Check the demo read state', exact: true });
      for (const href of [
        'arc-session:unknown-session',
        'arc-session:%ZZ',
        'https://example.com/',
        'C:/demo/file.ts',
      ]) {
        await responseLink.evaluate((link, href) => {
          (link as HTMLElement).dataset.link = href;
        }, href);
        await responseLink.click();
        expect(await picker.inputValue()).toBe('2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60');
      }
      await responseLink.evaluate((link) => {
        (link as HTMLElement).dataset.link = 'arc-session:arc-demo-review';
      });
      await page.getByRole('link', { name: 'Open session: Check the demo read state', exact: true }).click();
      await page.locator('[data-control="session:arc-demo-review"]').waitFor();
      await unchanged([
        { type: 'showSession', session: 'unknown-session', responseLink: true },
        { type: 'openLink', href: 'https://example.com/' },
      ]);
      await move(3, '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60');
      await move(4, 'arc-demo-review');
      await move(3, '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60');
      await move(3, 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43');
      await page
        .locator('.sessionlabels .sessionlabel')
        .filter({ hasText: /^navigation$/ })
        .waitFor();
      await move(4, '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60');
      await move(3, 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43');
      await unchanged([
        { type: 'showSession', session: 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43' },
        { type: 'showReaderParent', session: 'unknown-parent' },
      ]);
      await move(4, '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60');
      await move(3, 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43');
      await choose('9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12');
      await unchanged([{ type: 'goForward' }]);
      await move(3, 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43');
      await page
        .locator('.sessionlabels .sessionlabel')
        .filter({ hasText: /^navigation$/ })
        .waitFor();
      expect(
        await page.evaluate(
          () =>
            (window as unknown as { acquireVsCodeApi(): { getState(): { read: string[] } } })
              .acquireVsCodeApi()
              .getState().read,
        ),
      ).toEqual(expect.arrayContaining(readKeys));
      await move(3, '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91');
      await unchanged([{ type: 'goBack' }]);
      await page.close();
    }
  });

  it('follows platform Back and Forward shortcuts and preserves editable keyboard actions', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    for (const [platform, back, forward] of [
      ['Win32', 'Alt+ArrowLeft', 'Alt+ArrowRight'],
      ['MacIntel', 'Control+-', 'Control+Shift+-'],
      ['Linux x86_64', 'Control+Alt+-', 'Control+Shift+-'],
    ]) {
      const page = await browser!.newPage();
      page.setDefaultTimeout(5_000);
      await page.addInitScript(
        (platform) => Object.defineProperty(navigator, 'platform', { value: platform }),
        platform,
      );
      await page.setViewportSize({ width: 390, height: 850 });
      await page.goto(`${base}/`);
      const picker = page.locator('[data-control="picker"]');
      await picker.selectOption('9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12');
      await page.locator('[data-control="session:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"]').waitFor();
      await page.locator('#prompt').fill('Keep this draft');
      await page.locator('#prompt').press(back);
      expect(await picker.inputValue()).toBe('9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12');
      expect(await page.locator('#prompt').inputValue()).toBe('Keep this draft');
      await page.locator('#list .session').first().focus();
      await page.keyboard.press(back);
      await page.locator('[data-control="session:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').waitFor();
      await page.locator('#list .session').first().focus();
      await page.keyboard.press(forward);
      await page.locator('[data-control="session:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"]').waitFor();
      expect(await picker.inputValue()).toBe('9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12');
      await page.close();
    }
  });

  it('keeps decorative chrome outside keyboard navigation and panel overlays reachable', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    for (const width of [1280, 390]) {
      for (const theme of ['dark', 'light']) {
        const page = await browser!.newPage();
        page.setDefaultTimeout(5_000);
        await page.setViewportSize({ width, height: 850 });
        // The demo keeps its own theme and window whatever the system asks. An export follows the system.
        await page.emulateMedia({ colorScheme: 'light' });
        await page.goto(`${base}/`);
        await page.locator('#composer .cctx').waitFor();
        expect(await page.locator('html').getAttribute('data-theme')).toBe('onedark');
        expect(await page.locator('.shell-tabs').isVisible()).toBe(true);
        await page.locator('#demo-theme').selectOption(theme);
        expect(await page.locator('.demo-shell').getAttribute('aria-hidden')).toBe('true');
        expect(
          await page
            .locator('.demo-shell button, .demo-shell a, .demo-shell input, .demo-shell select, .demo-shell [tabindex]')
            .count(),
        ).toBe(0);
        expect(await page.locator('.shell-activity').isVisible()).toBe(width === 1280);
        expect(await page.locator('.shell-titlebar').isVisible()).toBe(width === 1280);
        await page.locator('#demo-theme').focus();
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => !document.activeElement?.closest('.demo-shell'))).toBe(true);
        // Read actual boundaries rather than prescribed shell dimensions.
        const bounds = () =>
          page.evaluate(() => {
            const list = document.querySelector('#list')!.getBoundingClientRect();
            const composer = document.querySelector('#composer')!.getBoundingClientRect();
            const status = document.querySelector('#statusbar')!.getBoundingClientRect();
            const tabs = document.querySelector('.shell-tabs')!.getBoundingClientRect();
            const heading = document.querySelector('#list .sessionrow')!.getBoundingClientRect();
            const rail = document.querySelector('#rail')!.getBoundingClientRect();
            const panelLeft = getComputedStyle(document.body).paddingLeft;
            return {
              composerAligned: Math.abs(composer.left - list.left) < 1,
              statusAligned: Math.abs(status.left - parseFloat(panelLeft)) < 1,
              headingBelowTabs: heading.top >= tabs.bottom,
              railBelowTabs: rail.top >= tabs.bottom,
            };
          });
        await expect.poll(bounds).toMatchObject({
          composerAligned: true,
          statusAligned: true,
          headingBelowTabs: true,
          ...(width === 1280 ? { railBelowTabs: true } : {}),
        });
        await page.locator('#composer .cctx').focus();
        await page.locator('#composer-context-detail').waitFor({ state: 'visible' });
        const reachable = (selector: string) =>
          page.locator(selector).evaluate((element) => {
            const box = element.getBoundingClientRect();
            return (
              box.top >= 0 &&
              box.left >= 0 &&
              box.bottom <= innerHeight &&
              box.right <= innerWidth &&
              element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
            );
          });
        expect(await reachable('#composer-context-detail')).toBe(true);
        await page.keyboard.press('Escape');
        await page.locator('.sbrow').click();
        await page.locator('#usagepop').waitFor({ state: 'visible' });
        expect(await reachable('#usagepop')).toBe(true);
        await page.keyboard.press('Escape');
        await page.locator('#list .sessionrow .session').first().focus();
        await page.keyboard.press(MENU_KEY);
        await page.locator('.demo-menu').waitFor();
        expect(await reachable('.demo-menu')).toBe(true);
        await page.keyboard.press('Escape');
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        await expect.poll(bounds).toMatchObject({ composerAligned: true, statusAligned: true, headingBelowTabs: true });
        if (process.env.ARC_DEMO_SHOTS) {
          await page.evaluate(() => scrollTo(0, 0));
          await page.waitForFunction(() => scrollY === 0);
          fs.mkdirSync(process.env.ARC_DEMO_SHOTS, { recursive: true });
          await page.screenshot({ path: path.join(process.env.ARC_DEMO_SHOTS, `shell-${theme}-${width}.png`) });
        }
        await page.evaluate(() => scrollTo(0, 0));
        await page.waitForFunction(() => scrollY === 0);
        const sash = page.locator('#footsash');
        const prompt = page.locator('#prompt');
        await prompt.fill('Opening prompt line\nSecond prompt line\nThird prompt line');
        const expandedPrompt = () =>
          page.evaluate(() => {
            const tabs = document.querySelector('.shell-tabs')!.getBoundingClientRect();
            const sash = document.querySelector('#footsash')!.getBoundingClientRect();
            const prompt = document.querySelector<HTMLTextAreaElement>('#prompt')!;
            const field = prompt.getBoundingClientRect();
            const style = getComputedStyle(prompt);
            const openingTop = field.top + parseFloat(style.paddingTop);
            const openingBottom = openingTop + parseFloat(style.lineHeight);
            return {
              separatorBelowFrame: sash.top >= tabs.bottom,
              openingBelowFrame: openingTop >= tabs.bottom,
              openingVisible: prompt.scrollTop === 0 && openingBottom <= field.bottom,
            };
          });
        for (const method of ['keyboard', 'drag']) {
          await sash.press('Home');
          if (method === 'keyboard') await sash.press('End');
          else {
            const box = (await sash.boundingBox())!;
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + box.width / 2, 0);
            await page.mouse.up();
          }
          await page.waitForFunction(() => {
            const sash = document.querySelector('#footsash')!;
            return sash.getAttribute('aria-valuenow') === sash.getAttribute('aria-valuemax');
          });
          expect(Number(await sash.getAttribute('aria-valuenow'))).toBeGreaterThan(
            Number(await sash.getAttribute('aria-valuemin')),
          );
          if (process.env.ARC_DEMO_SHOTS)
            await page.screenshot({
              path: path.join(process.env.ARC_DEMO_SHOTS, `maximum-${method}-${theme}-${width}.png`),
            });
          await expect.poll(expandedPrompt).toEqual({
            separatorBelowFrame: true,
            openingBelowFrame: true,
            openingVisible: true,
          });
          expect(await reachable('#footsash')).toBe(true);
        }
        await page.close();
      }
    }
  }, 60_000);

  it('resolves context detail, exposes three turns and opens the default cross-provider dispatch', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    for (const width of [1280, 390]) {
      for (const theme of ['dark', 'light']) {
        const page = await browser!.newPage();
        page.setDefaultTimeout(5_000);
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${base}/`);
        await page.locator('#demo-theme').selectOption(theme);
        await page.locator('#list .turn').first().waitFor();
        expect(await page.locator('#list .turn').count()).toBe(3);
        expect(
          await page.locator('#list .turn h3.cardheading button.head').first().getAttribute('aria-label'),
        ).toContain('Claude');
        const capture = async (state: string) => {
          if (!process.env.ARC_DEMO_SHOTS) return;
          fs.mkdirSync(process.env.ARC_DEMO_SHOTS, { recursive: true });
          await page.mouse.move(0, 0);
          await page.screenshot({
            path: path.join(process.env.ARC_DEMO_SHOTS, `${state}-${theme}-${width}.png`),
            fullPage: true,
          });
        };
        const main = page.locator('#list .turn').first();
        const details = main.locator('.summary details').first();
        await details.locator('summary').click();
        await details.locator('p').first().waitFor({ state: 'visible' });
        await expect
          .poll(async () => (await details.locator('p').first().innerText()).trim().length)
          .toBeGreaterThan(0);
        await capture('details-open');
        await details.locator('summary').click();
        await expect.poll(() => details.getAttribute('open')).toBeNull();
        // Only a build that loaded the highlighter wraps fenced code in token spans.
        const turns = page.locator('#list .turn');
        await turns.nth(0).locator('pre .tok-add').first().waitFor();
        await turns.nth(0).locator('pre .tok-del').first().waitFor();
        await turns.nth(1).locator('pre [class^="tok-"]').first().waitFor();
        await turns.nth(2).locator('pre [class^="tok-"]').first().waitFor();
        await main.locator('.chips [data-metric="rate"]').click();
        await page.locator('#chippop.pinned').waitFor({ state: 'visible' });
        await page.locator('#chippop .chippopitemhead').getByText('Output', { exact: true }).waitFor();
        await capture('main-speed');
        await page.keyboard.press('Escape');
        const timelineLayout = page.locator('[data-control^="sessionlayout:"]');
        const reply = 'The first regression test passes.';
        const message = 'The view-switching test shows an unread result';
        const activity = main.locator('.activitysec .saidtext');
        const earlier = main.locator('.earliertexts .saidtext');
        await activity.getByText(reply).waitFor();
        await activity.getByText(message).waitFor();
        await earlier.getByText(reply).waitFor({ state: 'hidden' });
        await capture('response-latest');

        await timelineLayout.click();
        // No editor can open its settings from the demo.
        assert.equal(await page.locator('[data-control="settings-open"]').count(), 0);
        await page.locator('[data-control="layout:response:replies"]').click();
        await page.keyboard.press('Escape');
        await earlier.getByText(reply).waitFor();
        await activity.getByText(reply).waitFor({ state: 'hidden' });
        await activity.getByText(message).waitFor();
        await capture('response-replies');

        await timelineLayout.click();
        await page.locator('[data-control="layout:response:replies-and-messages"]').click();
        await page.keyboard.press('Escape');
        await earlier.getByText(reply).waitFor();
        await earlier.getByText(message).waitFor();
        await activity.getByText(message).waitFor({ state: 'hidden' });
        await capture('response-replies-and-messages');

        await timelineLayout.click();
        await page.locator('[data-control="layout:response:latest"]').click();
        await page.keyboard.press('Escape');
        await activity.getByText(reply).waitFor();
        await main.locator('h3.cardheading button.head > .glyph').click();
        await main.locator('.chips [data-metric="rate"]').click();
        await page.locator('#chippop.pinned .chippopitemhead').getByText('Output', { exact: true }).waitFor();
        await capture('main-speed-timeline');
        await page.keyboard.press('Escape');
        await main.locator('h3.cardheading button.head > .glyph').click();
        const history = main.locator('.cardrecord .agentrow').filter({ hasText: 'Find earlier unread fixes' });
        await history.locator('[data-metric="cost"]').press('Enter');
        await page.locator('#chippopnested.pinned .costsection').first().waitFor({ state: 'visible' });
        await page
          .locator('#chippopnested .chippopwarning')
          .filter({ hasText: 'Cache expiry affected 1 request' })
          .waitFor();
        await capture('subagent-cost');
        await history.locator('[data-metric="cost"]').press('Enter');
        await page.locator('#chippopnested').waitFor({ state: 'hidden' });
        await history.locator('[data-metric="rate"]').press('Enter');
        await page.locator('#chippopnested.pinned .chippopitemhead').getByText('Output', { exact: true }).waitFor();
        await capture('subagent-speed');
        await history.locator('[data-metric="rate"]').press('Enter');
        await page.locator('#chippopnested').waitFor({ state: 'hidden' });
        await main.locator('.chips [data-metric="context"]').click();
        await page.locator('#chippop.pinned .sharerows').waitFor({ state: 'visible' });
        expect(await page.locator('#chippop .sharerows .costrow').count()).toBe(2);
        await capture('subagent-context');
        await page.keyboard.press('Escape');
        await page.locator('.sessionstats [data-metric="context"]').click();
        await page.locator('#chippop.pinned .popmainhead .chippoplabel').waitFor();
        await page.locator('#chippop.pinned .popmainbar').waitFor();
        await capture('session-context');
        await page.keyboard.press('Escape');
        await page.locator('.sessionstats [data-metric="cache-expiry"]').click();
        await page.locator('#chippop').waitFor({ state: 'visible' });
        await capture('session-cache-expiry');
        await page.keyboard.press('Escape');
        for (const session of ['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91', 'arc-codex-read-state']) {
          if (width === 1280) await page.locator(`[data-control="rail:${session}"]`).first().click();
          else await page.locator('[data-control="picker"]').selectOption(session);
          await page.locator('.cctx').focus();
          const detail = page.locator('#composer-context-detail');
          await detail
            .getByText(session === 'arc-codex-read-state' ? 'Instructions' : 'System prompt', { exact: true })
            .waitFor({ state: 'visible' });
          expect(await detail.textContent()).not.toContain('Loading');
          if (session !== 'arc-codex-read-state') {
            const children = await detail.locator('.context-messages .context-message-children li').allTextContents();
            const names = [
              'Tool results',
              'Assistant messages',
              'Tool calls',
              'User messages',
              'Redirected context',
              'Unattributed',
            ];
            assert.equal(children.length, names.length);
            assert.ok(children.every((text, index) => text.trim().startsWith(names[index])));
          }
          const idle = detail.getByRole('button', { name: 'Compact when idle' });
          const checkIdle = async (on: string) => expect.poll(() => idle.getAttribute('aria-pressed')).toBe(on);
          await checkIdle('false');
          if (session !== 'arc-codex-read-state') {
            await idle.click();
            await checkIdle('true');
          } else {
            await page.keyboard.press('Escape');
            await page.locator('[data-control^="sessionlayout:"]').click();
            await page.locator('[data-control="autocompact:whenIdle:true"]').click();
            await page.keyboard.press('Escape');
            await page.locator('.cctx').focus();
            await checkIdle('true');
            await page.keyboard.press('Escape');
            await page.locator('[data-control^="sessionlayout:"]').click();
            await page.locator('[data-control="autocompact:whenIdle:false"]').click();
            await page.keyboard.press('Escape');
            await page.locator('.cctx').focus();
            await checkIdle('false');
          }
          if (process.env.ARC_DEMO_SHOTS) {
            fs.mkdirSync(process.env.ARC_DEMO_SHOTS, { recursive: true });
            await page.screenshot({
              path: path.join(process.env.ARC_DEMO_SHOTS, `context-${session}-${theme}-${width}.png`),
              fullPage: true,
            });
          }
          await page.keyboard.press('Escape');
        }
        if (width === 1280)
          await page.locator('[data-control="rail:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').first().click();
        else await page.locator('[data-control="picker"]').selectOption('7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91');
        const child = page.locator('#list .cardrecord [data-control$=":arc-demo-sketch"]');
        await child.waitFor();
        if (process.env.ARC_DEMO_SHOTS)
          await page.screenshot({
            path: path.join(process.env.ARC_DEMO_SHOTS, `default-${theme}-${width}.png`),
            fullPage: true,
          });
        await child.click();
        await page.locator('[data-control="session:arc-demo-sketch"]').waitFor();
        await page.locator('.cctx').focus();
        expect(await page.locator('#composer-context-detail .context-idle').count()).toBe(0);
        await page.keyboard.press('Escape');
        expect(await page.locator('#list .turn .head').first().getAttribute('aria-label')).toContain('Codex');
        await page.locator('[data-control="sessionparent:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').click();
        await page.locator('[data-control="session:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').waitFor();
        await page.locator('.cctx').focus();
        await expect
          .poll(() => page.locator('#composer-context-detail .context-idle').getAttribute('aria-pressed'))
          .toBe('true');
        await page.keyboard.press('Escape');
        await page.locator('[data-control^="sessionlayout:"]').click();
        await page.locator('[data-control="autocompact:whenIdle:true"]').click();
        await page.keyboard.press('Escape');
        await page.locator('.cctx').focus();
        await expect
          .poll(() => page.locator('#composer-context-detail .context-idle').getAttribute('aria-pressed'))
          .toBe('true');
        await page.locator('#composer-context-detail .context-idle').click();
        await page.keyboard.press('Escape');
        await page.locator('[data-control^="sessionlayout:"]').click();
        await page.locator('[data-control="autocompact:whenIdle:false"]').click();
        await page.keyboard.press('Escape');
        await page.locator('.cctx').focus();
        await expect
          .poll(() => page.locator('#composer-context-detail .context-idle').getAttribute('aria-pressed'))
          .toBe('false');
        await page.keyboard.press('Escape');
        expect(await page.locator('#list .turn').count()).toBe(3);
        if (width === 1280) {
          await page.locator('[data-control="railarchived"]').click();
          await page.locator('[data-control="rail:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]').first().click();
        } else await page.locator('[data-control="picker"]').selectOption('c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43');
        await page.locator('#list .compaction [data-metric="cost"]').click();
        await page.locator('#chippop.pinned .costsection').first().waitFor({ state: 'visible' });
        await capture('compaction-cost');
        await page.keyboard.press('Escape');
        await page.close();
      }
    }
  }, 60_000);

  it('explores the real rail, Activity, a cost detail, and themes at a project path', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto(`${base}/arc-vscode/`);
    await page.locator('[data-control="rail:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').first().waitFor();
    const failedRun = page.locator('.activitysec button.actrow.run[data-control$=":run:17"]');
    await page.locator('.activitysec .actviewaction').click();
    await failedRun.waitFor();
    expect(await failedRun.getAttribute('aria-expanded')).toBe('false');
    await failedRun.click();
    expect(await failedRun.getAttribute('aria-expanded')).toBe('true');
    if (process.env.ARC_DEMO_SHOTS) {
      fs.mkdirSync(process.env.ARC_DEMO_SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.ARC_DEMO_SHOTS, 'desktop.png'), fullPage: true });
    }
    await page.locator('.activitysec .saidtext').getByText('The view-switching test shows an unread result').waitFor();
    await page.locator('.activitysec [data-control^="activity-skills:"]').waitFor();
    expect(await page.locator('[data-bucket="railgroup:view:review"]').count()).toBe(1);
    await page.locator('.activitysec .actcode').getByText('read-state test failed after switching views').waitFor();
    await page.locator('.activitysec .actcode').getByText('read-state test passed').waitFor();
    await page.locator('[data-control="railpin:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"]').first().click();
    await page.locator('[data-control="railpin:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"]').first().click();
    await page.locator('[data-control="railpin:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"].is-pinned').first().waitFor();
    expect(
      await page
        .locator('[data-control="rail:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"]')
        .first()
        .getAttribute('aria-label'),
    ).toContain('pinned');
    await page.locator('[data-control="rail:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"]').first().click();
    await page.waitForFunction(() => document.querySelectorAll('#list .turn').length === 5);
    expect(
      await page.locator('[data-control="railpin:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"].is-pinned').count(),
    ).toBeGreaterThan(0);
    await page.locator('[data-control="railpin:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"]').first().click();
    expect(
      await page
        .locator('[data-control="rail:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"]')
        .first()
        .getAttribute('aria-label'),
    ).not.toContain('pinned');
    const heading = page.locator('#list .turn h3.cardheading button.head').first();
    if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click();
    await page.locator('#list .turn .recordfiles').first().waitFor({ state: 'visible' });
    await page.locator('#list .turn [data-metric="cost"]').first().click();
    await page.locator('#chippop').waitFor({ state: 'visible' });
    await page.locator('[data-control="railsearch"]').click();
    await page.locator('.railfilter').fill('agent:claude');
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('#rail .railcard')).every((row) => row.textContent?.includes('Claude')),
    );
    expect(await page.locator('#rail .railcard').count()).toBeGreaterThan(0);
    expect(await page.locator('[data-control="rail:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').count()).toBeGreaterThan(0);
    expect(await page.locator('[data-control="rail:arc-codex-read-state"]').count()).toBe(0);
    await page.locator('.railfilter').fill('id:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91 OR id:arc-cache-run');
    await expect
      .poll(() =>
        page
          .locator('[data-control^="rail:"]')
          .evaluateAll((rows) => [...new Set(rows.map((row) => row.getAttribute('data-control')))].sort()),
      )
      .toEqual(['rail:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91', 'rail:arc-cache-run']);
    await page.locator('[data-control="railclear"]').click();
    await page.locator('[data-control="railcount:running"]').click();
    expect(await page.locator('[data-control="railcount:running"]').getAttribute('aria-pressed')).toBe('true');
    await page.locator('[data-control="railcount:running"]').click();
    await showUnread(page);
    await page.locator('[data-control="railcount:unread"]').click();
    expect(await page.locator('[data-control="railcount:unread"]').getAttribute('aria-pressed')).toBe('true');
    await page.locator('[data-control="railcount:unread"]').click();
    await page.locator('#demo-theme').selectOption('dark');
    expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');
    await page.locator('#demo-theme').selectOption('light');
    expect(await page.locator('body').getAttribute('class')).toBe('vscode-light');
    await page.locator('#demo-theme').selectOption('onedark');
    expect(await page.locator('html').getAttribute('data-theme')).toBe('onedark');
  }, 60_000);

  it('keeps narrow cost detail reachable', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`${base}/`);
    await page.locator('[data-control="picker"]').waitFor();
    expect(await page.locator('#list > .controls').isVisible()).toBe(true);
    const heading = page.locator('#list .turn h3.cardheading button.head').first();
    if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click();
    await page.locator('#list .turn .summary').first().waitFor({ state: 'visible' });
    await page.locator('#list .turn [data-metric="cost"]').first().click();
    await page.locator('#chippop.pinned').waitFor({ state: 'visible' });
    const detail = await page.evaluate(() => {
      const pop = document.querySelector<HTMLElement>('#chippop')!;
      const heading = pop.querySelector<HTMLElement>('.chippophead')!;
      const rect = pop.getBoundingClientRect();
      const headRect = heading.getBoundingClientRect();
      const top = document.elementFromPoint(headRect.left + headRect.width / 2, headRect.top + headRect.height / 2);
      return { top: rect.top, bottom: rect.bottom, reachable: pop.contains(top) };
    });
    expect(detail.top).toBeGreaterThanOrEqual(0);
    expect(detail.bottom).toBeLessThanOrEqual(800);
    expect(detail.reachable).toBe(true);
    if (process.env.ARC_DEMO_SHOTS) {
      await page.screenshot({ path: path.join(process.env.ARC_DEMO_SHOTS, 'narrow-cost.png'), fullPage: true });
    }
  });

  it('comments on selected response text and retains turn ownership through navigation, edits, and deletion', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    for (const width of [1280, 390]) {
      for (const theme of ['dark', 'light']) {
        const page = await browser!.newPage();
        page.setDefaultTimeout(5_000);
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${base}/arc-vscode/`);
        await page.locator('#demo-theme').selectOption(theme);
        const comments = () =>
          page.evaluate(
            () =>
              (
                window as unknown as {
                  acquireVsCodeApi(): {
                    getState(): {
                      comments: { id: string; sessionId: string; turnKey: string; quote: string; note: string }[];
                    };
                  };
                }
              )
                .acquireVsCodeApi()
                .getState().comments,
          );
        const navigate = async (session: string) => {
          if (width === 1280) await page.locator(`[data-control="rail:${session}"]`).first().click();
          else await page.locator('[data-control="picker"]').selectOption(session);
          await page.locator(`[data-control="session:${session}"]`).waitFor();
        };
        await page.locator('[data-control="session:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').waitFor();
        expect(
          (await comments()).filter((entry) => entry.sessionId === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91'),
        ).toEqual([]);
        expect(await page.locator('#list .linemark, #list .cmark').count()).toBe(0);
        expect(await page.locator('[data-composer-slot="annotations"] .cchip').count()).toBe(0);
        await navigate('9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12');
        expect(
          await page.locator('[data-control="railpin:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"].is-pinned').count(),
        ).toBeGreaterThan(0);
        const pinnedComment = (await comments()).find((entry) => entry.id === 'comment-open-changes')!;
        expect(pinnedComment.sessionId).toBe('9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12');
        const pinnedResponse = page.locator('#list .turn .summary').first();
        expect(await pinnedResponse.evaluate((response) => response.closest<HTMLElement>('.turn')!.dataset.key)).toBe(
          pinnedComment.turnKey,
        );
        await pinnedResponse.locator('.cmark').waitFor();
        expect(await pinnedResponse.locator('.cmark').textContent()).toBe(pinnedComment.quote);
        await page.locator(`[data-control="linemark:${pinnedComment.id}"]`).first().waitFor();
        expect(await page.locator('[data-composer-slot="annotations"] .cchip').count()).toBe(1);
        await navigate('7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91');
        const summary = page.locator('#list .turn .summary').first();
        await summary.waitFor({ state: 'visible' });
        await summary.scrollIntoViewIfNeeded();
        const selected = await summary.evaluate((response) => {
          const range = document.createRange();
          range.selectNodeContents(response.querySelector('p')!);
          const selection = window.getSelection()!;
          selection.removeAllRanges();
          selection.addRange(range);
          document.dispatchEvent(new Event('selectionchange'));
          return { quote: selection.toString().trim(), key: response.closest<HTMLElement>('.turn')!.dataset.key };
        });
        if (width === 1280) {
          const endpoints = await summary.evaluate((response) => {
            // A press inside a selection drags the selected text, so the drag below starts with none.
            window.getSelection()!.removeAllRanges();
            const text = response.querySelector('p')!.firstChild!;
            const range = document.createRange();
            range.setStart(text, 0);
            range.setEnd(text, 1);
            const start = range.getBoundingClientRect();
            range.setStart(text, 24);
            range.setEnd(text, 25);
            const end = range.getBoundingClientRect();
            return {
              start: { x: start.left + 1, y: start.top + start.height / 2 },
              end: { x: end.right - 1, y: end.top + end.height / 2 },
            };
          });
          await page.mouse.move(endpoints.start.x, endpoints.start.y);
          await page.mouse.down();
          await page.mouse.move(endpoints.end.x, endpoints.end.y, { steps: 8 });
          await page.mouse.up();
          selected.quote = await page.evaluate(() => window.getSelection()!.toString().trim());
        }
        expect(selected.quote.length).toBeGreaterThan(0);
        if (process.env.ARC_DEMO_SHOTS) {
          fs.mkdirSync(process.env.ARC_DEMO_SHOTS, { recursive: true });
          await page.screenshot({ path: path.join(process.env.ARC_DEMO_SHOTS, `selection-${theme}-${width}.png`) });
        }
        await page.locator('.quotefloat').waitFor({ state: 'visible' });
        if (width === 1280) await page.locator('.quoteact').click();
        else await page.keyboard.press('c');
        const area = page.locator('.notearea');
        await area.waitFor({ state: 'visible' });
        expect(await area.evaluate((element) => element === document.activeElement)).toBe(true);
        await area.fill('Please check this response');
        if (process.env.ARC_DEMO_SHOTS)
          await page.screenshot({ path: path.join(process.env.ARC_DEMO_SHOTS, `editor-${theme}-${width}.png`) });
        if (width === 1280) await page.locator('.notesave').click();
        else await area.press('Enter');
        await expect.poll(comments).toContainEqual(
          expect.objectContaining({
            sessionId: '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91',
            turnKey: selected.key,
            quote: selected.quote,
            note: 'Please check this response',
          }),
        );
        const comment = (await comments()).find((entry) => entry.note === 'Please check this response')!;
        const mark = page.locator(`[data-control="linemark:${comment.id}"]`).first();
        await mark.waitFor();
        if (process.env.ARC_DEMO_SHOTS)
          await page.screenshot({ path: path.join(process.env.ARC_DEMO_SHOTS, `saved-${theme}-${width}.png`) });
        await navigate('9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12');
        expect(await page.locator(`[data-control="linemark:${comment.id}"]`).count()).toBe(0);
        await page.dispatchEvent('#list', 'mousedown', { button: 3 });
        await page.dispatchEvent('#list', 'mouseup', { button: 3 });
        await mark.waitFor();
        await page.dispatchEvent('#list', 'mousedown', { button: 4 });
        await page.dispatchEvent('#list', 'mouseup', { button: 4 });
        await page.locator('[data-control="session:9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12"]').waitFor();
        expect(await page.locator(`[data-control="linemark:${comment.id}"]`).count()).toBe(0);
        await page.dispatchEvent('#list', 'mousedown', { button: 3 });
        await page.dispatchEvent('#list', 'mouseup', { button: 3 });
        await mark.waitFor();
        await mark.focus();
        await mark.press('Enter');
        await page.locator(`[data-control="noteedit:${comment.id}"]`).press('Enter');
        await area.fill('Please check both providers');
        await area.press('Enter');
        await expect
          .poll(comments)
          .toContainEqual(expect.objectContaining({ id: comment.id, note: 'Please check both providers' }));
        await navigate('9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12');
        await navigate('7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91');
        await mark.press('Enter');
        await page.locator(`[data-control="notedel:${comment.id}"]`).press('Enter');
        await expect.poll(comments).not.toContainEqual(expect.objectContaining({ id: comment.id }));
        await navigate('9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12');
        await navigate('7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91');
        expect(await page.locator(`[data-control="linemark:${comment.id}"]`).count()).toBe(0);
        const heading = page.locator('#list .turn h3.cardheading button.head').first();
        // A tint around the space between two flex or grid parts becomes one more part and moves its neighbors.
        const tintedSpaces = () =>
          page
            .locator('#list')
            .locator('.csel, .cmark')
            .evaluateAll((tints) =>
              tints
                .filter(
                  (tint) =>
                    /^[ \t\n\r\f]*$/.test(tint.textContent) &&
                    /(?:flex|grid)$/.test(getComputedStyle(tint.parentElement!).display),
                )
                .map((tint) => tint.parentElement!.className),
            );
        const select = (target: ReturnType<typeof page.locator>) =>
          target.evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const selection = window.getSelection()!;
            selection.removeAllRanges();
            selection.addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
          });
        const headingText = await heading.textContent();
        await heading.focus();
        await heading.press(MENU_KEY);
        await page.locator('.demo-menu').getByRole('menuitem', { name: 'Add Comment' }).press('Enter');
        await area.waitFor({ state: 'visible' });
        expect(await heading.locator('.csel').count()).toBeGreaterThan(1);
        expect(await tintedSpaces(), 'the comment box added parts to a row').toEqual([]);
        expect(await heading.textContent(), 'the comment box changed the copied heading text').toBe(headingText);
        const atBoxTop = await page.locator('.quotefloat').evaluate((box) => {
          const { left, top, width } = box.getBoundingClientRect();
          // The tabs of the editor frame let the pointer through, so the hit test must include them.
          const tabs = document.querySelector<HTMLElement>('.shell-tabs')!;
          tabs.style.pointerEvents = 'auto';
          const hit = document.elementFromPoint(left + width / 2, top + 1);
          tabs.style.pointerEvents = '';
          return box.contains(hit) ? 'comment box' : hit?.id || hit?.className;
        });
        expect(atBoxTop, 'another part covers the top of the comment box').toBe('comment box');
        await area.press('Escape');
        expect(await page.locator('.noteedit').count()).toBe(0);
        expect(
          (await comments())
            .filter((entry) => entry.sessionId === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91')
            .map((entry) => entry.id),
        ).toEqual([]);
        const row = page.locator('#list .turn .agentrow', { hasText: 'Find earlier unread fixes' }).first();
        // The row starts just above the prompt box, so its open comment list has no room below for the edit box.
        // A scroll event closes an open comment list, so the event of this scroll must arrive before the list opens.
        const scroll = await row.evaluateHandle((node) => {
          const prompt = document.querySelector('#composer')!.getBoundingClientRect();
          const before = window.scrollY;
          let delivered = false;
          const onScroll = () => {
            delivered = true;
          };
          window.addEventListener('scroll', onScroll);
          window.scrollBy(0, node.getBoundingClientRect().top - prompt.top + 30);
          const moved = window.scrollY !== before;
          return { ready: () => !moved || delivered, dispose: () => window.removeEventListener('scroll', onScroll) };
        });
        try {
          await page.waitForFunction((scroll) => scroll.ready(), scroll);
        } finally {
          await scroll.evaluate((scroll) => scroll.dispose());
          await scroll.dispose();
        }
        await select(row);
        await page.locator('.quotefloat').waitFor({ state: 'visible' });
        await page.keyboard.press('c');
        await area.fill('Which fixes does this row cover?');
        await area.press('Enter');
        await row.locator('.cmark').first().waitFor();
        expect(await tintedSpaces(), 'the saved comment added parts to a row').toEqual([]);
        const rowComment = (await comments()).find((entry) => entry.note === 'Which fixes does this row cover?')!;
        const rowMark = page.locator(`[data-control="linemark:${rowComment.id}"]`).first();
        await rowMark.press('Enter');
        await page.locator(`[data-control="noteedit:${rowComment.id}"]`).click();
        // The list for this comment is taller than the space between the headings and the prompt box.
        const longNote = 'Which fixes does this row cover? '.repeat(60).trim();
        await area.fill(longNote);
        await page.locator('.markfloat .notesave').click({ trial: true });
        // The window becomes shorter during the edit, and the reader must still reach Save.
        await page.setViewportSize({ width, height: 600 });
        await page.locator('.markfloat .notesave').click();
        await expect.poll(comments).toContainEqual(expect.objectContaining({ id: rowComment.id, note: longNote }));
        await page.setViewportSize({ width, height: 850 });
        await rowMark.press('Enter');
        await page.locator(`[data-control="notedel:${rowComment.id}"]`).click();
        await expect.poll(comments).not.toContainEqual(expect.objectContaining({ id: rowComment.id }));
        // The list closes under the pointer, which then opens the detail of a figure behind it.
        await page.mouse.move(0, 0);
        // The selection starts above the headings and ends below the prompt box.
        const body = page.locator('#list .turn .body').first();
        await body.evaluate((node) => window.scrollBy(0, node.getBoundingClientRect().top));
        await select(body);
        await page.locator('.quoteact').click();
        await area.waitFor({ state: 'visible' });
        await area.press('Escape');
        // The selection starts just below the session heading.
        const line = page.locator('#list .turn .summary p').first();
        await line.evaluate((node) => {
          const heading = document.querySelector('.sessionrow')!.getBoundingClientRect();
          window.scrollBy(0, node.getBoundingClientRect().top - heading.bottom - 4);
        });
        await select(line);
        await page.locator('.quoteact').click();
        await area.waitFor({ state: 'visible' });
        await area.press('Escape');
        await page.close();
      }
    }
  }, 60_000);

  describe.each(['Win32', 'MacIntel', 'Linux x86_64'])('host actions on %s', (platform) => {
    it('blocks host actions, forged render messages, and file bytes', async (t) => {
      if (!browser) t.skip('Edge or Chrome is required');
      const page = await browser!.newPage();
      page.setDefaultTimeout(5_000);
      await page.addInitScript(
        (platform) => Object.defineProperty(navigator, 'platform', { value: platform }),
        platform,
      );
      await page.setViewportSize({ width: 390, height: 800 });
      const requests: string[] = [];
      const warnings: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'warning') warnings.push(message.text());
      });
      page.on('request', (request) => requests.push(request.url()));
      await page.goto(`${base}/`);
      await page.locator('[data-control="picker"]').waitFor();
      await page.locator('#list .turn .cardrecord').first().waitFor();
      if (process.env.ARC_DEMO_SHOTS) {
        fs.mkdirSync(process.env.ARC_DEMO_SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(process.env.ARC_DEMO_SHOTS, 'narrow.png'), fullPage: true });
      }
      const result = await page.evaluate(() => {
        let reads = 0;
        const file = new File(['private'], 'private.txt', { type: 'text/plain' });
        file.arrayBuffer = async () => {
          reads++;
          return new ArrayBuffer(0);
        };
        const transfer = new DataTransfer();
        transfer.items.add(file);
        document
          .querySelector('#composer')!
          .dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        document
          .querySelector('#prompt')!
          .dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
        const text = new DataTransfer();
        text.setData('text/plain', 'Claude');
        const textPaste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: text });
        document.querySelector('[data-control="picker"]')!.dispatchEvent(textPaste);
        for (const type of ['sendPrompt', 'answerAsk', 'stopTurn', 'openFile', 'openLink', 'newSession', 'unknown']) {
          (window as unknown as { acquireVsCodeApi(): { postMessage(message: unknown): void } })
            .acquireVsCodeApi()
            .postMessage({ type, session: '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91', text: 'private' });
        }
        window.postMessage({ type: 'render', cards: [], sessions: [], rail: [] }, '*');
        return { reads, textPasteBlocked: textPaste.defaultPrevented };
      });
      expect(result).toEqual({ reads: 0, textPasteBlocked: false });
      await page.locator('[data-control="picker"]').selectOption('arc-cache-run');
      await page.waitForFunction(() => document.querySelector('#list .turn')?.textContent?.includes('little reuse'));
      expect(requests.every((url) => url.startsWith(base + '/'))).toBe(true);
      expect(requests.length).toBe(7);
      expect(warnings).toEqual([]);
      expect(await page.locator('#composer').isVisible()).toBe(true);
      expect(await page.locator('.compactnewsplit').isVisible()).toBe(true);
      const prompt = page.locator('#prompt');
      const draft = 'Explore a local draft';
      const chord = platform === 'MacIntel' ? 'Meta+Enter' : 'Control+Enter';
      const undo = platform === 'MacIntel' ? 'Meta+z' : 'Control+z';
      const recovery = () =>
        page.evaluate(
          () =>
            (window as unknown as { acquireVsCodeApi(): { getState(): { submittedPrompts?: unknown[] } } })
              .acquireVsCodeApi()
              .getState().submittedPrompts ?? [],
        );
      const before = await recovery();
      await prompt.fill(draft);
      for (const gesture of ['Enter', chord, 'Send', 'Elsewhere']) {
        if (gesture === 'Send') await page.locator('#composer .csend').dispatchEvent('click');
        else if (gesture === 'Elsewhere') {
          await page.locator('.compactnew').focus();
          await page.keyboard.press(chord);
        } else await prompt.press(gesture);
        expect(await prompt.inputValue()).toBe(draft);
        expect(await recovery()).toEqual(before);
      }
      for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
        for (const sendChord of [false, true]) {
          const defaultPrevented = await prompt.evaluate(
            (box, { composition, sendChord, platform }) => {
              const event = new KeyboardEvent('keydown', {
                key: 'Enter',
                bubbles: true,
                cancelable: true,
                ctrlKey: sendChord && platform !== 'MacIntel',
                metaKey: sendChord && platform === 'MacIntel',
                ...composition,
              });
              box.dispatchEvent(event);
              return event.defaultPrevented;
            },
            { composition, sendChord, platform },
          );
          expect({ text: await prompt.inputValue(), recovery: await recovery(), defaultPrevented }).toEqual({
            text: draft,
            recovery: before,
            defaultPrevented: false,
          });
        }
      }
      await prompt.focus();
      await prompt.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(0, 0));
      await prompt.press('ArrowUp');
      expect(await prompt.inputValue()).toBe(draft);
      await prompt.press(LINE_END);
      await prompt.press('Shift+Enter');
      expect(await prompt.inputValue()).toBe(draft + '\n');
      await prompt.press(undo);
      expect(await prompt.inputValue()).toBe(draft);
      await prompt.fill('/');
      await prompt.press(chord);
      expect(await prompt.inputValue()).toBe('/');
      expect(await recovery()).toEqual(before);
      await expect.poll(() => prompt.getAttribute('aria-expanded')).toBe('true');
      for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
        const defaultPrevented = await prompt.evaluate((box, composition) => {
          const event = new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
            ...composition,
          });
          box.dispatchEvent(event);
          return event.defaultPrevented;
        }, composition);
        expect({ text: await prompt.inputValue(), recovery: await recovery(), defaultPrevented }).toEqual({
          text: '/',
          recovery: before,
          defaultPrevented: false,
        });
      }
      await prompt.press('Enter');
      const completed = await prompt.inputValue();
      expect(completed.startsWith('/')).toBe(true);
      expect(completed).not.toBe('/');
      expect(await recovery()).toEqual(before);
      await prompt.fill(draft);
      await page.locator('[data-control="picker"]').selectOption('7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91');
      await page.locator('[data-control="picker"]').selectOption('arc-cache-run');
      expect(await prompt.inputValue()).toBe(draft);
      await page.locator('.compactnew').click();
      expect(await page.locator('#demo-notice').count()).toBe(0);
      await page.locator('.compactnewmenu').click();
      await page.locator('#launcher').waitFor({ state: 'visible' });
      const editPin = page.locator('[data-control="launchedit:pin:claude-opus-high"]');
      const permissions = page.locator('[data-control="launch-permissions"]');
      const savePin = page.getByRole('button', { name: 'Save pin', exact: true });
      const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
      const mainPermission = await permissions.getAttribute('data-value');
      await editPin.click();
      expect(await permissions.getAttribute('data-value')).toBe('auto');
      await permissions.click();
      await page.locator('[data-control="launch-permissions:plan"]').click();
      await savePin.click();
      await expect.poll(() => savePin.isEnabled(), { timeout: 5_000 }).toBe(true);
      expect(await permissions.getAttribute('data-value')).toBe('plan');
      await cancel.click();
      expect(await permissions.getAttribute('data-value')).toBe(mainPermission);
      await editPin.click();
      expect(await permissions.getAttribute('data-value')).toBe('auto');
      await cancel.click();
      await page.locator('[data-control="launch-agent"]').click();
      await page.locator('[data-control="launch-agent:claude"]').click();
      await page.locator('[data-control="launch-create"]').click();
      expect(await page.locator('#demo-notice').count()).toBe(0);
      expect(await page.locator('#composer').isVisible()).toBe(true);
      expect(await page.locator('[data-control="picker"]').inputValue()).toBe('arc-cache-run');
      expect(requests.length).toBe(7);
      expect(warnings).toEqual([]);
    });
  });

  it('keeps rail filters, saved views, and archived state while changing sessions', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    page.setDefaultTimeout(5_000);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto(`${base}/`);
    await page.locator('[data-control="rail:arc-cache-run"]').first().hover();
    await page.locator('.hintcard').filter({ hasText: 'Inspect low cache reuse' }).waitFor();
    await page.locator('[data-control="railfilters"]').click();
    await page.locator('[data-control="raillens:running"]').click();
    expect(await page.locator('[data-control="rail:arc-cache-run"]').count()).toBeGreaterThan(0);
    await page.locator('[data-control="raillens:all"]').click();
    await page.keyboard.press('Escape');
    await page.locator('[data-control="rail:arc-cache-run"]').first().click();
    await page.locator('[data-control="railsearch"]').click();
    await page.locator('.railfilter').fill('label:review');
    await page.waitForFunction(() => document.querySelector('.railfilter')?.getAttribute('aria-invalid') !== 'true');
    await page.locator('[data-control="railviewsave"]').click();
    await page.locator('.railfilter').fill('Review work');
    await page.locator('.railfilter').press('Enter');
    await page.locator('[data-control="rail:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').first().click();
    await page.waitForFunction(() =>
      document.querySelector('.sessionheading')?.textContent?.includes('Keep unread results visible'),
    );
    expect(await page.locator('.railfilter').inputValue()).toBe('label:review');
    await page.locator('[data-control="railclear"]').click();
    expect(await page.locator('.railbucket').filter({ hasText: 'Review work' }).count()).toBeGreaterThan(0);
    await page.locator('[data-control="railhide:arc-cache-run"]').first().click();
    await page.waitForFunction(() =>
      (window as unknown as { acquireVsCodeApi(): { getState(): { hidden: string[] } } })
        .acquireVsCodeApi()
        .getState()
        .hidden.includes('arc-cache-run'),
    );
    await page.locator('[data-control="rail:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').first().click();
    expect(await page.locator('[data-bucket="railgroup:view:review"]').count()).toBe(1);
    expect(
      await page.evaluate(() =>
        (window as unknown as { acquireVsCodeApi(): { getState(): { hidden: string[] } } })
          .acquireVsCodeApi()
          .getState()
          .hidden.includes('arc-cache-run'),
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.locator('[data-control="picker"]').selectOption('arc-cache-run');
    await page.locator('[data-control="sessionmenu:arc-cache-run"]').click();
    await page.locator('.demo-menu').getByRole('menuitem', { name: 'Unarchive', exact: true }).click();
    await page.waitForFunction(
      () =>
        !(window as unknown as { acquireVsCodeApi(): { getState(): { hidden: string[] } } })
          .acquireVsCodeApi()
          .getState()
          .hidden.includes('arc-cache-run'),
    );
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.locator('[data-control="rail:arc-cache-run"]').first().waitFor();
    // The wide heading draws Unarchive where the pin stands.
    await page.locator('[data-control="rail:arc-cache-run"]').first().click();
    await page.locator('[data-control="railhide:arc-cache-run"]').first().click();
    await page.locator('[data-control="sessionunarchive:arc-cache-run"]').click();
    await page.locator('[data-control="sessionpin:arc-cache-run"]').waitFor({ state: 'hidden' });
  });

  it('edits labels in the page from the session heading and a rail row', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    page.setDefaultTimeout(5_000);
    await page.setViewportSize({ width: 1280, height: 850 });
    const requests: string[] = [];
    const ignored: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    page.on('console', (message) => {
      if (message.text().includes('ignored a panel action')) ignored.push(message.text());
    });
    await page.goto(`${base}/`);
    const headingLabels = page.locator('.sessionlabels .sessionlabel');
    await headingLabels.first().waitFor();
    const loaded = requests.length;
    const railName = (id: string) => page.locator(`[data-control="rail:${id}"]`).first().getAttribute('aria-label');

    await page.locator('[data-control="sessionlabels:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').click();
    await page.locator('#labelpop [data-control="label-find"]').fill('triage');
    await page.locator('#labelpop [data-control="label-create"]').click();
    await page.locator('.sessionlabels .sessionlabel[data-label="triage"]').waitFor();
    expect(await headingLabels.allTextContents()).toEqual(['review', 'navigation', 'triage']);
    await page.waitForFunction(() =>
      document
        .querySelector('[data-control="rail:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]')
        ?.getAttribute('aria-label')
        ?.includes('triage'),
    );
    await page.keyboard.press('Escape');
    await page.locator('#labelpop').waitFor({ state: 'hidden' });

    await page.locator('[data-control="railruns"]').click();
    await page.locator('[data-control="rail:arc-demo-review"]').first().hover();
    await page.locator('[data-control="raillabels:arc-demo-review"]').first().click();
    const review = page.locator('#labelpop input[data-control="label:review"]');
    expect(await review.isChecked()).toBe(false);
    await review.click();
    await page.keyboard.press('Escape');
    await page.locator('[data-control="rail:arc-demo-review"]').first().hover();
    await page.locator('[data-control="raillabels:arc-demo-review"]').first().click();
    expect(await review.isChecked()).toBe(true);
    await review.click();
    await page.waitForFunction(
      () =>
        !document
          .querySelector('[data-control="rail:arc-demo-review"]')
          ?.getAttribute('aria-label')
          ?.includes('review'),
    );
    await page.keyboard.press('Escape');
    await page.locator('[data-control="rail:arc-demo-review"]').first().click();
    await page.waitForFunction(() => document.querySelector('[data-control="sessionlabels:arc-demo-review"]'));
    expect(await headingLabels.count()).toBe(0);
    await page.locator('[data-control="rail:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').first().click();
    await page.locator('[data-control="sessionlabels:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').waitFor();
    expect(await headingLabels.allTextContents()).toEqual(['review', 'navigation', 'triage']);
    expect(await railName('7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91')).toContain('triage');
    expect(await railName('arc-demo-review')).not.toContain('review');
    expect(ignored).toEqual([]);
    expect(requests.length).toBe(loaded);
    expect(requests.every((url) => url.startsWith(base + '/'))).toBe(true);
  });

  it('clears a read session from the unread filter and rail name across session switches', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    page.setDefaultTimeout(5_000);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto(`${base}/`);
    const cache = page.locator('[data-control="rail:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]').first();
    await cache.waitFor();
    expect(await cache.getAttribute('aria-label')).toContain('1 new');
    await showUnread(page);
    expect(await page.locator('[data-control="railcount:unread"]').count()).toBe(1);
    await cache.click();
    const heading = page.locator('#list .turn h3.cardheading button.head').first();
    await heading.waitFor();
    expect(await heading.getAttribute('aria-expanded')).toBe('true');
    await page.waitForFunction(
      () =>
        !document
          .querySelector('[data-control="rail:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]')
          ?.getAttribute('aria-label')
          ?.includes('1 new'),
    );
    await page.locator('[data-control="rail:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').first().click();
    expect(
      await page
        .locator('[data-control="rail:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]')
        .first()
        .getAttribute('aria-label'),
    ).not.toContain('1 new');
    expect(await page.locator('[data-control="railcount:unread"]').count()).toBe(0);
  });

  it('keeps the session unread state in step with its response read marks', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    page.setDefaultTimeout(5_000);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto(`${base}/`);
    const cache = page.locator('[data-control="rail:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]').first();
    const cacheUnread = async () => (await cache.getAttribute('aria-label'))?.includes('1 new');
    const unreadFilter = page.locator('[data-control="railcount:unread"]');
    const menu = page.locator('.demo-menu');
    await cache.waitFor();
    await showUnread(page);
    await cache.click();
    const heading = page.locator('#list .turn h3.cardheading button.head').first();
    await heading.waitFor();
    await expect.poll(cacheUnread).toBe(false);
    await expect.poll(() => heading.getAttribute('data-hint-detail')).not.toContain('unread');
    expect(await unreadFilter.count()).toBe(0);
    await heading.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Mark as Unread' }).click();
    await expect.poll(cacheUnread).toBe(true);
    expect(await unreadFilter.count()).toBe(1);
    await heading.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Mark as Read' }).click();
    await expect.poll(cacheUnread).toBe(false);
    expect(await unreadFilter.count()).toBe(0);
    await cache.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Mark as Unread' }).click();
    await expect.poll(cacheUnread).toBe(true);
  });

  it('opens a subagent session parent from the selected session heading', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const pages = [];
    for (const width of [1280, 390]) {
      const page = await browser!.newPage();
      await page.setViewportSize({ width, height: 850 });
      await page.goto(`${base}/`);
      const picker = page.locator('[data-control="picker"]');
      await picker.waitFor({ state: 'attached' });
      expect(await page.locator('[data-control="sessionparent:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').count()).toBe(0);
      if (width === 1280) {
        await page.locator('[data-control="railruns"]').click();
        await page.locator('[data-control="rail:arc-sol-read-state"]').first().click();
      } else await picker.selectOption('arc-sol-read-state');
      await page.locator('[data-control="session:arc-sol-read-state"]').waitFor();
      pages.push(page);
    }
    for (const page of pages) {
      const parent = page.locator('[data-control="sessionparent:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]');
      expect(await parent.count()).toBe(1);
      expect(await parent.getAttribute('aria-label')).toContain('Keep unread results visible');
      await parent.click();
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLSelectElement>('[data-control="picker"]')?.value ===
          '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91',
      );
      expect(await parent.count()).toBe(0);
      await page.close();
    }
  }, 60_000);

  it('opens the session and response menus, copies a response, and keeps Send in the page', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    page.setDefaultTimeout(5_000);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.setViewportSize({ width: 1280, height: 850 });
    const requests: string[] = [];
    const ignored: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    page.on('console', (message) => {
      if (message.text().includes('ignored a panel action')) ignored.push(message.text());
    });
    await page.goto(`${base}/`);
    await page.locator('#list .sessionrow .session').first().waitFor();
    const loaded = requests.length;
    const menu = page.locator('.demo-menu');
    // The Windows clipboard stores line breaks as CRLF.
    const clipboard = () => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'));

    await page.locator('#list .sessionrow .session').first().click({ button: 'right' });
    expect(await menu.getByRole('menuitem').allTextContents()).toContain('Edit Labels...');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    // The menu key on a focused heading opens the menu with its first entry focused. The arrows move
    // through the entries, and Escape closes the menu and returns focus to the heading.
    const focused = () => page.evaluate(() => document.activeElement?.textContent ?? '');
    await page.locator('#list .sessionrow .session').first().focus();
    await page.keyboard.press(MENU_KEY);
    await menu.waitFor();
    const titles = await menu.getByRole('menuitem').allTextContents();
    expect(await focused()).toBe(titles[0]);
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe(titles[1]);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    expect(await page.evaluate(() => document.activeElement?.matches('#list .sessionrow .session'))).toBe(true);
    await page.locator('[data-control="sessionmenu:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').click();
    await menu.getByRole('menuitem', { name: 'Copy Session ID' }).click();
    await expect.poll(clipboard).toBe('7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91');
    await page.locator('[data-control="sessionmenu:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').click();
    await menu.getByRole('menuitem', { name: 'Copy Resume Command' }).click();
    await expect.poll(clipboard).toMatch(/^(claude --resume|codex resume) 7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91$/);

    const heading = page.locator('#list .turn h3.cardheading button.head').first();
    if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click();
    const response = page.locator('#list .turn .summary p').first();
    await response.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Copy Response' }).click();
    const summary = await page.evaluate(
      () =>
        (window as unknown as { __ARC_DEMO_SAMPLES__: { payloads: Record<string, { cards: { summary?: string }[] }> } })
          .__ARC_DEMO_SAMPLES__.payloads['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91'].cards[0].summary,
    );
    expect(summary).toContain('Finished sessions stay unread');
    await expect.poll(clipboard).toBe(summary);
    // The copy follows the Response setting of the page, and the closed card offers it too.
    await page.locator('.sessionlayout').click();
    await page.locator('[data-control="layout:response:replies"]').click();
    await page.locator('#list .turn .earliertexts .saidtext').first().waitFor();
    await page.keyboard.press('Escape');
    await heading.click();
    await page.locator('#list .turn .turnmenu').first().click();
    await menu.getByRole('menuitem', { name: 'Copy Response' }).click();
    await expect
      .poll(clipboard)
      .toBe(
        `${summary}\n\n---\n\nThe first regression test passes. Switching views keeps both unread marks until you open a result.`,
      );
    await heading.click();

    await response.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await response.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Send to a New Session with the Same Labels' }).click();
    expect(await page.locator('#demo-notice').count()).toBe(0);
    expect(await page.locator('#list .sessionrow').count()).toBe(1);
    expect(ignored).toEqual([]);
    expect(requests.length).toBe(loaded);
  });

  it('edits a view through its three-dot menu and keeps the edit across sessions', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    page.setDefaultTimeout(5_000);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto(`${base}/`);
    await page.locator('[data-control="viewmenu:review"]').click();
    await page.locator('.demo-menu').getByRole('menuitem', { name: 'Edit View', exact: false }).click();
    await page.locator('[data-control="view-name"]').fill('Navigation work');
    await page.locator('[data-control="view-order"]').selectOption('cost-desc');
    await page.locator('[data-control="view-save"]').click();
    await page.locator('[data-control="rail:arc-cache-run"]').first().click();
    await page.locator('[data-control="viewmenu:review"]').click();
    await page.locator('.demo-menu').getByRole('menuitem', { name: 'Edit View', exact: false }).click();
    expect(await page.locator('[data-control="view-name"]').inputValue()).toBe('Navigation work');
    expect(await page.locator('[data-control="view-order"]').inputValue()).toBe('cost-desc');
    await page.close();
  });

  it('opens the test maker and exposes Next turn while keeping prompt actions silent', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    for (const width of [1280, 390]) {
      const page = await browser!.newPage();
      page.setDefaultTimeout(5_000);
      await page.setViewportSize({ width, height: 850 });
      const requests: string[] = [];
      page.on('request', (request) => requests.push(request.url()));
      await page.goto(`${base}/`);
      await page.locator('.commitmakerlink[data-control$=":arc-luna-read-state-tests"]').click();
      await page.locator('[data-control="session:arc-luna-read-state-tests"]').waitFor();
      await page.locator('[data-control="sessionparent:7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91"]').click();
      const picker = page.locator('[data-control="picker"]');
      if (width === 1280)
        await page.locator('[data-control="rail:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]').first().click();
      else await picker.selectOption('c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43');
      const next = page.locator('.cnextturnface:not(.is-off) .cnextturnprice');
      await next.click();
      await page.locator('#chippop.pinned').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      const loaded = requests.length;
      await page.locator('#prompt').fill('Keep this as a local draft');
      await page.locator('#prompt').press('Control+Enter');
      expect(await picker.inputValue()).toBe('c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43');
      expect(await page.locator('#demo-notice').count()).toBe(0);
      expect(requests.length).toBe(loaded);
      await page.close();
    }
  });

  it('navigates dispatched and reader-started sessions at desktop and narrow widths, including Compact and archived parents', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    for (const width of [1280, 390]) {
      const page = await browser!.newPage();
      page.setDefaultTimeout(5_000);
      await page.setViewportSize({ width, height: 850 });
      await page.goto(`${base}/`);
      const picker = page.locator('[data-control="picker"]');
      await picker.waitFor({ state: 'attached' });
      if (width === 1280) {
        await page.locator('[data-control="railarchived"]').click();
        await page.locator('[data-control="rail:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').first().click();
      } else await picker.selectOption('2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60');
      const heading = page.locator('#list .turn h3.cardheading button.head').first();
      if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click();
      const child = page.locator('#list .cardrecord [data-control$=":arc-demo-review"]');
      await child.waitFor();
      if (process.env.ARC_DEMO_SHOTS) {
        fs.mkdirSync(process.env.ARC_DEMO_SHOTS, { recursive: true });
        await page.screenshot({
          path: path.join(process.env.ARC_DEMO_SHOTS, `dispatch-parent-${width}.png`),
          fullPage: true,
        });
      }
      await child.click();
      await page.locator('[data-control="session:arc-demo-review"]').waitFor();
      const reviewHeading = page.locator('#list .turn h3.cardheading button.head').first();
      if ((await reviewHeading.getAttribute('aria-expanded')) === 'false') await reviewHeading.click();
      if (process.env.ARC_DEMO_SHOTS) {
        await page.screenshot({
          path: path.join(process.env.ARC_DEMO_SHOTS, `dispatch-review-${width}.png`),
          fullPage: true,
        });
      }
      const parent = page.locator('[data-control="sessionparent:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]');
      expect(await parent.getAttribute('aria-label')).toContain('Review the web demo');
      await parent.click();
      await page.locator('[data-control="session:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').waitFor();
      await page.locator('[data-control="sessionlayout:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').click();
      await page.locator('[data-control="layout:cardLayout:compact"]').click();
      await page.keyboard.press('Escape');
      await page.locator('#list .turn [data-metric="dispatched"]').click();
      await page.locator('#chippop [data-control$=":arc-demo-review"]').click();
      await page.locator('[data-control="session:arc-demo-review"]').waitFor();
      await parent.click();
      await page.locator('[data-control="session:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').waitFor();
      await page.locator('[data-control="sessionmenu:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').click();
      const archiveAction = page.locator('.demo-menu').getByRole('menuitem', { name: 'Archive', exact: true });
      if (await archiveAction.count()) await archiveAction.click();
      else await page.keyboard.press('Escape');
      if (width === 1280)
        await page.locator('[data-control="rail:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]').first().click();
      else await picker.selectOption('c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43');
      await page.locator('[data-control="session:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]').waitFor();
      const continuationHeading = page.locator('#list .turn h3.cardheading button.head').first();
      if ((await continuationHeading.getAttribute('aria-expanded')) === 'false') await continuationHeading.click();
      if (process.env.ARC_DEMO_SHOTS) {
        await page.screenshot({
          path: path.join(process.env.ARC_DEMO_SHOTS, `reader-continuation-${width}.png`),
          fullPage: true,
        });
      }
      expect(await parent.getAttribute('aria-label')).toContain('Review the web demo');
      await parent.click();
      await page.locator('[data-control="session:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').waitFor();
      await page.locator('[data-control="sessionmenu:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').click();
      expect(await page.locator('.demo-menu').getByRole('menuitem', { name: 'Unarchive', exact: true }).count()).toBe(
        1,
      );
      await page.keyboard.press('Escape');
      await page.close();
    }
  }, 60_000);

  it('keeps matching initial labels independent and rejects unknown parents and usage refresh without requests', async (t) => {
    if (!browser) t.skip('Edge or Chrome is required');
    const page = await browser!.newPage();
    page.setDefaultTimeout(5_000);
    await page.setViewportSize({ width: 1280, height: 850 });
    const requests: string[] = [];
    const ignored: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    page.on('console', (message) => {
      if (message.text().includes('ignored a panel action')) ignored.push(message.text());
    });
    await page.goto(`${base}/`);
    const picker = page.locator('[data-control="picker"]');
    await picker.waitFor({ state: 'attached' });
    const loaded = requests.length;
    await page.locator('[data-control="rail:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]').first().click();
    await page.locator('[data-control="sessionlabels:c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43"]').click();
    await page.locator('#labelpop [data-control="label-find"]').fill('follow-up');
    await page.locator('#labelpop [data-control="label-create"]').click();
    await page.locator('.sessionlabels .sessionlabel[data-label="follow-up"]').waitFor();
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const api = (
        window as unknown as { acquireVsCodeApi(): { postMessage(message: unknown): void } }
      ).acquireVsCodeApi();
      api.postMessage({ type: 'showReaderParent', session: 'unknown-parent' });
      api.postMessage({ type: 'showSession', session: 'unknown-parent' });
    });
    expect(await picker.inputValue()).toBe('c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43');
    await page.locator('[data-control="sessionparent:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').click();
    await page.locator('[data-control="session:2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60"]').waitFor();
    expect(await page.locator('.sessionlabels .sessionlabel').allTextContents()).toEqual(['demo']);
    await page.locator('[data-control="usage"]').click();
    await page.locator('[data-control="usage:read"]').click();
    expect(await page.locator('#demo-notice').count()).toBe(0);
    expect(ignored).toEqual([]);
    expect(requests.length).toBe(loaded);
    expect(requests.every((url) => url.startsWith(base + '/'))).toBe(true);
    await page.close();
  });
});
