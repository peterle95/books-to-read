# Browser parity fixtures

The inputs and reference results here are synthetic. They were captured offline
from `reading_plan.py` using the browser tests' desktop scripts at
`a25f4879abf7a1fd0d1ce73012fa4a77d598031e`, before those scripts were removed.

- `synthetic-bundles.json` preserves the bundle payloads, including deliberately
  reversed, mismatched and implicit progress. `fixture-bundle.js` builds the
  manifests from the exact bytes it writes. Inputs that used the current date
  were captured for `2026-11-25`; the corresponding browser tests fix the clock
  to that date.
- `desktop-oracles.json` contains the reference results for quarter rollover,
  dates, reading-day counts, baseline schedules and deadline overrides. Keep
  these expectations independent of the PWA implementation.
- `page-zero.csv` and `transfer.csv` are desktop exports used to exercise CSV
  interoperability.

The browser suite does not regenerate these fixtures or invoke the desktop model.
