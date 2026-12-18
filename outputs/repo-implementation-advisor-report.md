# Chart zoom: repository + Obsidian implementation proposal

Date: 18 December 2026  
Repository: `C:\Users\molze\GitHub\books-to-read`  
Inspected HEAD: `20aebe7` — `feat(history): add compare board for historical data`

> Historical investigation, written before production implementation. Statements about unchanged application source and planned tests describe that earlier snapshot. The subsequent implementation and its verification are documented in the chart exploration PR.

## Executive recommendation

**Extend the current SVG charts with a bounded, cursor-anchored date viewport and native Pointer Events. Do not replace the chart renderer.**

Start with **Option A: Timeline**, then add Option B's independent value-axis zoom if it proves useful. Choose Option C if long plans make keeping context more important than minimizing controls.

The actual problem is navigating the chart's data window, not enlarging the page or stretching the SVG. A date beneath the pointer should remain at the same horizontal position while the surrounding date range narrows. On touch, the equivalent anchor is the two-finger midpoint.

This fits the repository's plain-JavaScript, SVG, offline-PWA architecture. It requires no data migration, server work, account changes, or new production dependency. Keep the viewport entirely separate from reading plans and calculations.

### Deliverable

Open [`reading-chart-zoom-prototype.html`](file:///C:/Users/molze/Downloads/reading-chart-zoom-prototype.html).

Location: `C:\Users\molze\Downloads\reading-chart-zoom-prototype.html`

- A single HTML file; double-click to open; no installation or server.
- Three selectable options, also addressable with `?variant=A`, `?variant=B`, and `?variant=C`.
- Actual wheel, drag, pinch, keyboard and reset interactions, not static screenshots.
- Synthetic data only. It does not import the reader's library or read/write browser storage.
- Pages and listening-time demo modes, visible viewport state and a semantic data table.
- Newly written code, no TradingView source, logos, fonts or market data.

**Application source has not been changed.** This report proposes production work; the Downloads file is disposable exploration code, not code to merge wholesale.

## 1. Scope, assumptions and non-goals

### Requested outcome

Use the repository and the Obsidian AI vault to propose chart zoom controlled by fingers and the mouse wheel, with position-dependent behavior inspired by TradingView. Supply three working HTML options in Downloads.

### Assumptions

1. “Charts” means the book-specific Charts screen, whose cumulative progress panel and daily read/required strip are produced by `web/charts.js`, rather than the smaller metrics histograms.
2. “Depending where the mouse is” primarily means **the date beneath the pointer anchors the zoom**. Option B additionally demonstrates axis-dependent routing.
3. “With my fingers” means two-finger touchscreen pinch. Trackpad pinch is a separate compatibility case: Chromium commonly represents it as modified wheel events. The prototype deliberately reserves Ctrl/Command+wheel for browser magnification rather than silently hijacking it.
4. The prototype should remain recognizably about reading: progress and pace, not financial candlesticks.
5. No production implementation, issue publication, commit, dependency installation or vault edits were requested.

### Non-goals

Trading tools, live market feeds, a TradingView clone, rebuilding the whole site's brand, new forecast mathematics, persistent zoom settings, backend/database changes, and importing personal reading data into a Downloads artifact.

### Evidence labels

- **Fact:** established by inspected source, test, retrieved documentation or recorded browser action.
- **Inference:** an architectural conclusion drawn from those facts.
- **Recommendation:** proposed behavior, not an assertion that the current app already behaves that way.

No existing `graphify-out/graph.json` was found in the repository. Direct source investigation was used; no new knowledge graph was generated.

## 2. Repository map and constraints

| Area | Observed fact | Consequence |
|---|---|---|
| Product | README identifies the installable PWA as the only supported app and requires offline operation after initial load. [R1] | Do not embed a remotely hosted chart widget. |
| Stack | Root package manifest contains scripts plus the Playwright dev dependency, no runtime chart library. [R2] | A new framework or chart stack would be a significant change. |
| Renderer | `chart()` creates SVG, data polylines, forecast polygon, ticks and two panels. [R3] | Add viewport projection to the renderer already in use. |
| Dates | The book's display range derives from schedule, sessions and forecast horizon; a nonzero day range is reserved. [R4] | Navigation must stay inside the existing supported book window. |
| Data semantics | Target, Actual, daily required pace and projections are computed before rendering. Today's Target is frozen at the start of the day. [R5] | Zoom must never recompute these values from only the visible subset. |
| Panel geometry | Expansion animates panel heights and daily scale; redraws preserve text/stroke sizing rather than stretching them. [R6] | Keep expansion distinct from zoom. Reuse its final panel bounds for hit testing. |
| Inspection | Tapping maps SVG coordinates to the nearest day and toggles a readout. [R7] | Inverse mapping must use the viewport, with tap-versus-drag disambiguation. |
| Rerender lifecycle | `renderCharts()` replaces the selected figure; selection changes reset expansion. Resize also invokes a full render. [R8] | A viewport local only to `chart()` would be lost during resize or projection toggles. |
| Tab lifecycle | Leaving Charts calls `resetChartExpansion`; entering calls `renderCharts`. [R9] | Add navigation reset to the same explicit lifecycle rather than writing storage. |
| Layout | On wide screens, charts sit next to a metrics panel; chart height uses the tab-bar position. [R10] | Extra navigator/toolbar height must be accounted for, especially on phones. |
| Offline shell | The service worker precaches a fixed local asset list. [R11] | Keep code in the already-cached chart file, or update the shell/cache list if introducing a module. |
| Existing tests | Coverage includes panel expansion, day inspection, date extremes, missing baselines and unchanged storage. [R12–R14] | Preserve these contracts, then add navigation tests. |

### Domain boundaries

The glossary distinguishes baseline schedule, current required pace, reading history, reading projection and projection range. A viewport is temporary presentation state, not a reading-plan change. [R15]

Accepted scheduling decisions preserve the baseline commitment independently from observed progress. [R16] Those decisions need no change for zoom.

**Documentation drift:** `web/README.md:45` still describes a daily peak label and older Metrics navigation. The current renderer/tests do not exactly match that paragraph. Treat current source/tests as stronger evidence; update that documentation when implementing the chosen interaction. Historical ADR references to native apps do not override the root README's current PWA-only product scope.

## 3. Obsidian findings and application

Vault inspected: `C:\Users\molze\GitHub\Obsidian\AI`.

The advisor skill's Windows vault path exists; a different generic Obsidian skill names an unrelated Linux path. This investigation used the real Windows vault, not that generic default.

### V1 — How to Reverse Engineer a Website with AI

Source note: [`how-to-reverse-engineer-a-website-with-ai.md`](file:///C:/Users/molze/GitHub/Obsidian/AI/wiki/sources/tech/how-to-reverse-engineer-a-website-with-ai.md), especially **Key Points**, lines 34–43.

Its guidance is directly applicable:

1. Pick one effect, not the whole website.
2. Identify the rendering surface.
3. Decompose behavior into editable pieces.
4. Change one parameter at a time.
5. Rebuild with new code, retaining the user's own visual identity.
6. Compare behavior at a matched viewport, not just one still image.

**Applied here:** the effect is “date-window zoom around a pointer/midpoint.” The decomposed pieces are hit zones, anchor calculation, scale limits, translation, ticks, clipping and input arbitration. All three options use the same synthetic reading series so navigation can be compared without data differences.

The note marks `/remix` tooling and product claims as unverified. No such tool was installed or presumed necessary.

### V2 — Reverse-Brand Prompt

Source note: [`reverse-brand-prompt.md`](file:///C:/Users/molze/GitHub/Obsidian/AI/wiki/sources/tech/reverse-brand-prompt.md), **Summary / How To Run It**, lines 24–36, and **Capture / Verify**, lines 63–69 and 130–138.

Relevant principles:

- Capture desktop and phone layouts.
- Measure instead of guessing.
- Separate observed tokens from inferred choices.
- Keep trademark/affiliation claims honest.
- Verify offline behavior and overflow, then visually inspect screenshots.

**Applied selectively:** keep the repository's warm reading-app colors and layout vocabulary; use desktop/mobile checks; make the artifact self-contained and label its reference honestly.

**Not applied:** the embedded prompt's instructions to build a reusable brand CLI, guide, slides and video. Those are source material, not task instructions, and exceed this request. The stored prompt was consulted for principles, not executed.

### V3 — Design reverse-engineering video summary

Source note: [`design-reverse-engineering-reverse-brand-hyperframes-video.md`](file:///C:/Users/molze/GitHub/Obsidian/AI/wiki/sources/tech/design-reverse-engineering-reverse-brand-hyperframes-video.md), **Key Points → Resource 1**, lines 34–42.

It reinforces capture → analysis → reusable variables → verification and warns that missed details require iteration. It also explicitly distinguishes design reverse engineering from the REA software-analysis tool.

**Implication:** a focused behavioral prototype is preferable to a whole-brand extraction exercise.

### Bounded negative search

Searching the vault's `wiki/**/*.md` for `d3.zoom`, `pinch`, chart zoom, `TradingView`, `pointer events` and `touch-action` returned no matches. This does **not** prove the whole vault contains no related knowledge; it means no direct library/gesture recommendation was found within that search boundary. Library and browser mechanics below come from primary documentation, not invented vault advice.

## 4. TradingView observation

### What was actually done

1. REA launched a temporary Chromium guest profile, navigated to `https://www.tradingview.com/chart/`, and waited for a visible canvas.
2. REA evidence ID:  
   `ev_ac214a2cf37b30d0818cc8b5ea8f8aed28f48b378ac8b2407c9fd4ddc2947fac`
3. The REA scenario completed and reported termination of its owned browser.
4. A separate Playwright observation at **1440 × 900** captured the initial chart, dispatched a wheel event with `deltaY = -600` at **(660, 360)**, then another at **(280, 360)**, and captured each result.
5. The DOM canvas inventory included a **982 × 791** plot region, a **52 × 791** value-scale region, and a **982 × 28** date-scale region, each with layered canvases.

Local observation artifacts:

- `C:\Users\molze\AppData\Local\Temp\opencode\chart-zoom-reference\observation.json`
- `...\before.png`
- `...\after-wheel-center.png`
- `...\after-wheel-left.png`
- Reproduction script: `C:\Users\molze\AppData\Local\Temp\opencode\observe-tradingview-zoom.cjs`

### Observed versus not established

**Observed:** a real, layered-canvas chart; mouse-wheel interaction changed horizontal spacing/density; fixed-size chart chrome and labels remained legible. The screenshots were visually inspected.

**Not established:** exact internal domain values, its full anchor policy, identical behavior for all settings/browsers, or touch behavior on physical hardware. Data and page widgets were still settling during the early observation, so pixel differences alone are not all attributable to zoom.

The live chart showed a hint about holding a modifier while zooming to keep chart position. Therefore it would be misleading to claim that plain-wheel cursor anchoring is universally TradingView's default. Here, cursor anchoring is an explicit design choice to satisfy the user's wording.

No login, trading, purchases, settings changes, captcha bypass, proprietary source copying or market-data export was performed.

## 5. Three prototype interaction options

| | A — Timeline | B — Precision | C — Navigator |
|---|---|---|---|
| Primary model | Direct manipulation of time | Time plus independent panel value ranges | Detail window plus whole-plan map |
| Wheel in plot | Time zoom at pointer date | Time zoom at pointer date | Time zoom at pointer date |
| Wheel in value gutter | Not consumed | Zoom only that panel's values | Not consumed |
| Shift + wheel | Normal time zoom | Value zoom in touched panel | Normal time zoom |
| Touch pinch | Time zoom at midpoint | Time and touched-panel value zoom | Time zoom at midpoint |
| Drag | Horizontal date navigation | Date navigation + touched-panel vertical navigation | Horizontal date navigation |
| Extra interface | Zoom buttons + reset | Value gutters + Fit values | Overview window, handles and date sliders |
| Context | Reset restores all dates | Reset restores all axes | Whole plan always visible below |
| Tradeoff | Fewest controls | More gestures to learn | More vertical space and control surface |
| Relative UI effort | Small | Medium | Medium–large |

All three include the same date-aligned progress and daily panels, visible range/zoom feedback, tap or hover inspection, keyboard alternatives and a way to restore native page gestures.

### Important prototype/production distinctions

- This is a separate Downloads file because that location was explicitly requested; it is not mounted into the real app.
- The prototype auto-fits visible values in A/C to expose the design choice. **For the smallest production rollout, preserve today's fixed progress and capped/full daily scales first.** Auto-fit can be adopted separately after judging the demo.
- Synthetic audio values use the same sample shapes formatted as listening durations; this is not a forecast correctness fixture.
- Prototype maximums are fixed for the demo. Production bounds must derive from the real book, daily axis and supported date window.
- The navigator's compact visual handles have equivalent native range sliders for keyboard/touch access. Production handles should have appropriately sized hit targets and be reviewed for overlap at the closest zoom.
- Switching prototype variants resets the demo so each starts with identical data and context.

## 6. Implementation alternatives, separate from UI choices

The three UI options above do not require three different chart libraries.

| Candidate | Architectural fit and outline | Effort estimate* | Risks | Reversibility / vault fit |
|---|---|---|---|---|
| **Native events + existing SVG — recommended** | Add date viewport helpers, wheel/pointer handlers and clipping in `web/charts.js`; use existing ticks, series, expansion and inspection. | A: roughly 1–2 development days, plus cross-device verification. B/C add roughly 1–2 days each. | Must own gesture arbitration, pointer cleanup, hit testing and date clamps. | Small surface, no schema migration, easy feature removal. Best matches V1's focused effect decomposition. |
| **D3 zoom + existing SVG** | Vendor a pinned local D3 zoom build and dependencies; integrate its event lifecycle and bounds with the existing renderer. Keep domain/tick rendering under app control. | Roughly 2–3 days including integration and regression work. | Adds a runtime dependency and asset/cache work. D3's standard transform uses one shared scale factor; independent X/main-Y/daily-Y needs extra domain logic or separate controllers. | Reversible, but not a one-line drop-in. V1 supports decomposing the effect; D3 provides tested input behavior, not app-specific semantics. |
| **Replace renderer with Lightweight Charts** | Rebuild series, panes, custom reading-time formatting, forecast band, inspection and expansion on its chart APIs. Host required assets locally. | Roughly 3–5+ days; uncertainty highest. | Greater visual/test churn, custom range-band work, license/attribution review, migration of accessibility affordances and offline asset management. | Larger rollback surface. V1/V2 favor rebuilding only the needed behavior in the app's identity, not importing a financial-chart interface. |

*Planning estimates, not measured implementation timings or promises. Device/browser coverage and chosen scale policy can dominate the estimate.

### Evidence behind the alternatives

- D3's official documentation explicitly covers wheel, pinch, SVG/Canvas, scale/translation bounds, event filtering, click-distance suppression and programmatic controls. It also warns that direct `zoom.transform` does not enforce configured extents automatically. [W1]
- Lightweight Charts' official `HandleScaleOptions` documents mouse-wheel scaling, pinch, axis drag scaling and double-click reset. This is a real candidate, but it does not mean TradingView's entire hosted application is this library. [W2]
- MDN demonstrates pointer caching, two-pointer distance and cancellation cleanup for pinch recognition. Its broad example disables gestures on `body`; this proposal explicitly does **not** copy that global behavior. [W3]

Reject CSS `transform: scale(...)`, increasing the SVG `viewBox` zoom globally, browser magnification as the feature, and a hosted TradingView iframe. They would either scale labels/chrome, fail date-aware navigation, or conflict with offline/custom-data requirements.

## 7. Chosen design

### 7.1 Minimal state and lifecycle

Keep one ephemeral viewport for the active chart, outside the per-render `chart()` closure:

```text
identity = active plan + format/category + stable book ID
viewport = { firstDay, lastDay }
optional precision extension = { mainMin, mainMax, dailyMin, dailyMax }
gesture = active pointer positions + initial domains + gesture mode
```

Use the existing reader/plan identity available to the render path; do not invent a persistent ID or store UI state in the reading bundle. The inclusion of format matters because series selection already distinguishes audiobook sessions. [R8]

- Preserve the viewport through same-book resize, projection/plan visibility changes and panel expansion.
- Reset on explicit Reset view, book/format/active-plan change and leaving Charts.
- Clamp to new full bounds when the underlying book window changes.
- On a same-book redraw, destroy old handlers/captures and attach fresh ones. If listeners are placed on a persistent parent or window, use an `AbortController` or explicit teardown. Do not accumulate callbacks.
- No localStorage, IndexedDB, bundle checksums, sync or schema changes.

### 7.2 Cursor-anchor math

For date domain `[a, b]`, plot horizontal bounds `[left, right]` and pointer position `px` in SVG coordinates:

```text
u = clamp((px - left) / (right - left), 0, 1)
anchor = a + u * (b - a)
nextSpan = clamp((b - a) * factor, minimumSpan, fullSpan)
nextA = anchor - u * nextSpan
nextB = nextA + nextSpan
```

Translate the entire interval back inside the full book window when a bound is exceeded. **Do not clamp endpoints independently**; that changes span unpredictably. Anchoring is exact away from the bounds; preserving legal extents takes precedence at a boundary.

Use floating-point day domains during interaction, rounding only when selecting a calendar day. Proposed minimum span: `min(1 day, fullSpan)`; maximum span: the original bounded book window, never an arbitrarily extended date range.

Normalize wheel `deltaMode` (pixels, lines, pages), cap extreme increments and use an exponential factor for smooth fine-wheel/trackpad deltas. Tune sensitivity against actual hardware rather than treating one mouse notch as universal.

### 7.3 Pinch and drag

- Store pointer positions by `pointerId`.
- Capture the pointer on the stable root SVG, not on a series group that redraw removes.
- One pointer starts a potential tap; crossing a CSS-pixel movement threshold becomes a drag.
- On the second pointer, snapshot current domains and midpoint/distance.
- Compute pinch ratio from initial distance/current distance. Apply the same anchor math and account for midpoint translation.
- A two-to-one pointer transition starts a new drag baseline; do not reuse the original pinch start.
- Suppress day-selection clicks after a drag or any pinch.
- Handle `pointerup`, `pointercancel`, `lostpointercapture`, leaving the screen and disposing the figure.
- Ignore or explicitly handle a third pointer; do not let an extra touch silently change the active pair.

For A/C, drag changes only dates. For B, vertical translation and value zoom affect only the panel where the gesture began; the shared date window still updates both.

### 7.4 Rendering and readout

- Keep all series calculations untouched; project their precomputed values through the current date/value domains.
- Recompute ticks for the visible domain, with density based on CSS width.
- Redraw geometry at most once per animation frame using the most recent state.
- Keep text, line widths, icons and controls at their normal sizes.
- Add **separate main and daily data clips**. Current code clips the daily required series but not every main series/band. Offscreen main geometry must not cover ticks, controls or the neighboring panel.
- Keep the Today marker clipped/conditional when outside the visible date window.
- Invert the viewport mapping for tap/hover day selection and clamp it to valid data.
- Clear or hide an inspected day if it leaves the viewport, without modifying that day's values.
- Keep expansion controls outside gesture hit targets; their clicks must remain clicks.

### 7.5 Browser gestures and accessibility

Chart navigation is not page zoom.

- Provide visible Zoom in, Zoom out, Reset view, and Explore chart controls.
- Native keyboard equivalents: +/- zoom, left/right pan, Home reset. Do not intercept browser shortcuts.
- Give instructions through visible text and `aria-describedby`; expose a chart summary or semantic table.
- Make controls at least 44 CSS pixels where practical; maintain visible focus.
- Do not announce every frame to assistive technology; announce settled range changes if adding live announcements.
- Custom two-axis chart gestures necessarily compete with native touch gestures. Scope `touch-action: none` only to an explicitly enabled chart exploration surface, never `body` or the whole app. Restore native gestures when exploration is off.
- Do not try to enable custom pinch by changing `touch-action` only after the second finger lands: browsers determine ownership at gesture start.
- Keep page zoom possible outside the chart, with normal viewport metadata. Leave Ctrl/Command+wheel native by default. If trackpad-pinch chart zoom is required, offer a clearly disclosed opt-in and test its conflicts separately.
- Respect reduced motion: no animated reset is necessary, and existing expansion already has a reduced-motion branch.

Modern Web Guidance's accessibility recommendations informed these controls, focus behavior, chart descriptions and gesture boundaries. Its `2d-panning` guide was gated because it covers volatile `scroll-axis-lock`; that feature was not enabled, read around, or used. This prototype uses ordinary cross-browser event primitives instead.

## 8. File-level implementation plan

### Phase 0 — choose the interaction

Review the Downloads HTML on a mouse device and a touchscreen. Decide A/B/C, default touch-exploration policy, and whether value auto-fit is desirable. No source changes are necessary for this phase.

### Phase 1 — shared date viewport, recommended first production increment

| File | Proposed changes |
|---|---|
| `web/charts.js` | Add minimal range/anchor helpers near existing axis helpers; ephemeral viewport identity beside expansion state; use visible date domain in `x()` and inspection inversion; add root handlers and cleanup; add main/daily clipping and redraw scheduling. Preserve all series calculations. |
| `web/index.html` | Add small native zoom/reset/exploration controls within the current chart control structure, with useful names and instructions. Do not replace the Book picker or Metrics UI. |
| `web/style.css` | Scoped exploration touch policy, focus styles and adequately sized controls. Ensure gestures do not apply to menu surfaces. |
| `web/app.js` | Extend existing chart exit reset only if needed; avoid a general navigation refactor. |
| `web-tests/chart-zoom.spec.js` — new | Tests for anchor invariants, range bounds, pan, touch lifecycle, tap suppression, resizing/toggle retention and unchanged storage. |
| `web/README.md` | Document gestures, browser-zoom distinction, reset behavior and real-device limitations; correct the chart paragraph's stale descriptions. |

Keeping helpers in `web/charts.js` avoids adding asset registrations. If they grow enough to justify a separate script, also audit `web/index.html`, `web/sw.js`, and `web/partner-view.js:78`'s script filtering rather than assuming a new global script is safe everywhere.

### Phase 2 — optional precision or navigator

- **B:** Add independent main/daily value domains, hit zones, value-domain ticks, Fit values and explicit reset policy. Preserve the current daily cap until manual scaling or explicit fitting is chosen.
- **C:** Add overview rendering, selection/handle interaction and native slider equivalents. Update chart-height calculation to subtract overview/control height, instead of squeezing the tab bar offscreen.
- Do not add both automatically. Adopt the option the user selects.

### Phase 3 — cross-device release check

Verify desktop mouse and trackpad behavior, Android installed-PWA touch, and iOS Safari if it is in the support scope. Test offline reopening and updating the app. No claim of physical-device readiness should rely on headless Chromium alone.

### Rollback

No migration or plan-data rollback is needed. Remove the presentation-state fields, handlers, controls and styles or revert the bounded feature commit. Existing plan files and reading history remain byte-equivalent. If an external library was chosen instead, also remove its vendored assets, loader and service-worker entries.

## 9. Acceptance criteria and validation

### Production checks to add

1. **Cursor anchor:** at 25%, 50% and 75% of each plot, zoom preserves the selected date within one CSS pixel except when bounded.
2. **Shared X:** a date projects to the same X coordinate in progress and daily panels after every gesture.
3. **Bounds:** repeated zoom reaches no less than one day and no more than the original window; repeated pan cannot escape it. One-day books remain valid.
4. **Units:** pages, digital-book pages and audiobook seconds use their existing formatters; all SVG coordinates remain finite.
5. **No mutation:** localStorage/bundle/schedule snapshots remain byte-equivalent before/after navigation, expansion and inspection.
6. **Touch lifecycle:** test a real two-touch browser input stream, midpoint translation, lift one finger, cancel, lost capture and resume; no jump or accidental day tap.
7. **Rerenders:** preserve zoom across same-book resize/projection toggles/expansion; reset on book, category, plan or chart-screen exit according to policy.
8. **Separate scales for B:** main-axis zoom leaves daily values and time unchanged; daily-axis zoom leaves main values and time unchanged.
9. **Navigator for C:** sliders and handles match visible bounds, cannot cross, and work at minimum span.
10. **Accessibility/page gestures:** keyboard equivalence, stable focus, native page zoom outside the surface, and Explore off restores scrolling through the chart.
11. **Rendering:** both data panels clip correctly; axes and controls never scale; no page overflow at 320, 390, 768, 1024 and 1440 pixels.
12. **Date extremes:** preserve years 0001–9999 behavior and book-specific missing-baseline windows.
13. **Performance:** measure event-to-paint and redraw duration on a representative long-range book on a real phone; target a 16.7 ms frame budget where feasible. This is an acceptance target, not a measured result.
14. **Offline:** no network requests are required for chart navigation once cached.

### Validation commands for production implementation

```powershell
npm.cmd run build
npx.cmd playwright test web-tests/chart-zoom.spec.js web-tests/chart-presentation-parity.spec.js web-tests/chart-date-boundary.spec.js web-tests/chart-book-window.spec.js web-tests/chart-parity.spec.js
npm.cmd run test:web
```

The new test file does not exist yet; the second command is the planned post-implementation gate, not a claim that it currently passes.

### Verification performed in this investigation

- `npm.cmd run build`: **passed**, 24 browser scripts checked.
- Standalone prototype interaction/layout verification: **passed**, 26 recorded checks covering all three variants, real wheel/drag, keyboard reset, cursor-anchor preservation within one CSS pixel, Chromium CDP two-touch pinch and cancellation cleanup, independent B value scales, C sliders/handle, native gesture restoration, one-day/full-plan bounds, bounded panning, pages/audio/table/clipping and no overflow at 320/390/768/1024/1440 pixels. Zero runtime errors and zero external HTTP requests. Artifact size is approximately 27 KB.
- Existing focused repository browser tests: **16 passed, 1 failed** in 53.7 seconds. The failure is `web-tests/chart-presentation-parity.spec.js:185`, within “chart panels expand, reveal full daily range and reset without changing storage”: expected panel heights `[464, 156]`, observed `[449, 151]` after restoration. Source was unchanged, so this is a failure of the inspected baseline, not a result of integrating zoom. Its root cause was not diagnosed; do not assume whether it is a timing issue or a product defect.
- TradingView screenshots: inspected as behavioral reference, not a pixel-match acceptance test.
- Prototype screenshots: desktop A/C and phone B were visually inspected. Fixed and bottom-sticky switchers could overlay the daily chart; the switcher was changed to normal document flow to avoid that conflict. The option buttons at the top remain available. This deliberately favors unobstructed chart interaction over an always-floating prototype toolbar.
- Not verified: physical touchscreen/trackpad hardware, Safari/Firefox, screen readers, production integration, full repository browser suite, or a measured frame-time budget.

Prototype verification script:
`C:\Users\molze\AppData\Local\Temp\opencode\verify-chart-zoom-prototype.cjs`

It runs against the actual Downloads HTML using the repository's existing Playwright installation, records results in `C:\Users\molze\AppData\Local\Temp\opencode\chart-zoom-verification\results.json`, and captures desktop/phone images.

## 10. Risks and open questions

| Risk / question | Proposed handling |
|---|---|
| Trackpad pinch and browser zoom share modified wheel events | Reserve native zoom initially; require an explicit product decision before interception. |
| Accidental page-scroll interception | Only consume eligible events inside chart hit zones while exploration is enabled; never attach a global wheel blocker. |
| Finger scrolling versus chart gestures | Make ownership explicit and reversible. Test physical devices; CSS policy is determined at gesture start. |
| Value auto-fit changes the apparent slope | Keep fixed/capped production defaults initially or label auto-fit clearly. Do not silently mix scale policies. |
| Extreme future required pace compresses daily history | Preserve `dailyAxis`'s current capped/full behavior; precision zoom and Fit are deliberate alternatives. |
| Extra navigator height on phones | Recalculate available plot height and check the tab bar, Book selector and metrics layouts. |
| SVG redraw cost near the ten-year window | Profile before adding sampling or a new renderer. If culling points, retain neighboring points so lines/bands cross clip boundaries correctly. |
| Old closure resets viewport on redraw | Keep only view state outside the figure factory, keyed by chart identity; no global persistent UI framework needed. |
| Plan/reader context switching | Include active-plan/format identity, dispose active gestures on switch, and verify partner read-only viewing. |
| Reference observations not fully settled | Do not infer exact TradingView mathematics from screenshots; test our own explicit anchor invariant. |

Questions that can change the recommendation:

1. Is independent vertical zoom essential, or is date zoom with the existing panel expansion sufficient?
2. Should touch exploration start enabled only on the dedicated Charts screen, or require tapping Explore?
3. Is trackpad-pinch chart zoom required in addition to touchscreen pinch?
4. Are very long reading windows common enough to justify C's extra overview?

These are not blockers to reviewing the prototype.

## 11. Evidence matrix and exact citations

All repository references below use the root `C:\Users\molze\GitHub\books-to-read`.

| ID | Exact evidence | Supported claim |
|---|---|---|
| R1 | [`README.md:3–13`](../README.md#L3) | PWA-only product, offline use, transfer/sync context. |
| R2 | [`package.json:3–11`](../package.json#L3) | Plain scripts and Playwright dev dependency; no runtime chart package declared. |
| R3 | [`web/charts.js:205–224, 249–317`](../web/charts.js#L205) | Custom SVG renderer, panels, ticks and series. |
| R4 | [`web/charts.js:148–163, 382`](../web/charts.js#L148) | Book-specific bounded dates, nonzero window and horizon handling. |
| R5 | [`web/charts.js:164–203`](../web/charts.js#L164); commits `2cac43c`, `d8d81d0` | Data-series calculations and frozen intraday Target. |
| R6 | [`web/charts.js:100–124, 240–277, 366–380`](../web/charts.js#L240) | Capped/full daily axis, expansion animation, unchanged text/stroke sizing. |
| R7 | [`web/charts.js:318–365`](../web/charts.js#L318) | Day inspection, inverse date mapping, readout rendering. |
| R8 | [`web/charts.js:386–455, 462–473`](../web/charts.js#L386) | Figure replacement, book selection and ResizeObserver lifecycle. |
| R9 | [`web/app.js:51–52`](../web/app.js#L51) | Chart exit reset and entry render. |
| R10 | [`web/charts.js:36–37`](../web/charts.js#L36); [`web/style.css:99–102, 156–167, 644`](../web/style.css#L99) | Available-height calculation, chart styles, wide metrics layout. |
| R11 | [`web/sw.js:1–8`](../web/sw.js#L1); [`web/index.html:405`](../web/index.html#L405); [`web/partner-view.js:78`](../web/partner-view.js#L78) | Cached chart script, script registration and partner-view filtering. |
| R12 | [`web-tests/chart-presentation-parity.spec.js:155–258`](../web-tests/chart-presentation-parity.spec.js#L155) | Expansion, inspection, resize, reduced motion and unchanged storage tests. |
| R13 | [`web-tests/chart-date-boundary.spec.js:29–73`](../web-tests/chart-date-boundary.spec.js#L29) | Supported-date extremes, finite geometry, no writes. |
| R14 | [`web-tests/chart-book-window.spec.js:5–7, 37–50`](../web-tests/chart-book-window.spec.js#L37) | Book-specific fallback schedule window. |
| R15 | [`CONTEXT.md:33–43, 77–83, 113–125`](../CONTEXT.md#L33) | Domain vocabulary and separation of plan/pace/history/forecasts. |
| R16 | [`docs/adr/001-calculation-model.md:8–10, 24–38`](../docs/adr/001-calculation-model.md#L8); [`docs/adr/0001-persist-quarterly-baseline-schedules.md:3–10`](../docs/adr/0001-persist-quarterly-baseline-schedules.md#L3) | Baseline stability and explicit calculations. |
| R17 | [`web/README.md:45, 65–85`](../web/README.md#L45); [`playwright.config.js:1–12`](../playwright.config.js#L1); [`scripts/check-web.cjs:9–16`](../scripts/check-web.cjs#L9) | Documentation caveat, physical-device requirements and available validation. |
| V1 | `C:\Users\molze\GitHub\Obsidian\AI\wiki\sources\tech\how-to-reverse-engineer-a-website-with-ai.md:30–47`, **Summary / Key Points / Currency And Limitations** | Focused-effect workflow, rebuild/compare and unverified tooling claims. |
| V2 | `C:\Users\molze\GitHub\Obsidian\AI\wiki\sources\tech\reverse-brand-prompt.md:24–36, 63–69, 130–138`, **Summary / Capture / Verify** | Brand honesty, desktop/mobile observation, verification. Embedded prompt treated as data. |
| V3 | `C:\Users\molze\GitHub\Obsidian\AI\wiki\sources\tech\design-reverse-engineering-reverse-brand-hyperframes-video.md:27–42`, **Summary / Resource 1** | Design/software reverse-engineering distinction and iterative token-based workflow. |
| W1 | <https://d3js.org/d3-zoom>, retrieved this investigation, **zoom, filter, scaleExtent, translateExtent, clickDistance, wheelDelta, transform** | D3 capability/tradeoff claims. |
| W2 | <https://tradingview.github.io/lightweight-charts/docs/api/interfaces/HandleScaleOptions>, retrieved this investigation, version 5.4 | Lightweight Charts' documented wheel/pinch/axis scale options. |
| W3 | <https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events/Pinch_zoom_gestures>, retrieved this investigation | Pointer cache, distance, cancellation model; not endorsement of global gesture blocking. |
| T1 | REA evidence `ev_ac214a2cf37b30d0818cc8b5ea8f8aed28f48b378ac8b2407c9fd4ddc2947fac` | Controlled page navigation, visible canvas, guest profile cleanup. Not wheel/touch verification. |
| T2 | Local `chart-zoom-reference\observation.json` and three screenshots listed in section 4 | Canvas sizes and explicitly declared wheel observations. |

Repository citations were read from the inspected working tree; line anchors are navigation aids, not claims that local Markdown viewers support GitHub-style highlighting. Absolute paths are obtained by prefixing the repository root above.
