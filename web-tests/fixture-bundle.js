const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bundles = require('./fixtures/synthetic-bundles.json');

const dataNames = ['plan.json', 'books.json', 'sessions.json'];
const bundleNames = [...dataNames, 'manifest.json'];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fixtureToday = '2026-11-25';

function fixtureBundle(name) {
  const { plan, books, sessions, revision = 1 } = bundles[name];
  // Keep the spaced JSON tokens used by the lexical integer tests.
  const files = Object.fromEntries([plan, books, sessions].map((data, i) =>
    [dataNames[i], Buffer.from(JSON.stringify(data, null, 2) + '\n')]));
  files['manifest.json'] = Buffer.from(JSON.stringify({
    schema_version: 2, revision, last_modified: `${fixtureToday}T12:00:00+00:00`, modified_by: 'desktop',
    files: Object.fromEntries(dataNames.map((file) => [file, sha256(files[file])])),
  }, null, 2) + '\n');
  return files;
}

function fixtureSnapshot(name) {
  return { lineage: randomUUID(), ...Object.fromEntries(
    Object.entries(fixtureBundle(name)).map(([file, bytes]) => [file, bytes.toString('base64')])) };
}

function writeFixtureBundle(name, directory) {
  fs.mkdirSync(directory, { recursive: true });
  for (const [file, bytes] of Object.entries(fixtureBundle(name))) {
    fs.writeFileSync(path.join(directory, file), bytes);
  }
}

const setFixtureTime = (page) => page.clock.setFixedTime(new Date(`${fixtureToday}T12:00:00`));

module.exports = { bundleNames, sha256, fixtureBundle, fixtureSnapshot, writeFixtureBundle, setFixtureTime };
