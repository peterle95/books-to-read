const { expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleNames, sha256 } = require('./fixture-bundle');
// Load the browser script in isolation to reuse its vendored fflate decoder.
const context = { window: {}, TextDecoder };
const script = require.resolve('../web/bundle-export');
runInNewContext(fs.readFileSync(script, 'utf8'), context, { filename: script });
const { unzipSync } = context.fflate;

function readBackup(archive) {
  const entries = [];
  const files = unzipSync(fs.readFileSync(archive), {
    filter: ({ name }) => {
      entries.push(name);
      return bundleNames.includes(name);
    },
  });
  expect(entries.sort()).toEqual([...bundleNames].sort());
  const { files: hashes } = JSON.parse(Buffer.from(files['manifest.json']));
  for (const [name, bytes] of Object.entries(files)) {
    if (name !== 'manifest.json') expect(sha256(bytes), name).toBe(hashes[name]);
  }
  return files;
}

function extractBackup(archive, directory) {
  const files = readBackup(archive);
  fs.mkdirSync(directory, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(directory, name), bytes);
  return files;
}

module.exports = { readBackup, extractBackup };
