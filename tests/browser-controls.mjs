/**
 * Browser interaction checks (run in CI next to the full e2e smoke test).
 *
 *   npm run build && npm run test:browser
 *
 * Covers the controls that are easy to break with layout or focus changes:
 * dialog focus trap/restore, theme arrow keys, free-for-all lobby controls,
 * Clip Maker file drop, and public-room polling while the tab is hidden.
 */
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { startServer } from './helpers.mjs';

const PROFILE = { name: 'Ana', emoji: '🦊', color: '#ffd23f' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/usr/bin/microsoft-edge-stable',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const step = (title) => console.log(`\n▶ ${title}`);
const done = (title) => console.log(`  ✓ ${title}`);

async function newPage(browser, base, profile = PROFILE, extra = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (!extra.cleanProfile) {
    await context.addInitScript((p) => {
      localStorage.setItem('dubparty.profile', JSON.stringify(p));
    }, profile);
  }
  const page = await context.newPage();
  if (extra.onError) {
    page.on('pageerror', (err) => extra.onError(`[pageerror] ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !/favicon|Failed to load resource.*404/.test(msg.text())) {
        extra.onError(`[console] ${msg.text()}`);
      }
    });
  }
  if (extra.beforeGoto) await extra.beforeGoto(page);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  return page;
}

async function main() {
  const chromePath = findChrome();
  if (!chromePath) throw new Error('No Chrome/Chromium found. Set CHROME_PATH to your browser executable.');
  const srv = await startServer();
  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const errors = [];
  const trackErrors = (label) => (msg) => errors.push(`${label}: ${msg}`);

  try {
    step('Dialog keeps focus inside, Escape closes, focus returns to the opener');
    {
      const page = await newPage(browser, srv.base, PROFILE, { onError: trackErrors('dialog') });
      await page.waitForSelector('.hero h1');
      const opener = page.getByRole('button', { name: 'Edit profile' });
      await opener.focus();
      await opener.press('Enter');
      await page.waitForSelector('[role="dialog"]');
      assert(
        await page.evaluate(() => !!document.querySelector('[role="dialog"]')?.contains(document.activeElement)),
        'dialog did not move focus inside',
      );
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        assert(
          await page.evaluate(() => !!document.querySelector('[role="dialog"]')?.contains(document.activeElement)),
          `Tab escaped the dialog on press ${i + 1}`,
        );
      }
      await page.keyboard.press('Shift+Tab');
      assert(
        await page.evaluate(() => !!document.querySelector('[role="dialog"]')?.contains(document.activeElement)),
        'Shift+Tab escaped the dialog',
      );
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
      const returned = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
      assert(returned === 'Edit profile', `focus did not return to Edit profile (got ${returned})`);
      done('focus trap and restore work');
      await page.context().close();
    }

    step('Theme picker moves with arrow keys and wraps around');
    {
      const page = await newPage(browser, srv.base, PROFILE, { onError: trackErrors('theme') });
      await page.waitForSelector('.hero h1');
      await page.getByRole('button', { name: 'Edit profile' }).click();
      await page.waitForSelector('.theme-picker');
      const state = () =>
        page.evaluate(() => ({
          theme: document.documentElement.getAttribute('data-theme'),
          checked: [...document.querySelectorAll('.theme-swatch')]
            .filter((b) => b.getAttribute('aria-checked') === 'true')
            .map((b) => b.id),
          tabbable: [...document.querySelectorAll('.theme-swatch')]
            .filter((b) => b.tabIndex === 0)
            .map((b) => b.id),
          focused: document.activeElement?.id,
        }));
      const initial = await state();
      assert(initial.theme === 'night', `expected default theme night, got ${initial.theme}`);
      await page.locator('#theme-night').focus();
      await page.keyboard.press('ArrowRight');
      const right = await state();
      assert(right.theme === 'daylight' && right.focused === 'theme-daylight', 'ArrowRight did not move to daylight');
      assert(
        right.checked.length === 1 && right.checked[0] === 'theme-daylight' && right.tabbable.join() === 'theme-daylight',
        'theme radiogroup state is not roving focus',
      );
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      const wrapped = await state();
      assert(wrapped.theme === 'cinema' && wrapped.focused === 'theme-cinema', 'two ArrowLeft presses did not wrap to cinema');
      done('arrow keys move focus, selection and theme with wrap');
      await page.context().close();
    }

    step('Lobby has no casting controls and says each player gets their own lines');
    {
      const page = await newPage(browser, srv.base, PROFILE, { onError: trackErrors('lobby') });
      await page.waitForSelector('.tile-host');
      await page.locator('.tile-host .btn-big').click();
      await page.waitForURL(/\/r\/[A-Z]{4}$/);
      await page.waitForSelector('.lobby');
      await page.waitForSelector('.player-row');
      assert(
        (await page.locator('.cast-grid, .cast-card, .cast-chip, .cast-pick, .player-chip').count()) === 0,
        'lobby still shows casting controls',
      );
      const text = await page.locator('.lobby').innerText();
      assert(/each player gets their own lines/i.test(text), 'lobby does not say that each player gets their own lines');
      await page.locator('.start-bar .btn-big').click();
      await page.waitForSelector('.recorder');
      assert((await page.locator('.line-tab').count()) > 0, 'recorder did not show any lines');
      await page.waitForSelector('.cv-original-toggle', { timeout: 8000 });
      assert((await page.locator('.cv-clip-nav button').count()) === 2, 'recorder is missing Previous/Next clip buttons');
      assert((await page.locator('.cv-nudge').count()) === 2, 'waveform is missing timing arrows');
      assert((await page.locator('.cv-original-toggle').count()) === 1, 'recorder is missing the original-during-recording toggle');
      assert((await page.locator('.actor-row, .char-row').count()) === 0, 'recorder still shows character rows');
      assert((await page.locator('.line-text').count()) === 0, 'recorder still shows captions');
      assert(!/You turned her against me/i.test(await page.locator('.recorder').innerText()), 'recorder shows caption text from a legacy clip');
      done('casting controls and character rows are gone');
      await page.context().close();
    }

    step('My recordings dialog opens from Home and starts empty');
    {
      const page = await newPage(browser, srv.base, PROFILE, { onError: trackErrors('recordings') });
      await page.waitForSelector('.tile-find');
      await page.getByRole('button', { name: /My recordings/i }).click();
      await page.waitForSelector('[role="dialog"]');
      assert(/No saved dubs yet/i.test(await page.locator('[role="dialog"]').innerText()), 'recordings dialog is not empty on a fresh browser');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
      done('My recordings modal opens and is empty');
      await page.context().close();
    }

    step('Clip Maker accepts a dropped video file');
    {
      const maker = await newPage(browser, `${srv.base}/maker`, PROFILE, { onError: trackErrors('maker') });
      await maker.waitForSelector('.dropzone');
      // Generate a tiny real WebM in the page so the browser can read its duration.
      const dt = await maker.evaluateHandle(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext('2d');
        const stream = canvas.captureStream(24);
        const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
        const chunks = [];
        rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
        let t = 0;
        const draw = () => {
          ctx.fillStyle = `hsl(${(t * 60) % 360} 70% 45%)`;
          ctx.fillRect(0, 0, 320, 180);
          ctx.fillStyle = '#fff';
          ctx.font = 'bold 28px sans-serif';
          ctx.fillText('DROP', 110, 100);
          t += 0.05;
        };
        const timer = setInterval(draw, 40);
        draw();
        rec.start();
        await new Promise((r) => setTimeout(r, 2600));
        const stopped = new Promise((r) => (rec.onstop = r));
        rec.stop();
        await stopped;
        clearInterval(timer);
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(chunks, { type: 'video/webm' });
        const file = new File([blob], 'dropped-scene.webm', { type: 'video/webm' });
        const dt = new DataTransfer();
        dt.items.add(file);
        return dt;
      });
      await maker.locator('.dropzone').dispatchEvent('dragover', { dataTransfer: dt });
      const cls = await maker.locator('.dropzone').getAttribute('class');
      assert(cls.includes('is-dragover'), 'dropzone did not show the drag-over state');
      await maker.locator('.dropzone').dispatchEvent('drop', { dataTransfer: dt });
      await maker.waitForSelector('.maker-video-wrap video', { timeout: 15000 });
      assert(/\/maker$/.test(new URL(maker.url()).pathname), `page navigated away after drop: ${maker.url()}`);
      const title = await maker.locator('#clip-title').inputValue();
      assert(title === 'dropped-scene', `dropped file title was ${title}`);
      done('drag-over state, drop load and URL stay correct');
      await maker.context().close();
    }

    step('Home stops polling public rooms while the tab is hidden, then manual refresh still works');
    {
      const polls = [];
      const page = await newPage(browser, srv.base, PROFILE, {
        onError: trackErrors('polling'),
        // Attach before the page loads: socket.io starts on HTTP long-polling and then upgrades,
        // so the first rooms:public request can arrive over either transport.
        beforeGoto: async (p) => {
          const cdp = await p.context().newCDPSession(p);
          await cdp.send('Network.enable');
          const note = (text) => {
            if (typeof text === 'string' && text.includes('rooms:public')) polls.push(Date.now());
          };
          cdp.on('Network.webSocketFrameSent', (e) => note(e.response?.payloadData));
          cdp.on('Network.requestWillBeSent', (e) => {
            if (e.request?.method === 'POST' && /\/socket\.io\//.test(e.request.url)) note(e.request.postData);
          });
        },
      });
      await page.waitForSelector('.tile-find');
      const firstPollDeadline = Date.now() + 2500;
      while (polls.length === 0 && Date.now() < firstPollDeadline) await sleep(50);
      assert(polls.length >= 1, 'no initial rooms:public poll was seen');
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      });
      const beforeHidden = polls.length;
      await sleep(8200);
      assert(
        polls.length === beforeHidden,
        `home polled ${polls.length - beforeHidden} time(s) while hidden`,
      );
      await page.evaluate(() => {
        delete document.visibilityState;
      });
      await page.locator('.tile-find button', { hasText: 'Refresh' }).first().click();
      const deadline = Date.now() + 2000;
      while (polls.length === beforeHidden && Date.now() < deadline) await sleep(80);
      assert(polls.length > beforeHidden, 'manual Refresh did not request public rooms');
      done('hidden tab sends no polls, manual refresh still sends one');
      await page.context().close();
    }

    if (errors.length) {
      console.error('\nBrowser errors seen:\n' + errors.join('\n'));
      process.exitCode = 1;
    } else {
      console.log('\n✅ Browser controls passed');
    }
  } catch (err) {
    console.error('\n❌ Browser controls failed:', err);
    const pages = browser.contexts().flatMap((c) => c.pages());
    for (const p of pages) {
      const toast = await p.locator('.toast').allTextContents().catch(() => []);
      if (toast.length) console.error(`  toast on ${p.url()}:`, toast.join(' / '));
    }
    if (errors.length) console.error('Browser errors seen:\n' + errors.join('\n'));
    process.exitCode = 1;
  } finally {
    await browser.close();
    await srv.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
