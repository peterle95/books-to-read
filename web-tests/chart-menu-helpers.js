async function openChartPanel(page, view) {
  const toggle = page.getByRole('button', { name: 'Chart menu', exact: true });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  if (await page.locator('#chart-menu-tool').isVisible()) await page.getByRole('button', { name: 'Back to chart menu' }).click();
  if (view !== 'view') await page.locator(`[data-chart-view="${view}"]`).click();
}

// The Book panel lists every eligible book grouped by section; picking one closes the menu.
const chartBookOption = (page, section, title) => page.locator('#chart-book-control')
  .getByRole('group', { name: section, exact: true }).getByRole('button', { name: title, exact: true });

async function chooseChartBook(page, section, title) {
  await openChartPanel(page, 'book');
  await chartBookOption(page, section, title).click();
}

async function toggleChartAll(page) {
  await openChartPanel(page, 'book');
  await page.locator('#charts-all').click();
}

// Flattened "Section - N. Title" labels, plus the selected one, as the panel shows them.
const chartBookEntries = (page) => page.locator('#chart-book-control').evaluate((list) => {
  const entries = [];
  let current = null;
  for (const group of list.querySelectorAll('.chart-book-group')) {
    for (const button of group.querySelectorAll('button')) {
      const entry = `${group.querySelector('h4').textContent} - ${button.textContent}`;
      entries.push(entry);
      if (button.getAttribute('aria-current') === 'true') current = entry;
    }
  }
  return { entries, current };
});

module.exports = { openChartPanel, chartBookOption, chooseChartBook, toggleChartAll, chartBookEntries };
