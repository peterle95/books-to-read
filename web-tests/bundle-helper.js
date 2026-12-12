const { expect } = require('@playwright/test');

async function confirmBundleImport(page, accept = true) {
  const button = page.getByRole('button', { name: 'Import bundle', exact: true });
  const choice = page.getByRole('dialog', { name: 'Import older backup' });
  let confirmed = false;
  const confirm = (dialog) => {
    confirmed = true;
    return accept ? dialog.accept() : dialog.dismiss();
  };
  page.once('dialog', confirm);
  try {
    await button.click();
    await expect.poll(async () => confirmed || await choice.isVisible(), {
      message: 'Import should ask for confirmation',
    }).toBe(true);
    if (!confirmed) await choice.getByRole('button', { name: accept ? 'Restore selected plan' : 'Cancel', exact: true }).click();
    // The JSON source status may already be "loaded" before a replacement starts.
    await expect(button).toBeEnabled();
    await expect(page.getByTestId('bundle-status')).toBeEmpty();
  } finally { page.off('dialog', confirm); }
}

module.exports = { confirmBundleImport };
