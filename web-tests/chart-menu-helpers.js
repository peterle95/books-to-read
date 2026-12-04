async function openChartPanel(page, view) {
  const toggle = page.getByRole('button', { name: 'Chart menu', exact: true });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  if (await page.locator('#chart-menu-tool').isVisible()) await page.getByRole('button', { name: 'Back to chart menu' }).click();
  if (view !== 'view') await page.locator(`[data-chart-view="${view}"]`).click();
}

module.exports = { openChartPanel };
