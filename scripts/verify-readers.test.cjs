const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, existsSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { runChecks } = require('./verify-readers.cjs');

test('a failed check stops verification and preserves its exit status', () => {
  const directory = mkdtempSync(join(tmpdir(), 'verify-readers-'));
  const marker = join(directory, 'must-not-exist');
  try {
    const checks = [
      { args: ['-e', 'process.exit(7)'] },
      { args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '')`] },
    ];
    assert.equal(runChecks(checks), 7);
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('launch errors and terminated children fail closed', () => {
  assert.equal(runChecks([{ command: 'nonexistent-readers-verification-command' }]), 1);
  assert.equal(runChecks([{ args: ['-e', 'process.kill(process.pid, "SIGTERM")'] }]), 1);
});

test('successful checks complete', () => {
  assert.equal(runChecks([{ args: ['-e', 'process.exit(0)'] }]), 0);
});
