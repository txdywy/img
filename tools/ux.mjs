// Layout and flow checks from the elder-friendly user review, on small, normal and
// large-text phones, zoomed pages, tablets and computers:
// - after choosing a photo, a whole frame card shows between the pinned preview and the bottom bar;
// - tapping a category shows that category's frames (the words box no longer pushes them away);
// - downloading never claims "已保存" (no browser tells the page whether it was kept);
// - the adjust and words sheets close with Back, Esc or a tap outside, and their button stays in sight;
// - an unreadable photo gives one short sentence and one way on, not a wall of text;
// - category chips have visible outlines; nothing wraps in the bottom bar or scrolls sideways;
// - tablets and computers keep the preview and the save button in sight while picking frames.
// Set SHOT_DIR to save screenshots. Needs playwright and a Chromium (see smoke.mjs).
import {mkdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {serve} from './serve.mjs';

const server = await serve();
const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || undefined});
const shots = process.env.SHOT_DIR;
if (shots) await mkdir(shots, {recursive: true});
const errors = [];
const notes = [];
const festival = ['longevity', 'red', 'lantern', 'moon', 'lantern-blue', 'birthday', 'double-happiness', 'silk'];

// iPadOS says it is a Mac; app.js tells it apart by its touch points.
const ipadUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const androidTabletUA = 'Mozilla/5.0 (Linux; Android 12; HUAWEI MatePad) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36';
const iphoneUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
const phones = [
  {name: '320x568', viewport: {width: 320, height: 568}},
  // An older Android phone: its browser must open the photo album, not a file manager.
  {name: '360x780-android8', viewport: {width: 360, height: 780}, android: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 8.1.0; vivo Y83A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.110 Mobile Safari/537.36'},
  {name: '375x667-se', viewport: {width: 375, height: 667}},
  {name: '390x844', viewport: {width: 390, height: 844}},
  {name: '390x844-text150', viewport: {width: 390, height: 844}, font: 24},
  {name: '390x844-text200', viewport: {width: 390, height: 844}, font: 32},
  // Browser zoom shrinks the CSS viewport: 150% of a 390x844 phone is 260x562.
  {name: '390x844-zoom150', viewport: {width: 260, height: 562}, scale: 3},
  {name: '390x844-zoom200', viewport: {width: 195, height: 422}, scale: 4, tiny: true},
];
const wide = [
  {name: 'ipad-768x1024', viewport: {width: 768, height: 1024}, touch: true, userAgent: ipadUA},
  {name: 'ipad-1024x768-landscape', viewport: {width: 1024, height: 768}, touch: true, userAgent: ipadUA},
  {name: 'tablet-820x1180', viewport: {width: 820, height: 1180}, touch: true},
  {name: 'android-tablet-800x1280', viewport: {width: 800, height: 1280}, touch: true, userAgent: androidTabletUA},
  {name: 'android-tablet-1280x800-landscape', viewport: {width: 1280, height: 800}, touch: true, userAgent: androidTabletUA},
  {name: 'desktop-1280x800', viewport: {width: 1280, height: 800}},
  {name: 'desktop-1440x900', viewport: {width: 1440, height: 900}},
];

async function open(setup) {
  const page = await browser.newPage({
    viewport: setup.viewport, deviceScaleFactor: setup.scale || 2, acceptDownloads: true,
    hasTouch: Boolean(setup.phone || setup.touch), isMobile: Boolean(setup.phone),
    ...(setup.userAgent ? {userAgent: setup.userAgent} : {}),
  });
  const at = setup.name;
  page.on('console', message => message.type() === 'error' && errors.push(`${at} console: ${message.text()}`));
  page.on('pageerror', error => errors.push(`${at} page: ${error.message}`));
  page.on('response', response => response.status() >= 400 && errors.push(`${at} ${response.status()} ${response.url()}`));
  if (setup.font) {
    // Like the phone's own "large text" setting: changes rem and rem-based media queries.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Page.setFontSizes', {fontSizes: {standard: setup.font, fixed: Math.round(setup.font * .8)}});
  }
  // Like WeChat on a real phone, which offers the phone's share menu to pages.
  if (setup.share) {
    await page.addInitScript(() => {
      window.shares = 0;
      navigator.canShare = data => Boolean(data && data.files && data.files.length);
      navigator.share = () => {
        window.shares++;
        return Promise.resolve();
      };
    });
  }
  if (setup.userAgent && /Macintosh/.test(setup.userAgent)) {
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'maxTouchPoints', {get: () => 5}));
  }
  await page.goto(server.url);
  await page.locator('#preview').waitFor({state: 'visible'});
  return page;
}

// Waits until the page has stopped moving: the page glides (smooth scrolling) to
// show the frames after a photo or a category, so measure only once it is still.
const settle = page => page.evaluate(() => new Promise(resolve => {
  let last = -1;
  let still = 0;
  const check = () => {
    const now = window.scrollY;
    still = now === last ? still + 1 : 0;
    last = now;
    if (still >= 6) setTimeout(resolve, 40);
    else requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}));

async function waitFor(page, check, arg, tries = 40) {
  for (let i = 0; i < tries; i++) {
    if (await page.evaluate(check, arg)) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

const shoot = (page, setup, step) => shots && page.screenshot({path: join(shots, `${setup.name}-${step}.png`)});

// Test photos drawn in the page: people-like dots so crops are easy to see.
async function makePhoto(page, width, height, name) {
  const data = await page.evaluate(([w, h]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createLinearGradient(0, 0, w, h);
    gradient.addColorStop(0, '#d9734e');
    gradient.addColorStop(1, '#3d6fa8');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#f3e3b5';
    for (let i = 0; i < 7; i++) {
      ctx.beginPath();
      ctx.arc(w * (i + .5) / 7, h * .55, Math.min(w / 18, h * .2), 0, Math.PI * 2);
      ctx.fill();
    }
    return canvas.toDataURL('image/jpeg', .9).split(',')[1];
  }, [width, height]);
  return {name, mimeType: 'image/jpeg', buffer: Buffer.from(data, 'base64')};
}

const fakeHeic = {
  name: 'IMG_0001.heic', mimeType: 'image/heic',
  buffer: Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(200, 7)]),
};

// Frame cards wholly between the pinned preview and the bottom bar.
function cardsInView() {
  const dock = document.querySelector('#dock');
  const pinned = getComputedStyle(dock).position === 'sticky';
  const top = pinned ? Math.max(0, dock.getBoundingClientRect().bottom) : 0;
  const bar = document.querySelector('#bar');
  const bottom = getComputedStyle(bar).display === 'none' ? window.innerHeight : bar.getBoundingClientRect().top;
  return [...document.querySelectorAll('#frames button[data-frame]')].filter(card => {
    const r = card.getBoundingClientRect();
    return r.height > 0 && r.top >= top - 1 && r.bottom <= bottom + 1;
  }).map(card => card.dataset.frame);
}

async function importPhoto(page, file, throughPicker = false) {
  if (throughPicker) {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#bar-main').click()]);
    await picker.setFiles(file);
  } else await page.setInputFiles('#file', file);
  const ok = await waitFor(page, () => ['保存照片', '做好照片'].includes(document.querySelector('#bar-main-text').textContent)
    && !document.querySelector('#save').disabled && !document.querySelector('#bar-main').disabled);
  await settle(page);
  return ok;
}

async function commonChecks(page, at) {
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (sideways > 0) errors.push(`${at}: the page scrolls sideways by ${sideways}px`);
  const small = await page.evaluate(() => [...document.querySelectorAll('button, summary, a.button')]
    .filter(el => el.offsetParent && !el.closest('dialog, .skip, [hidden], details:not([open]) > :not(summary)'))
    .filter(el => { const r = el.getBoundingClientRect(); return r.height < 44 || r.width < 44; })
    .map(el => el.textContent.trim() || el.id));
  if (small.length) errors.push(`${at}: tap targets under 44px: ${small.join(', ')}`);
  // The category chips must look like buttons: an outline of at least 3:1 against the page.
  const contrast = await page.evaluate(() => {
    const parse = color => color.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = rgb => {
      const [r, g, b] = rgb.map(v => v / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
      return .2126 * r + .7152 * g + .0722 * b;
    };
    const chip = document.querySelector('#filters button[aria-pressed="false"]');
    const a = lum(parse(getComputedStyle(chip).borderTopColor));
    const b = lum(parse(getComputedStyle(document.body).backgroundColor === 'rgba(0, 0, 0, 0)'
      ? getComputedStyle(document.documentElement).backgroundColor : getComputedStyle(document.body).backgroundColor));
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  });
  if (contrast < 3) errors.push(`${at}: category chip outline contrast is ${contrast.toFixed(2)}:1, under 3:1`);
}

async function phoneFlow(setup, photos) {
  const at = setup.name;
  const page = await open({...setup, phone: true});
  // Before a photo: no adjust or enlarge for the sample, one clear button.
  if (await page.locator('#dock-tools').isVisible()) errors.push(`${at}: adjust/enlarge show before a photo is chosen`);
  // Review 5: people who treasure an old photo read that it stays untouched before they tap.
  const reassure = await page.locator('#bar-hint').innerText();
  if (!reassure.includes('原照片还在')) errors.push(`${at}: the bar does not say the original photo stays (${reassure})`);
  if (setup.android) {
    const accept = await page.locator('#file').getAttribute('accept');
    if (accept !== 'image/*') errors.push(`${at}: Android photo picker asks for ${accept}, which opens a file manager on many phones`);
  }
  await shoot(page, setup, '1-start');
  if (!(await importPhoto(page, photos.landscape, true))) errors.push(`${at}: the photo did not open`);

  // 1. A whole row of frames is visible under the preview right after choosing a photo.
  let seen = await page.evaluate(cardsInView);
  // Short or zoomed screens don't pin the preview; there the list is scrolled to instead.
  const pinned = await page.evaluate(() => getComputedStyle(document.querySelector('#dock')).position === 'sticky');
  const tiny = setup.tiny || !pinned;
  if (!tiny && !seen.length) {
    const info = await page.evaluate(() => ({
      stage: document.querySelector('#stage').offsetHeight, dock: document.querySelector('#dock').getBoundingClientRect().bottom,
      bar: document.querySelector('#bar').getBoundingClientRect().top, card: document.querySelector('#frames button')?.getBoundingClientRect().toJSON(),
    }));
    errors.push(`${at}: no whole frame card in view after choosing a photo ${JSON.stringify(info)}`);
  }
  if (tiny) {
    // Check actual auto-scroll, without scrolling the gallery into view in the test itself.
    await settle(page);
    seen = await page.evaluate(cardsInView);
    if (!seen.length) errors.push(`${at}: no whole frame card shown after selecting the first photo`);
  }
  notes.push(`${at}: stage ${await page.evaluate(() => document.querySelector('#stage').offsetHeight)}px, ${seen.length} cards in view`);
  await shoot(page, setup, '2-picked');

  // Nothing in the bottom bar wraps onto a second line.
  const wrapped = await page.evaluate(() => ['#bar-main-text', '#bar-pick'].map(id => document.querySelector(id))
    .filter(el => el && el.offsetParent)
    .filter(el => {
      const style = getComputedStyle(el);
      const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.35;
      const box = el.id === 'bar-pick' ? el.querySelector('span') || el : el;
      const range = document.createRange();
      range.selectNodeContents(box);
      const lines = new Set([...range.getClientRects()].map(r => Math.round(r.top)));
      return lines.size > 1 || el.scrollWidth > el.clientWidth + 1 || (el.id !== 'bar-pick' && el.getBoundingClientRect().height > line * 1.6);
    }).map(el => el.textContent.trim()));
  if (wrapped.length) errors.push(`${at}: bottom bar text wraps: ${wrapped.join(', ')}`);

  // The bar's hint stays on one line, also with large text, so it never pushes the buttons up.
  const hintLines = () => page.evaluate(() => {
    const hint = document.querySelector('#bar-hint');
    return Math.round(hint.getBoundingClientRect().height / (parseFloat(getComputedStyle(hint).lineHeight) || 22));
  });
  if (!setup.tiny && await hintLines() > 1) errors.push(`${at}: the bar hint wraps (${await page.locator('#bar-hint').innerText()})`);

  // 2. Tapping 节庆 shows 节庆 frames, and the words box stays out of the way.
  await page.locator('#filters button[data-category="festival"]').click();
  await settle(page);
  seen = await page.evaluate(cardsInView);
  if (!seen.some(id => festival.includes(id))) errors.push(`${at}: after tapping 节庆 no 节庆 frame is in view (${seen.join(', ')})`);
  if (await page.locator('#caption-text').isVisible()) errors.push(`${at}: the words box opened by itself`);
  if (!(await page.locator('#words summary').isVisible())) errors.push(`${at}: no 改字 button on a frame with words`);
  await shoot(page, setup, '3-festival');

  // Words sheet: its button stays in sight; Esc closes it.
  await page.locator('#words summary').click();
  await page.locator('#caption-text').waitFor({state: 'visible'});
  // The words come filled in: 清空 empties them in one tap and leaves the cursor there.
  await page.locator('#caption-clear').click();
  const cleared = await page.evaluate(() => ({value: document.querySelector('#caption-text').value,
    focused: document.activeElement && document.activeElement.id, disabled: document.querySelector('#caption-clear').disabled}));
  if (cleared.value || cleared.focused !== 'caption-text' || !cleared.disabled) errors.push(`${at}: 清空 did not empty the words (${JSON.stringify(cleared)})`);
  await page.locator('#caption-text').fill('身体健康');
  // The keyboard's 完成 key (Enter) puts the keyboard away.
  await page.locator('#caption-text').press('Enter');
  if (await page.evaluate(() => document.activeElement && document.activeElement.id === 'caption-text')) errors.push(`${at}: 完成 on the keyboard leaves the keyboard up`);
  const wordsDone = await page.locator('#words [data-close-sheet]').boundingBox();
  if (!wordsDone || wordsDone.y < 0 || wordsDone.y + wordsDone.height > setup.viewport.height + 1) {
    errors.push(`${at}: 写好了 is off screen in the words sheet`);
  }
  await shoot(page, setup, '4-words');
  await page.keyboard.press('Escape');
  if (!(await waitFor(page, () => !document.querySelector('#words').open))) errors.push(`${at}: Esc did not close the words sheet`);
  // Review 2: the blessing someone typed stays when they try the 生日快乐 frame, and comes back with the first one.
  const birthday = page.locator('#frames button[data-frame="birthday"]');
  await birthday.scrollIntoViewIfNeeded();
  await birthday.click();
  await settle(page);
  let words = await page.locator('#caption-text').inputValue();
  if (words !== '身体健康') errors.push(`${at}: switching to 生日快乐 replaced the typed blessing with ${JSON.stringify(words)}`);
  const first = page.locator('#frames button[data-frame="longevity"]');
  await first.scrollIntoViewIfNeeded();
  await first.click();
  await settle(page);
  words = await page.locator('#caption-text').inputValue();
  if (words !== '身体健康') errors.push(`${at}: back on the first frame the blessing is ${JSON.stringify(words)}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(page);

  // Review 3: 看大图 shows the photo bigger than the page does, can zoom in, and has a way back in sight.
  if (!setup.tiny) {
    const small = await page.evaluate(() => document.querySelector('#preview').getBoundingClientRect().width);
    await page.locator('#dock-view').click();
    await page.locator('#frame-dialog').waitFor({state: 'visible'});
    await settle(page);
    const big = await page.evaluate(() => document.querySelector('#frame-preview').getBoundingClientRect().width);
    if (big < small || big < setup.viewport.width * .9) errors.push(`${at}: 看大图 is ${Math.round(big)}px wide, the page preview ${Math.round(small)}px, screen ${setup.viewport.width}px`);
    const back = await page.locator('#frame-dialog form .button').boundingBox();
    if (!back || back.y < 0 || back.y + back.height > setup.viewport.height + 1) errors.push(`${at}: 返回挑相框 is off screen in 看大图`);
    await shoot(page, setup, '4b-big');
    await page.locator('#zoom-toggle').click();
    await settle(page);
    const zoom = await page.evaluate(() => {
      const view = document.querySelector('#zoom-view');
      return {canvas: document.querySelector('#frame-preview').getBoundingClientRect().width, scrolls: view.scrollWidth > view.clientWidth};
    });
    if (zoom.canvas < big * 1.5 || !zoom.scrolls) errors.push(`${at}: 放大看清楚 does not zoom in (${JSON.stringify(zoom)})`);
    await shoot(page, setup, '4c-zoomed');
    await page.locator('#frame-preview').click({position: {x: 30, y: 30}});
    await settle(page);
    if (await page.evaluate(() => document.querySelector('#zoom-view').classList.contains('zoomed'))) errors.push(`${at}: a tap on the zoomed photo does not go back to the whole photo`);
    await page.goBack();
    if (!(await waitFor(page, () => !document.querySelector('#frame-dialog').open))) errors.push(`${at}: Back did not close 看大图`);
    // The enlarged picture is let go on closing; iPhones cap the memory of all pictures together.
    await waitFor(page, () => document.querySelector('#frame-preview').width === 1);
    const kept = await page.evaluate(() => document.querySelector('#frame-preview').width * document.querySelector('#frame-preview').height);
    if (kept > 1) errors.push(`${at}: 看大图 keeps a ${kept}-pixel picture after closing`);
    await settle(page);
  }

  // 4. Adjust sheet: simple choices, a clear crop warning, 调好了 in sight, Back closes it.
  await page.locator('#filters button[data-category="all"]').click();
  await page.locator('#adjust summary').click();
  await page.locator('#ratio-choices [data-ratio="1"]').click();
  await page.locator('#fit-choices [data-fit="cover"]').click();
  await settle(page);
  const note = await page.locator('#crop-note').isVisible() ? await page.locator('#crop-note').innerText() : '';
  if (!note.includes('左右')) errors.push(`${at}: no warning that the sides were cut off (${JSON.stringify(note)})`);
  const done = await page.locator('#adjust [data-close-sheet]').boundingBox();
  if (!done || done.y < 0 || done.y + done.height > setup.viewport.height + 1) errors.push(`${at}: 调好了 is off screen in the adjust sheet`);
  const sheet = await page.evaluate(() => {
    const small = [...document.querySelectorAll('#adjust .sheet-body button')].filter(el => el.offsetParent && !el.closest('[hidden]'))
      .filter(el => { const r = el.getBoundingClientRect(); return r.height < 44 || r.width < 44; }).map(el => el.textContent.trim());
    const width = name => document.querySelector(`#ratio-choices .shape-${name}`).getBoundingClientRect().width;
    return {small, square: width('square'), wide: width('wide')};
  });
  if (sheet.small.length) errors.push(`${at}: tap targets under 44px in the adjust sheet: ${sheet.small.join(', ')}`);
  if (sheet.wide <= sheet.square) errors.push(`${at}: the shape icons all look the same`);
  await shoot(page, setup, '5-adjust');
  const before = page.url();
  await page.goBack();
  await settle(page);
  if (page.url() !== before || !(await page.locator('#preview').count())) errors.push(`${at}: Back left the page instead of closing the sheet`);
  else if (await page.evaluate(() => document.querySelector('#adjust').open)) errors.push(`${at}: Back did not close the adjust sheet`);
  // A tap outside the sheet closes it too.
  await page.locator('#adjust summary').click();
  await page.locator('#reset').click();
  const gap = await page.evaluate(() => {
    const dock = document.querySelector('#dock').getBoundingClientRect().bottom;
    const sheet = document.querySelector('#adjust .sheet-body').getBoundingClientRect().top;
    return sheet - dock > 12 ? {x: 20, y: Math.round((dock + sheet) / 2)} : null;
  });
  if (gap) {
    await page.mouse.click(gap.x, gap.y);
    if (!(await waitFor(page, () => !document.querySelector('#adjust').open))) errors.push(`${at}: a tap outside did not close the adjust sheet`);
  } else {
    await page.keyboard.press('Escape');
  }
  await settle(page);

  // Keep keyboard navigation in the phone sheet until it closes.
  await page.locator('#adjust summary').click();
  await page.locator('#dock-tools[aria-modal="true"]').waitFor({state: 'attached'});
  if (await page.getByRole('dialog', {name: /调整照片/}).count() !== 1
      || await page.getByRole('button', {name: '换照片', exact: true}).count()) {
    errors.push(`${at}: the adjustment sheet exposes background controls to screen readers`);
  }
  const doneButton = page.locator('#adjust [data-close-sheet]');
  await doneButton.focus();
  await page.keyboard.press('Tab');
  if (!(await page.evaluate(() => document.activeElement === document.querySelector('#adjust summary')))) {
    errors.push(`${at}: Tab leaves the adjustment sheet behind the backdrop`);
  }
  await doneButton.click();
  await settle(page);

  // 3. Saving: Android phones download at once. A browser can ask first or block the
  // download without telling the page, so the window says what to tap if asked and
  // the page never claims the photo is saved.
  const download = page.waitForEvent('download', {timeout: 8000}).catch(() => null);
  await page.locator('#bar-main').click();
  await page.locator('#result-dialog').waitFor({state: 'visible'});
  const file = await download;
  if (!file) errors.push(`${at}: 保存照片 did not download straight away`);
  else {
    const bytes = await readFile(await file.path());
    if (bytes.length < 10_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) errors.push(`${at}: download is not a JPG`);
  }
  const lead = await page.locator('#result-lead').innerText();
  if (!lead.includes('下载') || !lead.includes('如果浏览器问')) errors.push(`${at}: the result window does not say where the photo goes and what to tap if asked (${lead})`);
  const title = await page.locator('#result-title').innerText();
  if (!title.includes('查看下载') || title.includes('已保存')) errors.push(`${at}: after the download started, the window title says ${title}`);
  // Saved: 返回挑相框 is the main button and in sight without scrolling; 再存一次 is the quiet one.
  const saved = await page.evaluate(() => {
    const close = document.querySelector('#result-close');
    const r = close.getBoundingClientRect();
    return {inSight: r.top >= 0 && r.bottom <= window.innerHeight + 1 && r.height > 0,
      primary: close.classList.contains('primary'), again: document.querySelector('#result-download').classList.contains('primary')};
  });
  if (!saved.inSight) errors.push(`${at}: 返回挑相框 needs scrolling in the result window`);
  if (!saved.primary || saved.again) errors.push(`${at}: after saving, 再存一次 is still the main button`);
  await shoot(page, setup, '6-saved-window');
  // Back closes the result window too.
  await page.goBack();
  if (!(await waitFor(page, () => !document.querySelector('#result-dialog').open))) errors.push(`${at}: Back did not close the result window`);
  await settle(page);
  const hint = await page.locator('#bar-hint').innerText();
  if (hint.includes('已保存') || hint.includes('还没存好')) errors.push(`${at}: the bar guesses whether the download was kept (${hint})`);
  await shoot(page, setup, '7-saved');

  // 7. An unreadable file: one sentence, one way on, how-to folded away.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setInputFiles('#file', fakeHeic);
  await page.locator('#status.error').waitFor({state: 'visible'});
  await settle(page);
  const problem = await page.evaluate(() => {
    const status = document.querySelector('#status');
    const line = parseFloat(getComputedStyle(status).lineHeight) || 28;
    return {
      text: status.textContent, lines: Math.round(status.getBoundingClientRect().height / line),
      bar: document.querySelector('#bar-hint').textContent, barError: document.querySelector('#bar-hint').classList.contains('error'),
      help: Boolean(document.querySelector('#status-help').offsetParent), retry: document.querySelectorAll('#retry-photo').length,
    };
  });
  if (problem.text.length > 14 || problem.lines > 2) errors.push(`${at}: error message is too long (${problem.text})`);
  if (!problem.help) errors.push(`${at}: no 怎么办？ for the error`);
  if (problem.bar !== problem.text.replace(/。$/, '') && problem.bar !== problem.text) errors.push(`${at}: bar says ${problem.bar} but the error is ${problem.text}`);
  if (!problem.barError) errors.push(`${at}: the bar does not show the error`);
  if (problem.retry) errors.push(`${at}: a second 换照片 button is shown`);
  if (!tiny && !(await page.evaluate(cardsInView)).length) errors.push(`${at}: the error pushed every frame card out of view`);
  await shoot(page, setup, '8-error');

  // 1e. A panorama gets a shorter preview box, not empty space, and the buttons on its corners don't cover it.
  await importPhoto(page, photos.panorama);
  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(page);
  const pano = await page.evaluate(() => {
    const stage = document.querySelector('#stage');
    const style = getComputedStyle(stage);
    const preview = document.querySelector('#preview');
    const inner = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const natural = inner * preview.height / preview.width + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    // 调整, 改字 and 看大图 sit on the box's corners; a low photo gets a strip above and below for them.
    const tools = [...document.querySelectorAll('#adjust > summary, #words:not([hidden]) > summary, #dock-view')]
      .map(el => el.getBoundingClientRect()).filter(r => r.height > 0);
    const room = 2 * (Math.max(...tools.map(r => r.height)) + .6 * rem);
    const photo = preview.getBoundingClientRect();
    // Like on any photo they may touch the frame's border (on the smallest phones), not the picture.
    const edge = photo.height * .2;
    const covered = tools.filter(r => r.bottom > photo.top + edge && r.top < photo.bottom - edge && r.right > photo.left && r.left < photo.right).length;
    return {height: stage.clientHeight, natural, pad: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom), min: 7 * rem, room, covered};
  });
  if (pano.height > Math.max((pano.natural - pano.pad) * 1.4 + pano.room, pano.min) + 2) errors.push(`${at}: panorama preview box is ${pano.height}px, photo needs ${Math.round(pano.natural)}px`);
  if (pano.covered) errors.push(`${at}: ${pano.covered} buttons cover the panorama in the preview`);
  await shoot(page, setup, '9-panorama');
  await commonChecks(page, at);
  await page.close();
}

async function wideFlow(setup, photos) {
  const at = setup.name;
  const page = await open(setup);
  if (!(await importPhoto(page, photos.portrait))) errors.push(`${at}: the photo did not open`);
  await settle(page);
  if (!(await page.evaluate(() => document.querySelector('.photo-panel').classList.contains('stick')))) {
    errors.push(`${at}: the photo column does not stay in view`);
  }
  const columns = await page.evaluate(() => {
    const a = document.querySelector('.photo-panel').getBoundingClientRect();
    const b = document.querySelector('.frames-panel').getBoundingClientRect();
    return a.right <= b.left + 1;
  });
  if (!columns) errors.push(`${at}: photo and frames are not side by side`);
  await page.locator('#more').click();
  const far = page.locator('#frames button[data-frame]').nth(30);
  await far.scrollIntoViewIfNeeded();
  await far.click();
  await settle(page);
  for (const id of ['#preview', '#save']) {
    const box = await page.locator(id).boundingBox();
    if (!box || box.y < 0 || box.y + box.height > setup.viewport.height) errors.push(`${at}: ${id} left the screen while picking a frame far down`);
  }
  await shoot(page, setup, '1-picking');
  await page.locator('#filters button[data-category="festival"]').click();
  await settle(page);
  if (await page.locator('#caption-text').isVisible()) errors.push(`${at}: the words box opened by itself`);
  if (!(await page.evaluate(cardsInView)).some(id => festival.includes(id))) errors.push(`${at}: no 节庆 frame in view after tapping 节庆`);
  await page.locator('#save').click();
  await page.locator('#result-dialog').waitFor({state: 'visible'});
  // Review 1: the window does not say the photo is done before it is saved.
  let title = await page.locator('#result-title').innerText();
  if (!title.includes('还差一步')) errors.push(`${at}: before saving, the window title says ${title}`);
  const download = page.waitForEvent('download');
  await page.locator('#result-download').click();
  await download;
  title = await page.locator('#result-title').innerText();
  // No browser tells the page whether the download was kept (iPad Safari asks once more,
  // others may ask where to save or block it): the window says what to tap if asked and
  // the page claims nothing.
  const ipad = await page.evaluate(() => /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  if ((ipad ? !title.includes('点「下载」') : !title.includes('查看下载')) || title.includes('已保存')) {
    errors.push(`${at}: after the download started, the window title says ${title}`);
  }
  await page.locator('#result-close').click();
  await settle(page);
  const hint = await page.locator('#save-hint').innerText();
  if (hint.includes('已保存') || hint.includes('还没存好')) errors.push(`${at}: after the download started the page says ${hint}`);
  // The help names the buttons this layout shows.
  await page.locator('#help-open').click();
  const help = await page.locator('#help-dialog ol').innerText();
  if (!help.includes('「调整照片」') || !help.includes('「做好这张照片」')) errors.push(`${at}: the help names other buttons (${help})`);
  await page.keyboard.press('Escape');
  await shoot(page, setup, '2-saved');
  await commonChecks(page, at);
  await page.close();
}

// Very large text on narrow phones (200% text at 375 and 320 wide): nothing is cut off.
// Category names and counts stay inside their chips, both bar buttons show their whole
// words, the save window shows its title and its buttons' words on one line each.
async function largeTextFlow(setup, photos) {
  const at = setup.name;
  const page = await open({...setup, phone: true});
  if (!(await importPhoto(page, photos.portrait))) errors.push(`${at}: the photo did not open`);
  const spill = await page.evaluate(() => [...document.querySelectorAll('#filters button, #bar-pick, #bar-main')]
    .filter(el => el.offsetParent)
    .filter(el => {
      const box = el.getBoundingClientRect();
      return el.scrollWidth > el.clientWidth + 1 || [...el.querySelectorAll('span')].some(part => {
        const r = part.getBoundingClientRect();
        return r.width && (r.left < box.left - 1 || r.right > box.right + 1);
      });
    }).map(el => el.textContent.trim()));
  if (spill.length) errors.push(`${at}: words run out of their buttons: ${spill.join(', ')}`);
  const bar = await page.evaluate(() => ['#bar-pick', '#bar-main'].map(id => document.querySelector(id).getBoundingClientRect())
    .every(r => r.left >= -1 && r.right <= window.innerWidth + 1));
  if (!bar) errors.push(`${at}: a bar button is cut off at the screen's edge`);
  await shoot(page, setup, '1-picked');
  await page.locator('#bar-main').click();
  await page.locator('#result-dialog').waitFor({state: 'visible'});
  if (!(await waitFor(page, () => document.querySelector('#result-image').naturalWidth > 0))) {
    errors.push(`${at}: the result image did not load`);
  }
  const result = await page.evaluate(() => {
    const title = document.querySelector('#result-title').getBoundingClientRect();
    const broken = [...document.querySelectorAll('#result-dialog .result-actions .button')].filter(el => el.offsetParent)
      .filter(el => {
        const text = el.querySelector('span') || el;
        const range = document.createRange();
        range.selectNodeContents(text);
        return new Set([...range.getClientRects()].map(r => Math.round(r.top))).size > 1 || el.scrollWidth > el.clientWidth + 1;
      }).map(el => el.textContent.trim());
    const image = document.querySelector('#result-image').getBoundingClientRect();
    const foot = document.querySelector('#result-dialog .result-foot').getBoundingClientRect();
    return {titleSeen: title.height > 0 && title.top >= 0 && title.bottom <= window.innerHeight,
      imageSeen: image.height > 0 && image.top < foot.top - 1, broken};
  });
  if (!result.titleSeen) errors.push(`${at}: the save window's title is out of sight`);
  if (!result.imageSeen) errors.push(`${at}: the footer hides the whole result photo`);
  if (result.broken.length) errors.push(`${at}: save window buttons break their words: ${result.broken.join(', ')}`);
  for (const id of ['#result-download', '#result-close']) {
    const box = await page.locator(id).boundingBox();
    if (!box || box.y < 0 || box.y + box.height > setup.viewport.height + 1) errors.push(`${at}: ${id} is off screen in the save window`);
  }
  await shoot(page, setup, '2-result');
  await commonChecks(page, at);
  await page.close();
}

// The travel frame writes its place and date from its bottom-left corner: on phones
// 调整 and 看大图 sit on the preview's bottom corners and must not cover them.
async function travelWordsFlow(setup, photos) {
  const at = setup.name;
  const page = await open({...setup, phone: true});
  if (!(await importPhoto(page, photos.landscape))) errors.push(`${at}: the photo did not open`);
  const trip = page.locator('#frames button[data-frame="trip"]');
  await trip.scrollIntoViewIfNeeded();
  await trip.click();
  await settle(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(page);
  const covered = await page.evaluate(() => {
    const photo = document.querySelector('#preview').getBoundingClientRect();
    return ['#adjust > summary', '#dock-view'].map(id => document.querySelector(id).getBoundingClientRect())
      .filter(r => r.height > 0 && r.top < photo.bottom - 1 && r.right > photo.left && r.left < photo.right).length;
  });
  if (covered) errors.push(`${at}: ${covered} buttons cover the bottom of the travel frame, where its words are`);
  await shoot(page, setup, '1-travel');
  await page.close();
}

// iPhone (Chromium with an iPhone's name; tools/webkit.mjs runs the real engine in CI):
// the first tap makes the photo and says one step is left, closing early leaves a
// note, and the second tap saves.
async function iPhoneFlow(setup, photos) {
  const at = setup.name;
  const page = await open({...setup, phone: true, userAgent: iphoneUA});
  if (!(await importPhoto(page, photos.portrait))) errors.push(`${at}: the photo did not open`);
  const label = await page.locator('#bar-main-text').innerText();
  if (label !== '做好照片') errors.push(`${at}: the bar button promises ${label} though one more tap is needed`);
  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  await page.locator('#bar-main').click();
  await page.locator('#result-dialog').waitFor({state: 'visible'});
  await settle(page);
  const title = await page.locator('#result-title').innerText();
  if (!title.includes('还差一步')) errors.push(`${at}: the window says ${title} before anything is saved`);
  if (downloaded) errors.push(`${at}: a download started without the second tap`);
  for (const id of ['#result-download', '#result-close']) {
    const box = await page.locator(id).boundingBox();
    if (!box || box.y + box.height > setup.viewport.height + 1) errors.push(`${at}: ${id} is off screen in the result window`);
  }
  await shoot(page, setup, '1-made');
  await page.locator('#result-close').click();
  await settle(page);
  const hint = await page.locator('#bar-hint').innerText();
  if (!hint.includes('还没存好')) errors.push(`${at}: closing before saving leaves no note (${hint})`);
  // The help names this phone's button.
  await page.locator('#help-open').click();
  const help = await page.locator('#help-save').innerText();
  if (!help.includes('「做好照片」')) errors.push(`${at}: the help names other buttons (${help})`);
  await page.locator('#help-dialog form button').click();
  await shoot(page, setup, '2-not-saved');
  await page.locator('#bar-main').click();
  await page.locator('#result-dialog').waitFor({state: 'visible'});
  const file = page.waitForEvent('download', {timeout: 8000}).catch(() => null);
  await page.locator('#result-download').click();
  if (!(await file)) errors.push(`${at}: 下载照片 did not download`);
  const done = await page.locator('#result-title').innerText();
  const lead = await page.locator('#result-lead').innerText();
  // Safari asks once more whether to download and never tells the page, so the window
  // says what to tap there, and the page claims nothing afterwards.
  if (!done.includes('点「下载」') || done.includes('已保存') || !lead.includes('文件')) errors.push(`${at}: after 下载照片: ${done} / ${lead}`);
  await shoot(page, setup, '3-saved');
  await page.goBack();
  await waitFor(page, () => !document.querySelector('#result-dialog').open);
  const after = await page.locator('#bar-hint').innerText();
  if (after.includes('已保存') || after.includes('还没存好')) errors.push(`${at}: the bar guesses whether the download was kept (${after})`);
  await commonChecks(page, at);
  await page.close();
}

// A browser too old for the page's script gets a plain note, not dead buttons.
async function oldBrowserFlow() {
  const at = 'old-browser';
  const page = await browser.newPage({viewport: {width: 360, height: 640}});
  await page.route(/\/assets\/app(?:\.[0-9a-f]{12})?\.js(?:\?|$)/, route => route.fulfill({contentType: 'text/javascript', body: 'const a = b?.c ?? 1_000; export {};'}));
  // Stand in for a browser that cannot parse it: make the module fail outright.
  await page.route(/\/assets\/frames(?:\.[0-9a-f]{12})?\.js(?:\?|$)/, route => route.fulfill({status: 404}));
  await page.goto(server.url);
  const shown = await waitFor(page, () => {
    const note = document.querySelector('#old-browser');
    return note && !note.hidden && note.getBoundingClientRect().height > 0;
  }, null, 60);
  if (!shown) errors.push(`${at}: no note when the page cannot start`);
  if (await page.locator('#bar-main').isVisible()) errors.push(`${at}: buttons that cannot work are still shown`);
  await page.close();
}

// WeChat: no download, so the result image itself must show for a long-press save.
async function weChatFlow(photos) {
  const setup = {
    name: 'wechat-390x844', viewport: {width: 390, height: 844}, phone: true, share: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.50',
  };
  const at = setup.name;
  const page = await open(setup);
  if (!(await importPhoto(page, photos.landscape))) errors.push(`${at}: the photo did not open`);
  await page.locator('#bar-main').click();
  const shown = await waitFor(page, () => {
    const image = document.querySelector('#result-image');
    return image.complete && image.naturalWidth > 0 && image.getBoundingClientRect().height > 0;
  });
  if (!shown) errors.push(`${at}: the finished photo does not show, so it cannot be long-pressed`);
  const lead = await page.locator('#result-lead').innerText();
  if (!lead.includes('按住')) errors.push(`${at}: no long-press tip (${lead})`);
  if (!(await page.locator('#result-title').innerText()).includes('按住照片')) errors.push(`${at}: the title does not say to press and hold`);
  // WeChat cannot download, and a download that silently fails was reported as saved.
  if (await page.locator('#result-download').isVisible()) errors.push(`${at}: WeChat offers a download it cannot do`);
  // Inside WeChat the phone's share menu cannot reach a WeChat friend: its 转发给朋友
  // closes without a friend list. Sending goes by WeChat's own long-press menu.
  if (await page.locator('#share').isVisible()) errors.push(`${at}: WeChat offers the phone's share menu, which cannot send to a WeChat friend`);
  if (!lead.includes('发送给朋友')) errors.push(`${at}: not told how to send it to family (${lead})`);
  const title = await page.locator('#result-title').innerText();
  if (!title.includes('发给家人')) errors.push(`${at}: the title does not say it can be sent to family (${title})`);
  const close = await page.locator('#result-close').boundingBox();
  if (!close || close.y + close.height > setup.viewport.height + 1) errors.push(`${at}: 返回 needs scrolling in the result window`);
  // The long-press tip sits above the picture it points at.
  const order = await page.evaluate(() => document.querySelector('#result-lead').getBoundingClientRect().top < document.querySelector('#result-image').getBoundingClientRect().top);
  if (!order || !lead.includes('按住成品照片')) errors.push(`${at}: the tip does not point to the result photo`);
  const accept = await page.locator('#file').getAttribute('accept');
  if (accept !== 'image/*') errors.push(`${at}: WeChat photo picker asks for ${accept}`);
  await shoot(page, setup, '1-result');
  await page.locator('#result-close').click();
  await settle(page);
  // WeChat cannot tell the page whether the long press saved it, so the page claims neither.
  const hint = await page.locator('#bar-hint').innerText();
  if (hint.includes('已保存') || hint.includes('还没存好')) errors.push(`${at}: the bar guesses whether it was saved (${hint})`);
  await page.close();
}

try {
  const first = await open({name: 'setup', viewport: {width: 800, height: 600}});
  const photos = {
    landscape: await makePhoto(first, 4000, 3000, 'landscape.jpg'),
    portrait: await makePhoto(first, 3000, 4000, 'portrait.jpg'),
    panorama: await makePhoto(first, 8000, 1400, 'panorama.jpg'),
  };
  await first.close();
  for (const setup of [...phones, ...wide]) {
    try {
      await (phones.includes(setup) ? phoneFlow : wideFlow)(setup, photos);
    } catch (error) {
      errors.push(`${setup.name}: test stopped: ${String(error.message || error).split('\n')[0]}`);
    }
  }
  for (const setup of [{name: 'iphone-se-375x667', viewport: {width: 375, height: 667}},
    {name: 'iphone-15-393x852', viewport: {width: 393, height: 852}, scale: 3}]) {
    try {
      await iPhoneFlow(setup, photos);
    } catch (error) {
      errors.push(`${setup.name}: test stopped: ${String(error.message || error).split('\n')[0]}`);
    }
  }
  for (const setup of [{name: '375x667-text200', viewport: {width: 375, height: 667}, font: 32},
    {name: '320x568-text200', viewport: {width: 320, height: 568}, font: 32},
    {name: '390x667-text200', viewport: {width: 390, height: 667}, font: 32}]) {
    try {
      await largeTextFlow(setup, photos);
    } catch (error) {
      errors.push(`${setup.name}: test stopped: ${String(error.message || error).split('\n')[0]}`);
    }
  }
  for (const setup of [{name: 'travel-390x844', viewport: {width: 390, height: 844}},
    {name: 'travel-320x568', viewport: {width: 320, height: 568}}]) {
    try {
      await travelWordsFlow(setup, photos);
    } catch (error) {
      errors.push(`${setup.name}: test stopped: ${String(error.message || error).split('\n')[0]}`);
    }
  }
  try {
    await oldBrowserFlow();
  } catch (error) {
    errors.push(`old-browser: test stopped: ${String(error.message || error).split('\n')[0]}`);
  }
  try {
    await weChatFlow(photos);
  } catch (error) {
    errors.push(`wechat: test stopped: ${String(error.message || error).split('\n')[0]}`);
  }
} catch (error) {
  errors.push(`test crashed: ${error.stack || error}`);
} finally {
  await browser.close();
  server.close();
}
console.log(notes.join('\n'));
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`OK: review checks pass on ${phones.length} phone setups and ${wide.length} tablet and computer sizes`);
