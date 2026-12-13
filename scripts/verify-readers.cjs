// Local synthetic checks only. No deployment, database URL or credentials.
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const root = join(__dirname, '..');

function runChecks(checks) {
  for (const { command = process.execPath, args = [], env = {} } of checks) {
    console.log(`\n> ${command} ${args.join(' ')}`);
    const result = spawnSync(command, args, {
      cwd: root, env: { ...process.env, ...env }, stdio: 'inherit',
    });
    if (result.error || result.signal || result.status !== 0) {
      console.error(`Verification stopped: ${result.error?.message || result.signal || `exit ${result.status}`}`);
      return result.status || 1;
    }
  }
  return 0;
}

if (require.main === module) {
  const sql = name => ({ args: [`supabase/test-${name}.cjs`], env: { TEST_READER_OWNERSHIP: '' } });
  const checks = [
    { args: ['--test', 'scripts/verify-readers.test.cjs'] },
    sql('plan-history'),
    sql('retained-sessions'),
    { ...sql('retained-sessions'), env: { TEST_READER_OWNERSHIP: '1' } },
    sql('reader-ownership'),
    sql('original-reader'),
    sql('partner-viewing'),
    { args: [require.resolve('@playwright/test/cli'), 'test', '--workers=1', '--retries=0', '--reporter=line'] },
    { args: ['scripts/check-web.cjs'] },
  ];
  const status = runChecks(checks);
  if (!status) console.log('\nLocal checks passed. Hosted/device/restore/human acceptance remains unverified.');
  process.exitCode = status;
}

module.exports = { runChecks };
