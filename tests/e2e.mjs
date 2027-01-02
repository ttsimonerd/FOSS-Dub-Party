/**
 * Browser end-to-end smoke test (optional, not part of `npm test`).
 *
 *   npm run build && npm run test:e2e
 *
 * Launches the locally installed Chrome/Chromium with a fake microphone, has two
 * players play a full round (lobby -> record -> premiere -> vote -> results -> next
 * round), then exercises the Clip Maker and checks the Clip Library API.
 * Screenshots are written to SHOT_DIR (default /tmp/dubparty-e2e).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from './helpers.mjs';

const SHOT_DIR = process.env.SHOT_DIR || '/tmp/dubparty-e2e';
fs.mkdirSync(SHOT_DIR, { recursive: true });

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

const step = (msg) => console.log(`\n▶ ${msg}`);
const done = (msg) => console.log(`  ✓ ${msg}`);
let shotIndex = 0;
async function shot(page, name) {
  const file = path.join(SHOT_DIR, `${String(++shotIndex).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

async function newPlayer(browser, base, profile) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await context.grantPermissions(['microphone'], { origin: base });
  await context.addInitScript((p) => {
    localStorage.setItem('dubparty.profile', JSON.stringify(p));
    localStorage.setItem('dubparty.mic', JSON.stringify({ deviceId: '', noise: 'off', micOffsetMs: 0, playOriginal: false }));
  }, profile);
  const page = await context.newPage();
  page.on('pageerror', (err) => console.error(`  [pageerror ${profile.name}]`, err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(`  [console.error ${profile.name}]`, msg.text());
  });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  return page;
}

async function recordAllLines(page) {
  for (let guard = 0; guard < 20; guard++) {
    const finish = page.locator('.finish-bar .btn-big.btn-pink');
    if (await finish.isEnabled()) return;
    const before = await page.locator('.line-tab.has-take').count();
    await page.locator('.record-actions .btn-yellow').click();
    await page.waitForFunction((n) => document.querySelectorAll('.line-tab.has-take').length > n, before, { timeout: 25000 });
    await page.waitForTimeout(150);
  }
  throw new Error('recordAllLines: too many attempts');
}

async function main() {
  const chromePath = findChrome();
  if (!chromePath) throw new Error('No Chrome/Chromium found. Set CHROME_PATH to your browser executable.');
  const srv = await startServer();
  console.log(`Server: ${srv.base} (data: ${srv.dir})`);

  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });

  const errors = [];
  try {
    step('Home page renders');
    const ana = await newPlayer(browser, srv.base, { name: 'Ana', emoji: '🦊', color: '#ffd23f' });
    await ana.waitForSelector('.hero h1');
    await ana.waitForSelector('.tile-host');
    await ana.waitForFunction(() => !document.querySelector('.conn-banner'), null, { timeout: 8000 });
    await ana.waitForSelector('.stage-video');
    const heroStage = await ana.evaluate(() => {
      const v = document.querySelector('.stage-video');
      const r = v.getBoundingClientRect();
      return { src: v.getAttribute('src'), w: Math.round(r.width), h: Math.round(r.height) };
    });
    if (!/^\/clips\//.test(heroStage.src || '')) throw new Error(`hero stage video has unexpected src ${heroStage.src}`);
    if (heroStage.w < 100 || heroStage.h < 50) throw new Error(`hero stage video has unexpected size ${heroStage.w}x${heroStage.h}`);
    await shot(ana, 'home');
    done(`home loaded, socket connected, video stage ${heroStage.src} (${heroStage.w}x${heroStage.h})`);

    step('Host creates a party');
    await ana.locator('.tile-host .btn-big').click();
    await ana.waitForURL(/\/r\/[A-Z]{4}$/);
    await ana.waitForSelector('.lobby');
    const code = (await ana.locator('.room-code-text').textContent()).trim();
    if (!/^[A-Z]{4}$/.test(code)) throw new Error(`bad room code: ${code}`);
    done(`room ${code} created`);

    step('Second player joins via invite link');
    const ben = await newPlayer(browser, `${srv.base}/r/${code}`, { name: 'Ben', emoji: '🐸', color: '#35d4f0' });
    await ben.waitForSelector('.gate-card');
    await ben.locator('.gate-card .btn-yellow').click();
    await ben.waitForSelector('.lobby');
    await ana.waitForFunction(() => document.querySelectorAll('.player-row').length === 2, null, { timeout: 8000 });
    await ana.waitForFunction(() => !document.querySelector('.cast-grid, .cast-card, .cast-chip'), null, { timeout: 8000 });
    await ana.waitForTimeout(300);
    await shot(ana, 'lobby-host');
    await shot(ben, 'lobby-guest');
    done('both in the lobby');

    step('Host starts recording; both players record blind with the fake mic');
    await ana.locator('.start-bar .btn-big').click();
    await ana.waitForSelector('.recorder');
    await ben.waitForSelector('.recorder');
    await ana.waitForSelector('.record-actions .btn-yellow', { timeout: 15000 });
    await ben.waitForSelector('.record-actions .btn-yellow', { timeout: 15000 });
    // The fixture clip script still carries legacy caption text: it must load and record, but show no lyrics.
    if (/You turned her against me/i.test(await ana.locator('.recorder').innerText())) {
      throw new Error('the recorder shows caption text');
    }
    if ((await ana.locator('.recorder .line-text').count()) !== 0) throw new Error('the recorder still shows a caption box');
    await shot(ana, 'recorder-idle');
    // Play original during recording toggle and the timing arrows work.
    await ana.locator('.cv-original-toggle').click();
    const offsetBefore = await ana.locator('.cv-wave-offset b').innerText();
    await ana.locator('.cv-nudge').first().click();
    const offsetAfter = await ana.locator('.cv-wave-offset b').innerText();
    if (offsetBefore === offsetAfter) throw new Error('timing arrows did not change the offset');
    await ana.locator('.cv-nudge').nth(1).click();
    // Each player records only their own lines; no one records the other player's lines.
    await recordAllLines(ana);
    await recordAllLines(ben);
    await ana.waitForSelector('.finish-bar .btn-big.btn-pink:not([disabled])');
    await ben.waitForSelector('.finish-bar .btn-big.btn-pink:not([disabled])');
    done('all players recorded their own lines');
    await shot(ben, 'recorder-take');
    await ben.waitForTimeout(150);
    await shot(ana, 'recorder-done');
    await Promise.all([ana.locator('.finish-bar .btn-big.btn-pink').click(), ben.locator('.finish-bar .btn-big.btn-pink').click()]);

    step('Premiere plays for both');
    await ana.waitForSelector('.premiere', { timeout: 12000 });
    await ben.waitForSelector('.premiere', { timeout: 12000 });
    await ana.waitForSelector('.premiere-live', { timeout: 12000 });
    if ((await ana.locator('.premiere .subtitle-bar').count()) !== 0) throw new Error('the premiere still shows a subtitle bar');
    if ((await ana.getByRole('button', { name: /^CC /i }).count()) !== 0) throw new Error('the premiere still has a CC toggle');
    await ana.waitForTimeout(4500);
    await shot(ana, 'premiere');
    await shot(ben, 'premiere-guest');
    done('premiere on air');

    step('Host ends premiere, voting opens');
    await ana.getByRole('button', { name: /End premiere/i }).click();
    await ana.waitForSelector('.voting', { timeout: 8000 });
    await ben.waitForSelector('.voting', { timeout: 8000 });
    await ana.waitForTimeout(300);
    await shot(ana, 'voting');
    await ana.locator('.vote-card:not(:disabled)').first().click();
    await ben.locator('.vote-card:not(:disabled)').first().click();
    await ana.waitForFunction(() => document.querySelectorAll('.voter-dot.is-voted').length === 2, null, { timeout: 8000 });
    done('both voted');

    step('Results appear automatically');
    await ana.waitForSelector('.results', { timeout: 8000 });
    await ben.waitForSelector('.results', { timeout: 8000 });
    await ana.waitForTimeout(500);
    await shot(ana, 'results');
    await ana.locator('.results-extra').scrollIntoViewIfNeeded();
    await shot(ana, 'results-downloads');
    await shot(ben, 'results-guest');
    await ana.waitForFunction(
      () => /Saved to My recordings|This dub is in My recordings/.test(document.querySelector('.saved-dub-note')?.textContent || ''),
      null,
      { timeout: 8000 },
    );
    done('results shown; dub saved to My recordings in the browser');

    step('Results share card downloads as a PNG and local stats are saved');
    {
      const [download] = await Promise.all([
        ana.waitForEvent('download'),
        ana.getByRole('button', { name: /Save results card/i }).click(),
      ]);
      await download.saveAs(path.join(SHOT_DIR, 'share-card.png'));
      const cardFile = await download.path();
      const png = fs.readFileSync(cardFile);
      if (png.readUInt32BE(0) !== 0x89504e47 || png.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error('share card is not a PNG');
      const cardW = png.readUInt32BE(16);
      const cardH = png.readUInt32BE(20);
      if (cardW !== 1200 || cardH !== 630) throw new Error(`share card has unexpected size ${cardW}x${cardH}`);
      const stats = await ana.evaluate(() => JSON.parse(localStorage.getItem('dubparty.stats') || '{}'));
      if (stats.games !== 1 || stats.bestVoiceWins !== 1 || stats.winStreak !== 1) {
        throw new Error(`unexpected local stats: ${JSON.stringify(stats)}`);
      }
      const home = await ana.context().newPage();
      await home.goto(srv.base, { waitUntil: 'domcontentloaded' });
      await home.waitForSelector('.home-stats');
      await home.locator('.home-stats').scrollIntoViewIfNeeded();
      await shot(home, 'home-stats');
      const labels = await home.locator('.stat-label').allTextContents();
      for (const wanted of ['Games played', 'Best Voice wins', 'Best Dub Score', 'Win streak']) {
        if (!labels.includes(wanted)) throw new Error(`home stats are missing "${wanted}"`);
      }
      const values = (await home.locator('.stat-value').allTextContents()).map((v) => v.trim());
      if (values[0] !== '1' || values[1] !== '1' || values[3] !== '🔥 1') {
        throw new Error(`home stats did not show the finished game: ${values.join(', ')}`);
      }
      await home.getByRole('button', { name: /My recordings/i }).click();
      await home.waitForSelector('.recording-row', { timeout: 5000 });
      const recText = await home.locator('.recording-row').first().innerText();
      if (!/Dungeon Intern/.test(recText)) throw new Error(`saved recording does not show the clip title: ${recText.slice(0, 80)}`);
      await shot(home, 'home-recordings');
      await home.keyboard.press('Escape');
      await home.close();
      done(`share card ${cardW}x${cardH} PNG, local stats saved and shown on home, dub listed in My recordings`);
    }

    step('Next round returns to the lobby');
    await ana.getByRole('button', { name: /Next round/i }).click();
    await ana.waitForSelector('.lobby', { timeout: 8000 });
    await ben.waitForSelector('.lobby', { timeout: 8000 });
    await ana.waitForFunction(() => !document.querySelector('.resume-banner'), null, { timeout: 4000 }).catch(() => {});
    done('back in lobby for round 2');

    step('Clip Maker: upload a generated WebM, add a line, publish');
    const maker = await newPlayer(browser, `${srv.base}/maker`, { name: 'Ana', emoji: '🦊', color: '#ffd23f' });
    await maker.waitForSelector('.maker');
    await shot(maker, 'maker-empty');
    // Generate a short silent-ish WebM in the page with canvas + MediaRecorder, then feed it to the file input.
    const built = await maker.evaluate(async () => {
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
        ctx.fillText('E2E', 120, 100);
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
      const file = new File([blob], 'e2e-scene.webm', { type: 'video/webm' });
      const input = document.getElementById('clip-file');
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return { size: file.size, type: file.type };
    });
    console.log(`  generated webm: ${built.size} bytes`);
    await maker.waitForSelector('.maker-video-wrap video', { timeout: 10000 });
    await maker.fill('#clip-title', 'E2E Test Scene');
    await maker.getByRole('button', { name: /Add line at/i }).click();
    const draftCount = await maker.locator('.draft-line').count();
    if (draftCount < 2) throw new Error('Clip Maker did not add a second line');
    if ((await maker.locator('.draft-line input:not([type="number"])').count()) !== 0) {
      throw new Error('Clip Maker still shows a caption text field');
    }
    await shot(maker, 'maker-filled');
    await maker.getByRole('button', { name: /Publish clip to the library/i }).click();
    await maker.waitForSelector('.success-card', { timeout: 15000 });
    await maker.waitForTimeout(300);
    await shot(maker, 'maker-saved');
    const clips = await (await fetch(`${srv.base}/api/clips`)).json();
    if (clips.custom.length !== 1) throw new Error(`expected 1 custom clip, got ${clips.custom.length}`);
    if (!/^\/uploads\/[a-f0-9]{24}\.webm$/.test(clips.custom[0].videoUrl)) throw new Error('bad custom clip video url');
    if (!clips.custom[0].lines.every((l) => Object.keys(l).sort().join(',') === 'end,start')) {
      throw new Error('published clip still has caption text');
    }
    const videoRes = await fetch(`${srv.base}${clips.custom[0].videoUrl}`);
    if (videoRes.status !== 200) throw new Error('uploaded video not served');
    done(`custom clip published: ${clips.custom[0].title} (${clips.custom[0].lines.length} line, ${clips.custom[0].duration}s)`);

    const failedErrors = errors.filter(Boolean);
    console.log(`\nScreenshots: ${SHOT_DIR}`);
    if (failedErrors.length) {
      console.error('Page errors seen:', failedErrors);
      process.exitCode = 1;
    } else {
      console.log('\n✅ E2E passed');
    }
  } catch (err) {
    console.error('\n❌ E2E failed:', err);
    const pages = browser.contexts().flatMap((c) => c.pages());
    for (const p of pages) {
      const toast = await p.locator('.toast').allTextContents().catch(() => []);
      if (toast.length) console.error(`  toast on ${p.url()}:`, toast.join(' / '));
      await p.screenshot({ path: path.join(SHOT_DIR, `failure-${Date.now()}.png`) }).catch(() => {});
    }
    console.error('Server logs:\n', srv.logs().slice(-3000));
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
