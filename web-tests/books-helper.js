const { expect } = require('@playwright/test');

// Shared steps for the Books tab: a Today strip, one timeline lane per format, and a detail dialog.
const settle = (page) => page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
const lane = (page, format) => page.locator(`.books-lane[data-format="${format}"]`);
const detail = (page) => page.locator('#book-detail');

// Phones show one lane at a time; desktop shows all three.
async function showFormat(page, format) {
  const choose = page.getByRole('button', { name: `Show ${format}`, exact: true });
  if (await choose.isVisible()) await choose.click();
  await expect(lane(page, format)).toBeVisible();
}

async function openBook(page, title) {
  const { format, id } = await page.evaluate((title) => {
    const section = readBundleFiles().books.sections.find((item) => item.books.some((book) => book.title === title));
    return { format: section.label.trim(), id: section.books.find((book) => book.title === title).id };
  }, title);
  await showFormat(page, format);
  const toggle = lane(page, format).getByRole('button', { name: `Done arranging ${format}`, exact: true });
  if (await toggle.isVisible()) await toggle.click();
  const card = lane(page, format).locator(`[data-book-id="${id}"]`);
  if (!await card.count()) await lane(page, format).locator('.books-finished > button[aria-expanded="false"]').click();
  await card.click();
  await expect(detail(page)).toBeVisible();
  await expect(page.locator('#book-title')).toHaveValue(title);
}

async function startAdding(page, format) {
  await showFormat(page, format);
  await lane(page, format).getByRole('button', { name: `Add book to ${format}`, exact: true }).first().click();
  await expect(detail(page)).toBeVisible();
}

async function fillBook(page, { title, from, to }) {
  if (title != null) await page.locator('#book-title').fill(title);
  if (from != null) await page.locator('#book-from').fill(from);
  if (to != null) await page.locator('#book-to').fill(to);
}

// Saves the open detail and expects it to close cleanly.
async function saveDetail(page) {
  await detail(page).getByRole('button', { name: /^(Save|Add book)$/ }).click();
  await expect(page.locator('#book-detail-status')).toBeEmpty();
  await expect(detail(page)).toBeHidden();
  await settle(page);
}

async function addBook(page, format, fields) {
  await startAdding(page, format);
  await fillBook(page, fields);
  await saveDetail(page);
}

async function arrange(page, format) {
  await showFormat(page, format);
  const toggle = lane(page, format).getByRole('button', { name: `Arrange ${format}`, exact: true });
  if (await toggle.isVisible()) await toggle.click();
  await expect(lane(page, format).getByRole('button', { name: `Done arranging ${format}`, exact: true })).toBeVisible();
  return lane(page, format);
}

module.exports = { settle, lane, detail, showFormat, openBook, startAdding, fillBook, saveDetail, addBook, arrange };
