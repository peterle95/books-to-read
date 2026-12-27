const { test, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');
const { confirmBundleImport } = require('./bundle-helper');
const { chooseChartBook, openChartPanel } = require('./chart-menu-helpers');

const plot = (page) => page.locator('#charts > figure > svg');
const domain = (page) => plot(page).evaluate((svg) => [Number(svg.dataset.firstDay), Number(svg.dataset.lastDay)]);
const span = async (page) => { const [a, b] = await domain(page); return b - a; };
const paint = (page) => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const storage = (page) => page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
const reset = async (page) => { await plot(page).focus(); await page.keyboard.press('Home'); await paint(page); };
const position = async (page, fraction = .5, daily = false) => plot(page).evaluate((svg, { fraction, daily }) => {
  const box = svg.getBoundingClientRect(), surface = svg.querySelectorAll('.chart-explore-surface')[daily ? 1 : 0];
  return { x: box.x + (54 + fraction * (svg.viewBox.baseVal.width - 66)) * box.width / svg.viewBox.baseVal.width,
    y: box.y + (Number(surface.getAttribute('y')) + Number(surface.getAttribute('height')) / 2) * box.height / svg.viewBox.baseVal.height };
}, { fraction, daily });
const wheel = async (page, fraction = .5, daily = false, delta = -180) => {
  const { x, y } = await position(page, fraction, daily);
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, delta);
};

async function openCharts(page) {
  await page.clock.setFixedTime(new Date('2026-11-06T12:00:00Z'));
  const baseline_schedule = { start_date: '2026-10-27', deadline: '2026-12-16', daily_target: 2 };
  const section = (label, books) => ({ label, books, simultaneous_groups: [] });
  const data = {
    'plan.json': { schema_version: 2, start_date: '2026-10-27', end_date: '2026-12-16', end_label: 'Target finish date' },
    'books.json': { schema_version: 2, sections: [
      section('Physical books', [{ id: 'paper', number: 1, title: 'Paper', start_page: 1, end_page: 100, current_page: 30, baseline_schedule }]),
      section('Digital books', [{ id: 'digital', number: 1, title: 'Digital', start_page: 1, end_page: 100, current_page: 20, baseline_schedule }]),
      section('Audiobooks', [{ id: 'audio', number: 1, title: 'Audio', start_time_seconds: 0, end_time_seconds: 3601,
        current_time_seconds: 600, baseline_schedule }]),
    ] },
    'sessions.json': { schema_version: 2, sessions: {
      paper: [{ id: 'p1', date: '2026-11-04', current_page: 20, pages_read: 20 },
        { id: 'p2', date: '2026-11-05', current_page: 30, pages_read: 10 }], digital: [], audio: [],
    } },
  };
  const files = Object.entries(data).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  const hashes = Object.fromEntries(files.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')]));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schema_version: 2, revision: 1, last_modified: '2026-11-06', modified_by: 'test', files: hashes,
  })) });
  await page.goto('./');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(files);
  await confirmBundleImport(page);
  await expect(page.locator('#source-status')).toContainText('JSON loaded');
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  await paint(page);
}

test('wheel anchors dates in either panel, shares x coordinates and preserves all values', async ({ page }) => {
  await openCharts(page);
  const before = await storage(page), full = await domain(page);
  const values = () => plot(page).locator('polyline').evaluateAll(lines => lines.map(line => ({
    stroke: line.getAttribute('stroke'), ys: [...line.points].map(point => point.y),
  })));
  const originalValues = await values();
  for (const daily of [false, true]) for (const fraction of [.25, .5, .75]) {
    await reset(page);
    await wheel(page, fraction, daily);
    await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
    const [a, b] = await domain(page);
    const anchorError = Math.abs(a + fraction * (b - a) - (full[0] + fraction * (full[1] - full[0])));
    expect(anchorError / (b - a) * ((await plot(page).boundingBox()).width - 66)).toBeLessThan(1);
    expect(await values()).toEqual(originalValues);
    const aligned = await plot(page).evaluate(svg => {
      const actual = [...svg.querySelector('polyline[stroke="#3d6b4f"]').points];
      return [...svg.querySelector('polyline[stroke="#b56b3c"]').points].every((p, index) => p.x === actual[index].x);
    });
    expect(aligned).toBe(true);
    expect(await plot(page).locator('polyline, polygon').evaluateAll(items => items.every(item => {
      const id = item.getAttribute('clip-path')?.slice(5, -1);
      return !!id && !!item.ownerSVGElement.querySelector(`[id="${id}"] rect`);
    }))).toBe(true);
  }
  await reset(page);
  expect(await domain(page)).toEqual(full);
  expect(await storage(page)).toEqual(before);
});

test('mouse crosshair follows both plots without selecting data or blocking navigation', async ({ page, context }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openCharts(page);
  await context.setOffline(true);
  const before = await storage(page), full = await domain(page);
  const crosshair = plot(page).locator('.chart-crosshair');
  await expect(crosshair).toBeHidden();
  await expect(crosshair).toHaveAttribute('aria-hidden', 'true');
  await expect(crosshair).toHaveCSS('pointer-events', 'none');
  await expect(crosshair.locator('line')).toHaveCount(3);
  const checkGuides = async (pointer) => {
    await expect(crosshair).toBeVisible();
    const geometry = await plot(page).evaluate((svg, pointer) => {
      const box = svg.getBoundingClientRect(), width = svg.viewBox.baseVal.width, height = svg.viewBox.baseVal.height;
      const x = (pointer.x - box.x) / box.width * width, y = (pointer.y - box.y) / box.height * height;
      const surfaces = [...svg.querySelectorAll('.chart-explore-surface')].map(surface => ({
        y: Number(surface.getAttribute('y')), height: Number(surface.getAttribute('height')),
      }));
      return {
        actual: [...svg.querySelectorAll('.chart-crosshair line')].map(line => ['x1', 'x2', 'y1', 'y2'].map(key => Number(line.getAttribute(key)))),
        expected: [...surfaces.map(surface => [x, x, surface.y, surface.y + surface.height]), [54, width - 12, y, y]],
        cursor: getComputedStyle(document.elementFromPoint(pointer.x, pointer.y)).cursor,
      };
    }, pointer);
    geometry.actual.forEach((line, index) => line.forEach((value, coordinate) =>
      expect(value).toBeCloseTo(geometry.expected[index][coordinate], 3)));
    expect(geometry.cursor).toMatch(/^url\("data:image\/svg\+xml,.*12 12, crosshair$/);
    await expect(crosshair.locator('line').first()).toHaveCSS('stroke-dasharray', '6px, 5px');
  };
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await paint(page);
    const series = await plot(page).locator('polyline').first().elementHandle();
    for (const daily of [false, true]) {
      const pointer = await position(page, daily ? .7 : .35, daily);
      await page.mouse.move(pointer.x, pointer.y);
      await checkGuides(pointer);
      await expect(plot(page).locator('.chart-day-readout')).toHaveCount(0);
      expect(await domain(page)).toEqual(full);
      expect(await series.evaluate(line => line.isConnected)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`crosshair-${width}-${daily ? 'daily' : 'main'}.png`) });
    }
    const excluded = await plot(page).evaluate(svg => {
      const box = svg.getBoundingClientRect(), surfaces = svg.querySelectorAll('.chart-explore-surface');
      const mainBottom = Number(surfaces[0].getAttribute('y')) + Number(surfaces[0].getAttribute('height'));
      const dailyTop = Number(surfaces[1].getAttribute('y'));
      const client = (x, y) => ({ x: box.x + x / svg.viewBox.baseVal.width * box.width, y: box.y + y / svg.viewBox.baseVal.height * box.height });
      return [client(10, 100), client(100, (mainBottom + dailyTop) / 2)];
    });
    for (const pointer of excluded) {
      await page.mouse.move(pointer.x, pointer.y);
      await expect(crosshair).toBeHidden();
    }
    const control = page.getByRole('button', { name: 'Pages chart', exact: true });
    await control.hover();
    await expect(crosshair).toBeHidden();
    await expect(control).toHaveCSS('cursor', 'pointer');
  }
  await wheel(page);
  await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
  await checkGuides(await position(page));
  const from = await position(page, .6), to = await position(page, .4);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  await checkGuides(to);
  await expect(plot(page).locator('.chart-day-readout')).toHaveCount(0);
  await page.mouse.click(to.x, to.y);
  await expect(plot(page).locator('.chart-day-readout')).toBeVisible();
  await checkGuides(to);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(crosshair).toBeHidden();
  await page.getByRole('button', { name: 'Pages per day chart', exact: true }).click();
  const expanded = await position(page, .5, true);
  await page.mouse.move(expanded.x, expanded.y);
  await checkGuides(expanded);
  await page.locator('#chart-menu-toggle').click();
  await page.getByRole('button', { name: 'Explore view', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(plot(page)).toHaveCSS('touch-action', 'auto');
  const disabled = await position(page, .3);
  await page.mouse.move(disabled.x, disabled.y);
  await checkGuides(disabled);
  await page.evaluate(() => window.renderCharts());
  // Browsers may immediately restore hover when the new SVG appears below the mouse.
  await expect(crosshair).toHaveCount(1);
  await page.mouse.move(disabled.x + 1, disabled.y);
  await checkGuides({ x: disabled.x + 1, y: disabled.y });
  await page.locator('#chart-menu-toggle').hover();
  await expect(crosshair).toBeHidden();
  expect(await storage(page)).toEqual(before);
});

test('drag pans without selecting a day; tap uses the visible dates; keys and reset stay bounded', async ({ page }) => {
  await openCharts(page);
  const full = await domain(page);
  await wheel(page);
  await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
  const initial = await domain(page), start = await position(page, .6), end = await position(page, .4);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await domain(page))[0]).toBeGreaterThan(initial[0]);
  expect(await span(page)).toBeCloseTo(initial[1] - initial[0], 8);
  await expect(plot(page).locator('.chart-day-readout')).toHaveCount(0);
  const tap = await position(page);
  await page.mouse.click(tap.x, tap.y);
  const [a, b] = await domain(page);
  const selected = Math.round((a + b) / 2);
  await expect(plot(page).locator('.chart-day-readout')).toContainText(new Date(selected * 86400000)
    .toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }));
  await plot(page).focus();
  for (let i = 0; i < 30; i++) await page.keyboard.press('+');
  await expect.poll(() => span(page)).toBeCloseTo(1, 8);
  for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowRight');
  expect((await domain(page))[1]).toBeLessThanOrEqual(full[1]);
  for (let i = 0; i < 600; i++) await page.keyboard.press('ArrowLeft');
  expect((await domain(page))[0]).toBe(full[0]);
  for (let i = 0; i < 30; i++) await page.keyboard.press('-');
  await expect.poll(() => domain(page)).toEqual(full);
  await wheel(page, .8);
  await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
  const middle = await position(page);
  await page.mouse.dblclick(middle.x, middle.y);
  await expect.poll(() => domain(page)).toEqual(full);
});

test('Explore is default-on, restores native gestures when off, and preserves browser shortcuts', async ({ page }) => {
  await openCharts(page);
  const toggle = page.getByRole('button', { name: 'Explore view', exact: true }), full = await domain(page);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(plot(page)).toHaveCSS('touch-action', 'none');
  const consumed = (extra, fraction = .5) => plot(page).evaluate((svg, { extra, fraction }) => {
    const box = svg.getBoundingClientRect(), event = new WheelEvent('wheel', { bubbles: true, cancelable: true,
      clientX: box.x + (fraction ? 54 + fraction * (box.width - 66) : 10), clientY: box.y + 100, deltaY: -10, ...extra });
    svg.dispatchEvent(event);
    return event.defaultPrevented;
  }, { extra, fraction });
  for (const extra of [{ ctrlKey: true }, { metaKey: true }, { deltaY: 0 }]) expect(await consumed(extra)).toBe(false);
  expect(await consumed({}, 0)).toBe(false);
  expect(await domain(page)).toEqual(full);
  // Line- and page-mode wheels are normalized, not treated as tiny pixel deltas.
  for (const extra of [{ deltaMode: 1, deltaY: -3 }, { deltaMode: 2, deltaY: -1 }]) {
    expect(await consumed(extra)).toBe(true);
    await paint(page);
    expect(await span(page)).toBeLessThan(full[1] - full[0]);
    await reset(page);
  }
  await wheel(page);
  await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(await domain(page)).toEqual(full);
  expect(await consumed({})).toBe(false);
  await expect(plot(page).locator('.chart-explore-surface').first()).toHaveCSS('touch-action', 'auto');
  await expect(plot(page)).toHaveCSS('touch-action', 'auto');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
});

test('viewport survives rerenders and expansion, but resets across books, plans and screen exit', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openCharts(page);
  const before = await storage(page), full = await domain(page);
  await wheel(page);
  await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
  const zoomed = await domain(page);
  await plot(page).focus();
  await page.setViewportSize({ width: 390, height: 844 });
  await paint(page);
  expect(await domain(page)).toEqual(zoomed);
  await expect(plot(page)).toBeFocused();
  await page.getByRole('button', { name: 'Pages per day chart', exact: true }).click();
  expect(await domain(page)).toEqual(zoomed);
  await openChartPanel(page, 'projection');
  await page.locator('#chart-projection-toggle').uncheck();
  await page.locator('#chart-plan-toggle').check();
  expect(await domain(page)).toEqual(zoomed);
  await chooseChartBook(page, 'Digital books', '1. Digital');
  expect(await domain(page)).toEqual(full);
  await wheel(page);
  await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
  await chooseChartBook(page, 'Audiobooks', '1. Audio');
  await expect(plot(page).locator('.chart-left-tick').last()).toHaveText('1:00:01');
  await wheel(page);
  await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
  const audioFull = await plot(page).evaluate(svg => {
    const first = svg.querySelector('polyline[stroke="#3d6b4f"]').points[0];
    return first.x < 54; // The original, untrimmed data still exists behind its clip.
  });
  expect(audioFull).toBe(true);
  await page.getByRole('button', { name: 'Session', exact: true }).click();
  await expect(page.locator('#chart-explore')).toBeHidden();
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  expect(await span(page)).toBeGreaterThan(1);
  await reset(page);
  const audioDates = await domain(page);
  await wheel(page);
  await expect.poll(() => span(page)).toBeLessThan(audioDates[1] - audioDates[0]);
  // A different plan can reuse the same book IDs.
  await page.evaluate(() => {
    const saved = readerStorage.getItem(bundleKey), encoded = JSON.parse(saved);
    encoded.lineage = '12345678-1234-4234-8234-123456789abc';
    readerStorage.setItem(bundleKey, JSON.stringify(encoded));
    window.renderCharts();
    readerStorage.setItem(bundleKey, saved);
  });
  expect(await domain(page)).toEqual(audioDates);
  expect(await storage(page)).toEqual(before);
});

test('Reset view restores all dates without changing Explore, expansion or saved data', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openCharts(page);
  const before = await storage(page), full = await domain(page);
  const resetButton = page.getByRole('button', { name: 'Reset view', exact: true });
  const explore = page.getByRole('button', { name: 'Explore view', exact: true });
  const daily = page.getByRole('button', { name: 'Pages per day chart', exact: true });
  await expect(resetButton).toHaveCSS('background-color', 'rgb(159, 58, 43)');
  await daily.click();
  await wheel(page);
  await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
  const from = await position(page, .6), to = await position(page, .4);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  await resetButton.click();
  expect(await domain(page)).toEqual(full);
  await expect(explore).toHaveAttribute('aria-pressed', 'true');
  await expect(daily).toHaveAttribute('aria-pressed', 'true');
  await expect(resetButton).toBeFocused();
  await explore.click();
  await resetButton.press('Enter');
  expect(await domain(page)).toEqual(full);
  await expect(explore).toHaveAttribute('aria-pressed', 'false');
  await expect(daily).toHaveAttribute('aria-pressed', 'true');
  expect(await storage(page)).toEqual(before);
  await page.getByRole('button', { name: 'Session', exact: true }).click();
  await expect(resetButton).toBeHidden();
});

test('header controls and responsive/offline charts have no overflow or errors', async ({ page, context }, testInfo) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openCharts(page);
  await context.setOffline(true);
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await paint(page);
    const phone = width < 700;
    if (phone) {
      await expect(page.locator('#chart-explore')).toBeHidden();
      await expect(page.locator('#chart-reset')).toBeHidden();
      await page.locator('#chart-menu-toggle').click();
      await page.locator('#chart-menu #chart-reset').click({ trial: true });
    }
    const button = await page.locator('#chart-explore').boundingBox(), resetButton = await page.locator('#chart-reset').boundingBox();
    const menu = await page.locator('#chart-menu-toggle').boundingBox();
    const book = await page.locator('#chart-book-toggle').boundingBox(), svg = await plot(page).boundingBox();
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(resetButton.height).toBeGreaterThanOrEqual(44);
    expect(button.x + button.width).toBeLessThanOrEqual(resetButton.x);
    if (phone) {
      await page.locator('#chart-menu-toggle').click();
      const lines = await page.locator('.chart-line-picker summary').boundingBox();
      expect(book.x + book.width).toBeLessThanOrEqual(lines.x);
      expect(lines.x + lines.width).toBeLessThanOrEqual(menu.x);
      expect(svg.y - book.y - book.height).toBeLessThanOrEqual(10);
    } else {
      expect(resetButton.x + resetButton.width).toBeLessThanOrEqual(menu.x);
      expect(book.x + book.width).toBeLessThanOrEqual(button.x);
      expect(button.y + button.height).toBeLessThanOrEqual(svg.y);
      expect(resetButton.y + resetButton.height).toBeLessThanOrEqual(svg.y);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await wheel(page);
    await paint(page);
    await reset(page);
    if (width === 1440 || width === 390) await page.screenshot({ path: testInfo.outputPath(`chart-${width}.png`) });
  }
  await expect(plot(page).locator(':scope > foreignObject')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test.describe('touch exploration', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('two-touch pinch anchors/translates, resumes as drag, cancels and ignores a third finger', async ({ page, context }) => {
    await openCharts(page);
    const before = await storage(page), full = await domain(page);
    const cdp = await context.newCDPSession(page), midpoint = await position(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id })) });
    const a = [midpoint.x - 35, midpoint.y, 1], b = [midpoint.x + 35, midpoint.y, 2];
    await page.mouse.move(midpoint.x, midpoint.y);
    await expect(plot(page).locator('.chart-crosshair')).toBeVisible();
    await touch('touchStart', [a, b]);
    await expect(plot(page).locator('.chart-crosshair')).toBeHidden();
    const a2 = [a[0] - 25 + 8, a[1], 1], b2 = [b[0] + 25 + 8, b[1], 2];
    await touch('touchMove', [a2, b2]);
    await paint(page);
    expect(await page.evaluate(() => visualViewport.scale)).toBe(1);
    expect(await span(page)).toBeCloseTo((full[1] - full[0]) * 70 / 120, 6);
    const [first, last] = await domain(page);
    const plotWidth = (await plot(page).boundingBox()).width - 66;
    expect(first + (.5 + 8 / plotWidth) * (last - first)).toBeCloseTo((full[0] + full[1]) / 2, 6);
    // End just the second contact; moving only the first does not lift the other.
    await touch('touchEnd', [b2]);
    await touch('touchMove', [[a2[0] - 15, a2[1], 1]]);
    await paint(page);
    expect(await span(page)).toBeCloseTo(last - first, 6);
    expect((await domain(page))[0]).toBeGreaterThan(first);
    await touch('touchCancel', []);
    await expect(plot(page).locator('.chart-crosshair')).toBeHidden();
    await expect(plot(page).locator('.chart-day-readout')).toHaveCount(0);
    await reset(page);
    // A third contact must not replace the original pair or move the viewport.
    await touch('touchStart', [a, b]);
    await touch('touchMove', [a2, b2]);
    await paint(page);
    const beforeThird = await domain(page);
    await plot(page).evaluate(svg => {
      svg.addEventListener('pointerdown', event => { window.zoomThirdPointer = event.pointerId; }, { once: true });
    });
    await touch('touchStart', [[midpoint.x, midpoint.y + 50, 3]]);
    expect(await page.evaluate(() => window.zoomThirdPointer)).toBeDefined();
    await touch('touchMove', [[midpoint.x + 20, midpoint.y + 60, 3]]);
    await paint(page);
    expect(await domain(page)).toEqual(beforeThird);
    await touch('touchCancel', []);
    await reset(page);
    // A canceled gesture leaves no captured pointer blocking the next wheel.
    await wheel(page);
    await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
    await reset(page);
    await plot(page).evaluate(svg => {
      svg.addEventListener('pointerdown', event => { window.zoomPointerId = event.pointerId; }, { once: true });
    });
    await touch('touchStart', [a]);
    await touch('touchMove', [[a[0] + 1, a[1], 1]]);
    await plot(page).evaluate(svg => svg.releasePointerCapture(window.zoomPointerId));
    await touch('touchMove', [[a[0] + 20, a[1], 1]]);
    await paint(page);
    expect(await domain(page)).toEqual(full);
    await touch('touchCancel', []);
    await wheel(page);
    await expect.poll(() => span(page)).toBeLessThan(full[1] - full[0]);
    await reset(page);
    await page.touchscreen.tap(midpoint.x, midpoint.y);
    await expect(plot(page).locator('.chart-day-readout')).toBeVisible();
    await page.touchscreen.tap(midpoint.x, midpoint.y);
    await expect(plot(page).locator('.chart-day-readout')).toHaveCount(0);
    expect(await storage(page)).toEqual(before);
  });
});
