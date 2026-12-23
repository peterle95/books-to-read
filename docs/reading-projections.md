# Reading projections

Charts, Overview deadline risk and Timeline use the same natural reading
projection. It estimates behavior, not a reading commitment. It never writes
baseline schedules, current required pace, rest days, or bundle data. In the
chart legend, Actual, Target, Read / required and Projection start on; What if
and Original plan start off. Projection controls both the line and range shading.
Today is a fixed marker.

## Forecast categories and observations

Physical books, digital books and audiobooks have **separate capacity histories**.
Physical/digital amounts are pages; audiobook amounts are seconds. Categories
never lend capacity to one another. A new book inherits its category's history,
not the pace of another category or a required target.

- Use normalized per-session `pages_read` / `time_listened_seconds`, not cumulative
  positions as daily amounts. Sum surviving sessions by category and calendar day.
- Use `forecastReadingSessions(bundle)` when retained history is available. This
  includes completed books and books removed from the current plan. Otherwise use
  the current bundle's book sessions. Deleted/erased data remains excluded.
- The first observed day establishes a baseline. Observe completed days **after**
  that day, limited to the last **90 calendar days**, ending yesterday.
- A day without reading contributes zero. Exclude historical rest days without
  reading; actual reading on a rest day still counts.
- Today's unfinished amount is not a daily observation. Current book progress
  (including today's reading and carry-forward progress) anchors the forecast.
  Future-dated sessions affect neither observations nor the anchor.
- Require at least **7 completed observation days and positive progress** to
  predict. With fewer than 30 observation days, show **Limited history**. There
  is no cross-category fallback.

The observed reading pace is:

```text
age(day)       = yesterday − day
weight(day)    = ½ ^ (age(day) / 30)
observed pace  = Σ(weight × category daily amount) / Σ(weight)
```

Thus a day 30 days older has half the weight. Zero days remain in the denominator
and in the sampling distribution. The observed pace is descriptive; the median
finish is derived from simulations, not simply remaining work / mean pace.

## Shared capacity and simulated paths

Use **201 paths**, with a fixed xorshift32 PRNG seed (`0x6d2b79f5`). On each
future reading day, each path samples one observed category daily amount with
probability proportional to its recency weight. This includes zero amounts.
Identical inputs produce identical results; rerendering does not reroll dates.

Each category reads books sequentially in plan order. When a path reaches an
active simultaneous group, the unfinished members split its capacity equally,
even if they haven't started yet. As each book finishes, the freed capacity goes
to the remaining members immediately, so members can finish on different days.
After the last member finishes, any capacity left that day goes to the next
stream. Deadline/start overrides detach members from active groups in the
existing scheduling model. The group's baseline schedule is unchanged.

Start future work **tomorrow**, or the plan start if later. Future rest days
contribute no work. The baseline's planned finish is not a cap: the forecast may
continue after the plan end. Stop at **ten calendar years after today**, clamping
February 29 to February 28 where necessary, and never go beyond **9999-12-31**.

## Quantiles, chart curves and finish dates

- The estimated finish is the median sampled finish; the finish range is
  **P10–P90**. Unfinished paths are treated as beyond the calculation horizon,
  not discarded or assigned a fabricated finish.
- Daily projection/shading are the median/P10/P90 cumulative progress from
  those **same paths**. Capacity allocation is monotone, so daily capacity
  quantiles can be retained instead of a separate path matrix per book.
- With 201 paths use sorted indices 20, 100 and 180. The upper progress
  curve reaches completion on the P10 finish; the median reaches completion
  on the median finish; the lower reaches completion on the P90 finish.
- Clamp progress between the current anchor and total work. Display whole
  units without showing completion before the underlying paths reach it.
  Future rest days produce flat segments.
- Extend the chart through the predicted latest finish, beyond the plan when
  necessary. If a supported forecast cannot finish within the horizon, label
  that limit explicitly. Insufficient history does not create a ten-year curve.
- Finished books have no future uncertainty and retain today's completed state.
  Dates outside the current year include their year.

The Projection details panel shows the finish outcome, category observed pace, formula, window,
recency rule, simulations/range, and history limitation. Unknown finishes are
**unknown**, never “never” or a guarantee.

## Metrics and hypothetical overrides

Overview's deadline callout uses the natural forecast, not an assurance that
the baseline finishes on time. Its required-pace figures remain separate,
explicitly labeled schedule requirements. Timeline keeps baseline schedule bars
and lists baseline deadlines alongside predicted finishes and P10–P90 ranges.
A thin purple range and median marker sit below each baseline bar; its date axis
extends for finite forecast finishes.

Forecast's Date ledger compares book start and finish dates at two
**constant paces**: the observed format pace and the hypothetical pace entered
for that format (whole pages or minutes per reading day). These dates can differ
from the sampled Projection. With insufficient history the observed comparison
is unknown, but a hypothetical pace can still be tried. Both use the same
plan-order streams and rest days as the sampled model. At the observed pace,
unfinished group members split capacity equally and share any freed capacity
when a member finishes. At a hypothetical pace, members split capacity by
remaining work and finish together. Leftover capacity can start the next stream
on the same day; zero trial pace pauses unfinished work. Recorded starts and
finishes stay fixed when available.

The first hypothetical edit shows **What if** on charts for unfinished books
in that format. The line uses the same flat queue as the ledger, without
replacing the sampled Projection. Hiding What if does not clear the experiment
or make later edits show it again. **Back to my pace** clears only the selected
format. Experiments are in memory; partner viewing keeps pace editing read-only.

## Limits

Daily sampling assumes independent days and stable enough habits. It does not
model weekday patterns, correlated bursts, vacations not recorded as rest days,
or uncertainty about a future habit change. Coverage is not calibrated or
guaranteed. Constant observed amounts yield a collapsed range; that is not a
promise of constant future behavior. A small or unrepresentative sample may
produce misleadingly narrow ranges.

Only available saved rest days can be excluded; older ranges removed at rollover
cannot be reconstructed. Missing logs cannot be distinguished from no reading.
Retained history availability depends on the existing history/sync privacy rules.

## Daily reading and current required pace

The chart's daily strip is **not** the behavioral projection:

- Before today: sum recorded daily reading, including reading on rest days and
  after the deadline.
- Today: remaining work / reading days through the deadline, rounded up.
- After today: hold today's remaining work fixed and divide by reading days
  still left, assuming no further progress. This rises as the deadline approaches.
- Required pace is zero on rest days and stops at the deadline, not at predicted
  completion. This cutoff does not apply to past reading.

The separate Pages/day (or Time/day) strip is capped near historical reading and
twice today's need, with a round-number tick ladder. Expansion reveals the full
daily scale. Forecast extension never changes baseline or required-pace values.

## Checks

`web-tests/projection.spec.js` covers weights, observation thresholds, zero/rest
days, category isolation, retained/fallback data, future anchors, shared capacity,
determinism, progress/finish quantile consistency, UI agreement and storage
immutability. `early-projection-parity.spec.js` and `chart-date-boundary.spec.js`
cover calendar boundaries. Metrics and chart presentation specs retain
interaction, accessibility and layout checks. Run with `npx playwright test`.
