// Native-style reading charts and focused metrics; calculations never write plan state.
(() => {
  const { parseDate, iso, availableDayCount, units } = window.ReadingSchedule;
  const all = document.querySelector('#charts-all');
  const chartContainer = document.querySelector('#charts');
  const dialog = document.querySelector('#metrics-dialog');
  const content = document.querySelector('#metrics-content');
  const panelContent = document.querySelector('#metrics-panel-content');
  // At 700px and wider the metrics sit in a panel beside the charts instead of a full page.
  const wideMetrics = matchMedia('(min-width: 700px)');
  let nextMetrics = false;
  let metricsTab = 'Overview';
  const close = document.querySelector('#metrics-close');
  let selectedBook = null;
  let expandedPlot = null, chartFrame = 0;
  let viewport = null, chartIdentity = null, explore = true;
  let disposeChart = () => {};
  const exploreToggle = document.querySelector('#chart-explore');
  const resetView = document.querySelector('#chart-reset');
  resetView.addEventListener('click', () => {
    viewport = null;
    window.renderCharts();
  });
  exploreToggle.addEventListener('click', () => {
    explore = !explore;
    exploreToggle.setAttribute('aria-pressed', String(explore));
    viewport = null;
    window.renderCharts();
  });
  window.resetChartExpansion = () => {
    expandedPlot = null;
    viewport = null;
    disposeChart();
    cancelAnimationFrame(chartFrame);
  };
  const series = [
    { key: 'actual', label: 'Actual', color: '#3d6b4f', shown: true },
    { key: 'target', label: 'Target', color: '#2a6f97', shown: true },
    { key: 'required', label: 'Read / required', color: '#b56b3c', dash: '7 5', shown: true },
    { key: 'projection', label: 'Projection', color: '#7c3aed', dash: '4 4', shown: true },
    { key: 'trial', label: 'What if', color: '#087775', dash: '9 4 2 4', shown: false },
    { key: 'planned', label: 'Original plan', color: '#6f4e37', shown: false },
  ];
  const visible = new Set(series.filter((item) => item.shown).map((item) => item.key));
  const trials = new Map();
  let chartTrial = null, forecastFormat = null, planIdentity = null;
  const text = (tag, value) => { const element = document.createElement(tag); element.textContent = value; return element; };
  const svgElement = (tag, attributes = {}, value = '') => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, item] of Object.entries(attributes)) element.setAttribute(key, item);
    element.textContent = value;
    return element;
  };
  // Same disclosure and drill-in behavior as FermentStation's BatchMenu.
  const menu = document.querySelector('#chart-menu');
  const menuToggle = document.querySelector('#chart-menu-toggle');
  const bookToggle = document.querySelector('#chart-book-toggle');
  const bookSummary = document.querySelector('#chart-book-summary');
  const bookMenu = document.querySelector('#chart-book-menu');
  const menuList = document.querySelector('#chart-menu-list');
  const menuTool = document.querySelector('#chart-menu-tool');
  const menuBack = document.querySelector('#chart-menu-back');
  const bookControl = document.querySelector('#chart-book-control');
  const projectionToggle = document.querySelector('#chart-projection-toggle');
  const planToggle = document.querySelector('#chart-plan-toggle');
  const lineControls = document.querySelector('#chart-lines');
  const linePicker = document.querySelector('.chart-line-picker');
  const linePickerToggle = linePicker.querySelector('summary');
  const compactToolbar = matchMedia('(width < 960px)');
  const wideToolbar = matchMedia('(min-width: 1280px)');
  const headerActions = document.querySelector('.header-actions');
  const placeViewControls = () => {
    const focused = document.activeElement;
    if (wideMetrics.matches) menuToggle.parentElement.before(exploreToggle, resetView);
    else document.querySelector('#chart-view-actions').append(exploreToggle, resetView);
    if (focused === exploreToggle || focused === resetView) {
      let target = focused;
      if (!wideMetrics.matches) {
        if (menu.hidden) target = menuToggle;
        else if (menuList.hidden) target = menuBack;
      }
      target.focus({ preventScroll: true });
    }
  };
  placeViewControls();
  wideMetrics.addEventListener('change', placeViewControls);
  const placeLineControls = () => {
    const focused = document.activeElement;
    const focusInLines = lineControls.contains(focused);
    if (compactToolbar.matches) {
      linePicker.append(lineControls);
      if (focusInLines) linePickerToggle.focus({ preventScroll: true });
    } else {
      (wideToolbar.matches ? headerActions : chartContainer).before(lineControls);
      linePicker.open = false;
      const target = focusInLines ? focused : focused === linePickerToggle ? lineControls.querySelector('button') : null;
      target?.focus({ preventScroll: true });
    }
  };
  placeLineControls();
  compactToolbar.addEventListener('change', placeLineControls);
  wideToolbar.addEventListener('change', placeLineControls);
  const lineHint = text('span', '');
  lineHint.className = 'chart-line-hint';
  lineHint.setAttribute('role', 'status');
  const forecastContent = document.querySelector('#chart-forecast');
  const scheduleContent = document.querySelector('#chart-schedule');
  const chartHeight = () => Math.max(360, Math.floor(document.querySelector('.tab-bar').getBoundingClientRect().top
    - chartContainer.getBoundingClientRect().top - 8));
  let menuView = null, lastView = null;
  const showMenuView = (view, focus = true) => {
    const from = menu.offsetHeight;
    menuView = view;
    if (view) lastView = view;
    menuList.hidden = !!view;
    menuTool.hidden = !view;
    for (const panel of menu.querySelectorAll('[data-chart-panel]')) panel.hidden = panel.dataset.chartPanel !== view;
    document.querySelector('#chart-menu-title').textContent = view === 'projection' ? 'Projection details' : '';
    if (focus) (view ? menuBack : menu.querySelector(`[data-chart-view="${lastView}"]`))?.focus({ preventScroll: true });
    const to = menu.offsetHeight;
    if (from && to && from !== to && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      menu.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }],
        { duration: 300, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    }
  };
  const closeBookMenu = (focus = false) => {
    bookMenu.hidden = true;
    bookToggle.setAttribute('aria-expanded', 'false');
    if (focus) bookToggle.focus({ preventScroll: true });
  };
  window.closeChartMenu = () => {
    closeBookMenu();
    linePicker.open = false;
    menu.hidden = true;
    menuToggle.setAttribute('aria-expanded', 'false');
    showMenuView(null, false);
  };
  menuToggle.addEventListener('click', () => {
    closeBookMenu();
    linePicker.open = false;
    if (!menu.hidden) { window.closeChartMenu(); menuToggle.focus(); return; }
    menu.hidden = false;
    menuToggle.setAttribute('aria-expanded', 'true');
    const firstAction = [...menuList.querySelectorAll('button:enabled')].find((button) => button.getClientRects().length);
    firstAction?.focus({ preventScroll: true });
  });
  bookToggle.addEventListener('click', () => {
    if (!bookMenu.hidden) { closeBookMenu(); bookToggle.focus(); return; }
    window.closeChartMenu();
    bookMenu.hidden = false;
    bookToggle.setAttribute('aria-expanded', 'true');
    (bookMenu.querySelector('.chart-book-option[aria-current="true"]') || all).focus({ preventScroll: true });
  });
  menu.querySelectorAll('[data-chart-view]').forEach((row) => row.addEventListener('click', () => showMenuView(row.dataset.chartView)));
  menuBack.addEventListener('click', () => showMenuView(null));
  linePickerToggle.addEventListener('click', () => {
    if (!linePicker.open) window.closeChartMenu();
  });
  document.addEventListener('pointerdown', (event) => {
    if (event.target.closest('#android-select-options')) return;
    if (!menu.hidden && !menu.contains(event.target) && !menuToggle.contains(event.target)) window.closeChartMenu();
    if (!bookMenu.hidden && !bookMenu.contains(event.target) && !bookToggle.contains(event.target)) closeBookMenu();
    if (linePicker.open && !linePicker.contains(event.target)) linePicker.open = false;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || dialog.open || !document.querySelector('#android-select-options').hidden) return;
    if (linePicker.open) {
      event.preventDefault();
      linePicker.open = false;
      linePickerToggle.focus({ preventScroll: true });
      return;
    }
    if (!bookMenu.hidden) {
      event.preventDefault();
      closeBookMenu(true);
      return;
    }
    if (menu.hidden) return;
    event.preventDefault();
    if (menuView) showMenuView(null);
    else { window.closeChartMenu(); menuToggle.focus({ preventScroll: true }); }
  });
  const setLine = (key, on) => {
    if (on) visible.add(key);
    else visible.delete(key);
    window.renderCharts(false);
  };
  const lineButtons = series.map(({ key, label, color, dash }) => {
    const button = text('button', label);
    button.type = 'button';
    button.dataset.chartLine = key;
    button.setAttribute('aria-controls', 'charts');
    const sample = svgElement('svg', { viewBox: '0 0 22 8', 'aria-hidden': 'true' });
    sample.append(svgElement('line', { x1: 0, x2: 22, y1: 4, y2: 4, stroke: color,
      'stroke-width': key === 'target' ? 3 : 2, ...(dash ? { 'stroke-dasharray': dash } : {}) }));
    button.prepend(sample);
    button.addEventListener('click', () => {
      if (key !== 'trial') setLine(key, !visible.has(key));
      else if (chartTrial) {
        chartTrial.shown = !chartTrial.shown;
        window.renderCharts(false);
      } else {
        lineHint.textContent = window.ReadingPartnerFrame ? 'What-if pace editing is unavailable in partner view.'
          : 'Try a pace in Metrics → Forecast for the selected book’s format.';
      }
    });
    return button;
  });
  lineControls.append(...lineButtons, lineHint);
  projectionToggle.addEventListener('change', () => setLine('projection', projectionToggle.checked));
  planToggle.addEventListener('change', () => setLine('planned', planToggle.checked));
  let chartCount = 0;
  // Cap the daily strip near real reading so the no-progress spike cannot squash it.
  const dailyAxis = (data, day, audio, full = false) => {
    const past = data.filter((item) => item.date < day && item.required >= 0).map((item) => item.required);
    const current = data.find((item) => item.date >= day && item.required >= 0);
    const reference = full ? Math.max(1, ...data.map((item) => item.required))
      : Math.max(1, ...past, current ? 2 * current.required : 0);
    const steps = audio ? [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600] : [1, 2, 5];
    let step = steps.find((value) => Math.ceil(reference / value) <= 4);
    for (let scale = audio ? 3600 : 10; !step; scale *= 10) step = [1, 2, 5].map((value) => value * scale).find((value) => Math.ceil(reference / value) <= 4);
    const max = Math.ceil(reference / step - 1e-9) * step;
    return { max, ticks: Array.from({ length: max / step + 1 }, (_, index) => index * step) };
  };
  // Quarter gridlines on the compact chart; a denser round-number ladder (at most
  // `limit` intervals) once a panel is expanded, so a line can be matched to its value.
  const axisTicks = (max, limit, min = 0) => {
    const span = max - min;
    if (!limit) return Array.from({ length: 5 }, (_, index) => min + span * index / 4);
    if (!span) return [min, min];
    const raw = Math.max(1, span) / limit, magnitude = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 1.5, 2, 2.5, 5, 10].map((factor) => factor * magnitude)
      .find((value) => span / value <= limit + 1e-9) ?? 10 * magnitude;
    const values = [min];
    const first = Math.ceil(min / step) * step;
    for (let index = 0; index <= limit; index++) {
      const value = first + index * step;
      if (value > max + 1e-9) break;
      if (value - min >= span * .08) values.push(Math.round(value * 1e6) / 1e6);
    }
    // Label the total as well when it is far enough from the last round line to stay legible.
    if (max - values.at(-1) >= span * .08) values.push(max);
    return values;
  };
  // Metrics use the live remaining-work plan; target windows use the schedule
  // shared with Session. Neither changes the saved baseline.
  const remainingBaselines = (bundle, targetDay) => {
    const baselines = {};
    try {
      for (const section of bundle.books.sections) {
        const targets = targetDay
          ? window.ReadingSchedule.targetBaselines(bundle.plan, section, targetDay, bundle.sessions)
          : window.ReadingSchedule.todayReading(bundle.plan, bundle.books, section.label);
        for (const [id, target] of Object.entries(targets)) {
          baselines[String(id).trim()] = { startDate: target.startDate, deadline: target.deadline, dailyTarget: target.dailyTarget };
        }
      }
    } catch {
      // Unreadable plan dates leave the saved baselines as the only schedule.
    }
    return baselines;
  };
  const chart = ({ book, label, sessions, state, baselines, forecast }, trial, trialEnd, planSessions) => {
    const today = window.ReadingSchedule.today(), day = parseDate(today);
    const showProjection = visible.has('projection');
    const shown = [...series.slice(-1), ...series.slice(0, -1)].filter(({ key }) =>
      key === 'trial' ? trial && chartTrial?.shown : visible.has(key));
    const audio = label.trim() === 'Audiobooks';
    const progress = units(book, audio);
    const baseline = baselines[String(book.id).trim()];
    const scheduledStart = parseDate(baseline?.startDate || state.startDate);
    const deadline = parseDate(baseline?.deadline || state.endDate);
    const horizon = parseDate(forecast.horizon);
    // Retained rows already have one contribution per logical session.
    // A local bundle can still have multiple copies or a padded tombstone.
    const history = sessions
      ? sessions.map(session => ({ session, position: session.position, amount: audio ? session.time_listened_seconds : session.pages_read }))
      : window.readingSessionDetails(book, planSessions || [], label);
    const ordered = history.filter(row => !row.deleted && parseDate(row.session.date) <= day)
      .map(row => ({ date: parseDate(row.session.date), position: row.position, amount: row.amount }));
    const firstSession = ordered.length ? ordered[0].date : scheduledStart;
    // Reserve one supported day for the chart's nonzero-width x axis.
    const start = Math.max(day - 3660, Math.min(scheduledStart, firstSession, horizon - 1));
    const projectionEnd = forecast.fin.late ?? (forecast.rangeAvailable ? horizon : day);
    const end = Math.max(start + 1, Math.min(horizon, Math.max(deadline, day, trialEnd ?? day, projectionEnd)));
    const rest = window.ReadingSchedule.normalizeRestDays(state.restDays);
    const isReadingDay = (day) => !rest.some((range) => range.start <= day && day <= range.end);
    const origin = Number(audio ? book.start_time_seconds || 0 : book.start_page ?? 1) - (audio ? 0 : 1);
    const actualOn = (date) => Math.max(0, ...ordered.filter(row => row.date <= date).map(row => row.position - origin));
    // Keep work counts in the model. On the upper page chart, zero work is the
    // boundary before the first page, not the first completed page.
    const mainPosition = (work) => audio ? work : origin + work;
    const mainMin = mainPosition(0), mainMax = mainPosition(progress.total);
    const dailyRead = new Map();
    for (const { date, amount } of ordered) dailyRead.set(date, (dailyRead.get(date) || 0) + amount);
    const anchored = !audio && baseline?.openingPages != null;
    const opening = anchored ? Math.min(progress.total, baseline.openingPages) : 0;
    const initialDays = scheduledStart < start ? availableDayCount(iso(scheduledStart), iso(start - 1), state.restDays) : 0;
    let plannedDays = initialDays;
    const target = window.ReadingSchedule.bookTarget(book, planSessions, label, { start: scheduledStart, deadline, today: day, rest });
    const data = [];
    let daysRemaining = availableDayCount(iso(Math.max(start, scheduledStart)), iso(Math.max(start, deadline)), state.restDays);
    for (let date = start; date <= end; date += 1) {
      const isReading = isReadingDay(date);
      if (date >= scheduledStart && isReading) plannedDays += 1;
      const actual = date < day ? actualOn(date) : forecast.completed;
      const required = date < day ? dailyRead.get(date) || 0 : date > deadline ? -1
        : date >= scheduledStart && isReading && daysRemaining ? Math.ceil((progress.total - actual) / daysRemaining - 1e-9) : 0;
      // Do not backdate the opening position of a remaining-work baseline.
      const planned = anchored && date < scheduledStart ? -1
        : date > deadline ? progress.total : Math.min(progress.total, opening + Math.ceil((baseline?.dailyTarget || 0) * plannedDays - 1e-9));
      data.push({ date, planned,
        target: date >= day && date >= scheduledStart ? target.atDay(date) : -1, actual, required,
         projection: date >= day ? forecast.atDay(date) : -1,
         trial: trial && date >= day ? trial.atDay(date) : -1,
        lower: date >= day && forecast.rangeAvailable ? forecast.atDay(date, 0) : -1,
        upper: date >= day && forecast.rangeAvailable ? forecast.atDay(date, 2) : -1 });
      if (date >= scheduledStart && date <= deadline && isReading) daysRemaining -= 1;
    }
    const figure = document.createElement('figure');
    figure.className = 'reading-chart';
    const width = Math.max(280, chartContainer.clientWidth), left = 54, right = width - 12;
    const top = 26;
    // No axis-title row below the dates, so the plot reclaims that space.
    const height = chartHeight(), bottom = height - 34;
    const svg = svgElement('svg', { class: `reading-chart-plot${explore ? ' explore-enabled' : ''}`, viewBox: `0 0 ${width} ${height}`, role: 'group', tabindex: 0,
      'aria-label': `Reading chart for ${book.title}`,
      'aria-description': 'With Explore view on: wheel or pinch to zoom dates, drag to pan; + and - zoom, Left and Right pan, Home or double-click resets. Turn Explore view off for normal scrolling.' });
    svg.style.cssText = `display:block;width:100%;min-width:0;height:${height}px;`;
    figure.append(svg);
    chartContainer.append(figure);
    const clipId = `chart-daily-clip-${++chartCount}`;
    const mainClipId = `${clipId}-main`;
    const dailyDescription = visible.has('required') ? ' Daily strip: actual reading before today and required pace from today through the deadline, assuming no further progress.' : '';
    const description = svgElement('desc', { id: `${clipId}-description` }, `${audio ? 'Time (top); time/day (bottom strip).' : 'Page number (top); pages/day (bottom strip). The bottom of the page scale is before the first page.'}${dailyDescription} Tap a day to inspect visible lines.${shown.length ? ` Shown: ${shown.map(({ label }) => label).join(', ')}.` : ''}${showProjection ? ` ${forecast.projectionLabel}. ${forecast.rangeLabel}.` : ''}`);
    forecastContent.replaceChildren(text('p', forecast.projectionLabel), text('p', forecast.rangeLabel),
      text('p', `${label}: observed pace ${formatUnits(forecast.pace)} ${audio ? 'seconds' : 'pages'}/reading day. ${forecast.limitation}`),
      text('p', forecast.formula));
    forecastContent.hidden = !showProjection;
    scheduleContent.textContent = `${label}: ${book.title} — ${baseline ? `${baseline.startDate} to ${baseline.deadline}` : 'No baseline calculated'}`;
    // View-only dates: never recalculate reading values from a zoomed subset.
    const boundedView = (first, span) => {
      span = Math.max(1, Math.min(end - start, span));
      first = Math.max(start, Math.min(end - span, first));
      return { first, last: first + span };
    };
    let view = boundedView(viewport?.first ?? start, viewport ? viewport.last - viewport.first : end - start);
    const x = (date) => left + (date - view.first) / (view.last - view.first) * (right - left);
    const plot = svgElement('g', { role: 'img', 'aria-label': `Reading chart for ${book.title}`, 'aria-describedby': description.id });
    svg.append(plot);
    // Stable hit surfaces keep drags off the axes and expansion controls.
    const surfaces = ['main', 'daily'].map(() => {
      const surface = svgElement('rect', { class: 'chart-explore-surface', x: left, width: right - left, fill: 'transparent', 'aria-hidden': 'true' });
      svg.append(surface);
      return surface;
    });
    // A stable, non-interactive overlay follows the mouse without redrawing data.
    const crosshair = svgElement('g', { class: 'chart-crosshair', 'aria-hidden': 'true', 'pointer-events': 'none' });
    const guides = Array.from({ length: 3 }, () => svgElement('line'));
    crosshair.append(...guides);
    svg.append(crosshair);
    let hover = null;
    // Expansion lives in a corner control so a tap anywhere else can inspect a day.
    const controls = ['main', 'daily'].map((panel, index) => {
      const control = svgElement('g', { class: 'chart-panel-control', role: 'button', tabindex: 0,
        'aria-label': index ? (audio ? 'Time per day chart' : 'Pages per day chart') : (audio ? 'Time chart' : 'Pages chart') });
      const title = svgElement('title');
      const icon = svgElement('path', { fill: 'none', stroke: '#6f4e37', 'stroke-width': 1.8,
        'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      control.append(title,
        svgElement('rect', { width: 38, height: 38, rx: 11, fill: '#fff8f0', 'fill-opacity': .9, stroke: '#d6baa1' }),
        icon);
      control.addEventListener('click', (event) => { event.stopPropagation(); expand(panel); });
      control.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (!event.repeat) expand(panel); }
      });
      svg.append(control);
      return { panel, control, title, icon };
    });
    const cappedAxis = dailyAxis(data, day, audio), fullAxis = dailyAxis(data, day, audio, true);
    const defaultHeight = Math.round(Math.max(64, (bottom - top) * .24));
    const mainTickLimit = Math.max(4, Math.min(9, Math.floor((bottom - top - 28) * .8 / 26)));
    let inspected = null;
    const targetHeight = () => expandedPlot ? (bottom - top - 28) * (expandedPlot === 'daily' ? .8 : .2) : defaultHeight;
    const targetAxis = () => expandedPlot === 'daily' ? fullAxis : cappedAxis;
    let displayedHeight = targetHeight(), displayedMax = targetAxis().max;
    let viewFrame = 0;
    // Redraw geometry rather than stretching text and stroke widths with the panels.
    const draw = (stripHeight, max) => {
      cancelAnimationFrame(viewFrame);
      viewFrame = 0;
      displayedHeight = stripHeight;
      displayedMax = max;
      svg.dataset.firstDay = view.first;
      svg.dataset.lastDay = view.last;
      plot.replaceChildren(description);
      // Pages/day has a separate scale below the pages panel.
      const stripTop = bottom - stripHeight, mainBottom = stripTop - 28;
      surfaces.forEach((surface, index) => {
        surface.setAttribute('y', index ? stripTop : top);
        surface.setAttribute('height', index ? stripHeight : mainBottom - top);
      });
      const axis = targetAxis();
      // The expanded strip splits its axis into more, still round-numbered, gridlines.
      const dailyTicks = expandedPlot === 'daily' ? axisTicks(axis.max, 8) : axis.ticks;
      const dailyScale = { max, ticks: dailyTicks.map((value) => value / axis.max * max) };
      controls.forEach(({ panel, control, title, icon }, index) => {
        const pressed = expandedPlot === panel;
        const panelTop = index ? stripTop : top, panelBottom = index ? bottom : mainBottom;
        control.setAttribute('transform', `translate(${right - 40} ${Math.max(panelTop + 2, Math.min(panelBottom - 40, panelTop + 8))})`);
        if (control.getAttribute('aria-pressed') === String(pressed)) return;
        const action = pressed ? 'Restore compact view' : 'Expand chart';
        control.setAttribute('aria-pressed', String(pressed));
        control.setAttribute('aria-description', action);
        title.textContent = action;
        icon.setAttribute('d', pressed
          ? 'M10 28 L17 21 M10 21 H17 V28 M28 10 L21 17 M21 10 V17 H28'
          : 'M17 21 L10 28 M10 21 V28 H17 M21 17 L28 10 M21 10 H28 V17');
      });
      const yPosition = (position) => mainBottom - (position - mainMin) / Math.max(1, progress.total) * (mainBottom - top);
      const y = (work) => yPosition(mainPosition(work));
      const yDaily = (value) => bottom - value / dailyScale.max * stripHeight;
      const formatValue = (value) => audio ? window.formatReadingTime(value) : String(value);
      const mainTicks = axisTicks(mainMax, expandedPlot === 'main' ? mainTickLimit : 0, mainMin);
      // Page labels mark whole page positions, even for short books.
      for (const value of audio ? mainTicks : new Set(mainTicks.map((tick) => Math.ceil(tick - 1e-9)))) {
        const tickY = yPosition(value);
        plot.append(svgElement('line', { x1: left, x2: right, y1: tickY, y2: tickY, stroke: '#d6baa1' }),
          svgElement('text', { x: 8, y: tickY + 4, fill: '#6f4e37', 'font-size': 11, class: 'chart-left-tick' }, formatValue(Math.ceil(value - 1e-9))));
      }
      for (const value of dailyScale.ticks) {
        plot.append(svgElement('line', { x1: left, x2: right, y1: yDaily(value), y2: yDaily(value), stroke: '#d6baa1' }),
          svgElement('text', { x: 8, y: yDaily(value) + 4, fill: '#b56b3c', 'font-size': 11, class: 'chart-daily-tick' }, formatValue(Math.round(value))));
      }
      const points = (key, values = data, scale = y) => values.filter((item) => item[key] >= 0).map((item) => `${x(item.date)},${scale(item[key])}`).join(' ');
      const band = data.filter((item) => item.lower >= 0 && item.upper >= 0);
      if (showProjection && band.length) plot.append(svgElement('polygon', { class: 'chart-projection-range', points: `${points('upper', band)} ${points('lower', [...band].reverse())}`,
        fill: '#7c3aed', opacity: .19, 'clip-path': `url(#${mainClipId})` }));
      const clip = svgElement('clipPath', { id: clipId });
      clip.append(svgElement('rect', { x: left, y: stripTop - 1, width: right - left, height: stripHeight + 1 }));
      plot.append(clip);
      const mainClip = svgElement('clipPath', { id: mainClipId });
      mainClip.append(svgElement('rect', { x: left, y: top - 1, width: right - left, height: mainBottom - top + 2 }));
      plot.append(mainClip);
      for (const { key, color, dash } of shown) {
        plot.append(svgElement('polyline', { 'data-series': key, points: points(key, data, key === 'required' ? yDaily : y), fill: 'none', stroke: color, 'stroke-width': key === 'target' ? 3 : 2,
          'clip-path': `url(#${key === 'required' ? clipId : mainClipId})`,
          ...(dash ? { 'stroke-dasharray': dash } : {}) }));
      }
      for (const [panelTop, panelBottom] of [[top, mainBottom], [stripTop, bottom]]) {
        plot.append(svgElement('line', { x1: left, x2: left, y1: panelTop, y2: panelBottom, stroke: '#3a241a', 'stroke-width': 2 }),
          svgElement('line', { x1: left, x2: right, y1: panelBottom, y2: panelBottom, stroke: '#3a241a', 'stroke-width': 2 }));
      }
      if (view.first <= day && day <= view.last) plot.append(
        svgElement('line', { x1: x(day), x2: x(day), y1: top, y2: mainBottom, stroke: '#9f3a2b', 'stroke-width': 2, 'stroke-dasharray': '6 4' }),
        svgElement('line', { x1: x(day), x2: x(day), y1: stripTop, y2: bottom, stroke: '#9f3a2b', 'stroke-width': 2, 'stroke-dasharray': '6 4' }),
        svgElement('text', { x: Math.max(left, Math.min(right - 35, x(day) - 17)), y: top - 10, fill: '#9f3a2b', 'font-size': 11 }, 'Today'));
      // Dense ticks leave no clear column beside the numbers, so the rotated title
      // only appears on the roomy compact chart; otherwise it sits above the plot.
      const axisLabelY = y(progress.total * 5 / 8);
      const upright = expandedPlot || mainBottom - top < 160;
      plot.append(svgElement('text', { ...(upright ? { x: 8, y: top - 10 }
        : { x: 15, y: axisLabelY, transform: `rotate(-90 15 ${axisLabelY})`, 'text-anchor': 'middle' }),
        fill: '#6f4e37', 'font-size': 11 }, audio ? 'Time' : 'Page'));
      plot.append(svgElement('text', { x: 8, y: stripTop - 10, fill: '#b56b3c', 'font-size': 11, class: 'chart-daily-label' }, audio ? 'Time/day' : 'Pages/day'));
      // An expanded chart labels more days along the bottom, within the available width.
      const firstTick = Math.ceil(view.first), lastTick = Math.floor(view.last);
      const intervals = Math.max(1, Math.min(expandedPlot ? 8 : 4, Math.floor((right - left) / 44), lastTick - firstTick));
      const dates = new Set();
      for (let tick = 0; tick <= intervals; tick += 1) {
        dates.add(firstTick + Math.round((lastTick - firstTick) * tick / intervals));
      }
      [...dates].forEach((date, index) => {
        plot.append(svgElement('text', { x: x(date), y: bottom + 20, 'text-anchor': index === 0 ? 'start' : index === dates.size - 1 ? 'end' : 'middle',
          fill: '#6f4e37', 'font-size': 11, class: 'chart-date-label' }, iso(date).slice(5)));
      });
      // A tapped day gets a guide, dots on each series and a small readout card.
      const chosen = inspected === null || inspected < view.first || inspected > view.last ? null : data.find((item) => item.date === inspected);
      if (chosen) {
        const px = x(chosen.date);
        for (const [panelTop, panelBottom] of [[top, mainBottom], [stripTop, bottom]]) plot.append(svgElement('line', {
          x1: px, x2: px, y1: panelTop, y2: panelBottom, stroke: '#3a241a', 'stroke-width': 1, 'stroke-dasharray': '2 3', opacity: .5 }));
        for (const { key, color } of shown) {
          const daily = key === 'required';
          const [panelTop, panelBottom] = daily ? [stripTop, bottom] : [top, mainBottom];
          const cy = (daily ? yDaily : y)(chosen[key]);
          if (chosen[key] >= 0 && cy >= panelTop - 1 && cy <= panelBottom + 1) plot.append(svgElement('circle', {
            cx: px, cy, r: 3.2, fill: color, stroke: '#fff8f0', 'stroke-width': 1.2 }));
        }
        const cardX = left + 8, cardTop = (expandedPlot === 'daily' ? stripTop : top) + 8;
        const cardWidth = Math.min(236, Math.max(160, right - left - 20));
        const amount = (value) => formatValue(Math.round(value));
        const position = (label, work) => !audio && work === 0 ? `${label}: no pages` : `${label} ${amount(mainPosition(work))}`;
        const totals = [];
        if (visible.has('target') && chosen.target >= 0) totals.push(position('Target', chosen.target));
        if (visible.has('actual') && chosen.date <= day) totals.push(position('Read', chosen.actual));
        if (chosen.date > day && showProjection && chosen.projection >= 0) totals.push(position('Projected', chosen.projection));
        const lines = [dateLabel(iso(chosen.date)), ...(totals.length ? [totals.join(' · ')] : []),
          ...(chartTrial?.shown && chosen.trial >= 0 ? [position('What if', chosen.trial)] : []),
          ...(visible.has('planned') && chosen.planned >= 0 ? [position('Plan', chosen.planned)] : []),
          ...(!visible.has('required') || chosen.required < 0 ? [] : [chosen.date < day
            ? `${audio ? 'Time' : 'Pages'}/day ${amount(chosen.required)}` : `Need ${amount(chosen.required)}/day`])];
        const card = svgElement('g', { class: 'chart-day-readout' });
        card.append(svgElement('rect', { x: cardX, y: cardTop, width: cardWidth, height: 14 + lines.length * 14, rx: 9,
          fill: '#fff8f0', 'fill-opacity': .96, stroke: '#d6baa1' }));
        lines.forEach((line, index) => card.append(svgElement('text', { x: cardX + 10, y: cardTop + 18 + index * 14,
          fill: index ? '#4a3328' : '#3a241a', 'font-size': index ? 10 : 11, 'font-weight': index ? 400 : 600 }, line)));
        plot.append(card);
      }
      drawCrosshair();
    };
    const point = (event) => {
      const box = svg.getBoundingClientRect();
      return { x: (event.clientX - box.left) / box.width * width, y: (event.clientY - box.top) / box.height * height,
        clientX: event.clientX, clientY: event.clientY };
    };
    const insidePlot = ({ x, y }) => x >= left && x <= right
      && ((y >= top && y <= bottom - displayedHeight - 28) || (y >= bottom - displayedHeight && y <= bottom));
    const drawCrosshair = () => {
      const visible = hover !== null && insidePlot(hover);
      svg.classList.toggle('chart-crosshair-active', visible);
      if (!visible) return;
      [[top, bottom - displayedHeight - 28], [bottom - displayedHeight, bottom]].forEach(([y1, y2], index) => {
        for (const [key, value] of Object.entries({ x1: hover.x, x2: hover.x, y1, y2 })) guides[index].setAttribute(key, value);
      });
      for (const [key, value] of Object.entries({ x1: left, x2: right, y1: hover.y, y2: hover.y })) guides[2].setAttribute(key, value);
    };
    const clearHover = () => { hover = null; drawCrosshair(); };
    const updateHover = (event) => {
      const position = point(event);
      hover = event.pointerType === 'mouse' && !event.target.closest?.('.chart-panel-control') && insidePlot(position) ? position : null;
      drawCrosshair();
    };
    const setView = (first, span) => {
      view = boundedView(first, span);
      viewport = view.first === start && view.last === end ? null : view;
      if (inspected < view.first || inspected > view.last) inspected = null;
      if (!viewFrame) viewFrame = requestAnimationFrame(() => draw(displayedHeight, displayedMax));
    };
    const zoom = (fraction, factor) => {
      const span = view.last - view.first, next = Math.max(1, Math.min(end - start, span * factor));
      setView(view.first + fraction * (span - next), next);
    };
    const pointers = new Map();
    let gesture = null, suppressClick = false;
    const rebase = () => {
      const [a, b] = [...pointers.values()];
      gesture = a ? { first: view.first, span: view.last - view.first, x: b ? (a.x + b.x) / 2 : a.x,
        clientX: a.clientX, clientY: a.clientY,
        distance: b ? Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) : 0 } : null;
    };
    const cancelGesture = () => {
      const ids = [...pointers.keys()];
      if (ids.length) suppressClick = true;
      pointers.clear();
      gesture = null;
      for (const id of ids) if (svg.hasPointerCapture(id)) svg.releasePointerCapture(id);
      clearHover();
    };
    const events = new AbortController();
    const listen = (type, handler, options = {}) => svg.addEventListener(type, handler, { ...options, signal: events.signal });
    disposeChart = () => {
      events.abort();
      cancelGesture();
      cancelAnimationFrame(viewFrame);
    };
    window.addEventListener('blur', cancelGesture, { signal: events.signal });
    listen('pointerenter', updateHover);
    listen('pointerleave', clearHover);
    listen('wheel', (event) => {
      if (!explore || event.ctrlKey || event.metaKey || event.altKey || pointers.size
          || event.target.closest?.('.chart-panel-control') || !insidePlot(point(event)) || !Number.isFinite(event.deltaY) || !event.deltaY) return;
      event.preventDefault();
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1);
      zoom((point(event).x - left) / (right - left), Math.exp(Math.max(-300, Math.min(300, pixels)) * .002));
    }, { passive: false });
    listen('pointerdown', (event) => {
      if (event.pointerType !== 'mouse') clearHover();
      if (!explore || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || pointers.size >= 2
          || event.target.closest?.('.chart-panel-control') || !insidePlot(point(event))) return;
      if (!pointers.size) suppressClick = false;
      pointers.set(event.pointerId, point(event));
      svg.setPointerCapture(event.pointerId);
      if (event.pointerType === 'mouse') svg.focus({ preventScroll: true });
      if (pointers.size === 2) suppressClick = true;
      rebase();
    });
    listen('pointermove', (event) => {
      updateHover(event);
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, point(event));
      const [a, b] = [...pointers.values()];
      if (!b && !suppressClick && Math.hypot(a.clientX - gesture.clientX, a.clientY - gesture.clientY) < 6) return;
      suppressClick = true;
      const midpoint = b ? (a.x + b.x) / 2 : a.x;
      const distance = b ? Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) : 0;
      const span = b ? Math.max(1, Math.min(end - start, gesture.span * gesture.distance / distance)) : gesture.span;
      const anchor = gesture.first + (gesture.x - left) / (right - left) * gesture.span;
      setView(anchor - (midpoint - left) / (right - left) * span, span);
    });
    listen('pointerup', (event) => {
      if (!pointers.delete(event.pointerId)) return;
      if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
      rebase();
    });
    for (const type of ['pointercancel', 'lostpointercapture']) listen(type, (event) => {
      if (type === 'pointercancel') clearHover();
      if (pointers.has(event.pointerId)) cancelGesture();
    });
    listen('dblclick', (event) => {
      if (!explore || event.target.closest?.('.chart-panel-control') || !insidePlot(point(event))) return;
      inspected = null;
      setView(start, end - start);
    });
    listen('keydown', (event) => {
      if (!explore || event.target !== svg || event.ctrlKey || event.metaKey || event.altKey) return;
      const span = view.last - view.first;
      if (event.key === '+' || event.key === '=') zoom(.5, .8);
      else if (event.key === '-') zoom(.5, 1.25);
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') setView(view.first + span * (event.key === 'ArrowLeft' ? -.1 : .1), span);
      else if (event.key === 'Home') { inspected = null; setView(start, end - start); }
      else return;
      event.preventDefault();
    });
    // Tapping still inspects a day, but a completed drag/pinch must not become a tap.
    svg.addEventListener('click', (event) => {
      if (event.target.closest?.('.chart-panel-control')) return;
      if (suppressClick) { suppressClick = false; return; }
      const box = svg.getBoundingClientRect();
      const vx = (event.clientX - box.left) / box.width * width, vy = (event.clientY - box.top) / box.height * height;
      const stripTop = bottom - displayedHeight, mainBottom = stripTop - 28;
      const inside = vx >= left - 8 && vx <= right + 8
        && ((vy >= top - 8 && vy <= mainBottom + 8) || (vy >= stripTop - 8 && vy <= bottom + 8));
      const date = inside ? Math.max(start, Math.min(end, Math.round(view.first + (vx - left) / (right - left) * (view.last - view.first)))) : null;
      const next = date !== null && date === inspected ? null : date;
      if (next === inspected) return;
      inspected = next;
      draw(displayedHeight, displayedMax);
    });
    const expand = (panel) => {
      cancelAnimationFrame(chartFrame);
      expandedPlot = expandedPlot === panel ? null : panel;
      const fromHeight = displayedHeight, fromMax = displayedMax;
      const toHeight = targetHeight(), toMax = targetAxis().max;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) { draw(toHeight, toMax); return; }
      const began = performance.now();
      const frame = (now) => {
        const progress = Math.min(1, (now - began) / 350);
        const eased = 1 - (1 - progress) ** 3;
        draw(fromHeight + (toHeight - fromHeight) * eased, fromMax + (toMax - fromMax) * eased);
        if (progress < 1) chartFrame = requestAnimationFrame(frame);
      };
      chartFrame = requestAnimationFrame(frame);
    };
    draw(displayedHeight, displayedMax);
    if (start > scheduledStart || end < deadline) scheduleContent.append(' Chart display is limited to ten years around today.');
    return figure;
  };

  window.renderCharts = (updateMetrics = true) => {
    const restoreFocus = document.activeElement?.matches('.reading-chart-plot');
    disposeChart();
    cancelAnimationFrame(chartFrame);
    const bundle = readBundleData();
    const identity = bundle ? JSON.stringify([readerStorage.scope, bundle.plan.start_date, bundle.plan.end_date,
      bundle.lineage || bundle.books.sections.map(({ books }) => books.map(({ id }) => id))]) : null;
    if (identity !== planIdentity) {
      trials.clear();
      forecastFormat = null;
      planIdentity = identity;
    }
    chartTrial = null;
    const choices = [];
    let natural;
    const retained = bundle && window.forecastReadingSessions(bundle);
    if (bundle) {
      const state = scheduleState || loadSchedule(bundle);
      const today = window.ReadingSchedule.today();
      const baselines = { ...remainingBaselines(bundle, today), ...state.baselines };
      natural = window.ReadingProjection.fromBundle({ bundle, sections: sectionsForState(bundle, state), state, today });
      for (const section of bundle.books.sections) for (const book of section.books) {
        const progress = units(book, section.label.trim() === 'Audiobooks');
        const id = book.id.trim();
        if (progress.total > 0 && (all.dataset.show === 'all' ||
          window.ReadingSchedule.readingNow(book, bundle.sessions[id], section.label, baselines[id], today))) {
          const sessions = retained?.filter(row =>
            row.book_id === id && (row.format === 'Audiobooks') === (section.label.trim() === 'Audiobooks'));
          choices.push({ book, label: section.label, sessions, state, baselines,
            forecast: natural.books.find((item) => item.id === id) });
        }
      }
    }
    if (!choices.some(({ book }) => book.id === selectedBook)) {
      selectedBook = choices[0]?.book.id ?? null;
      window.resetChartExpansion();
    }
    if (choices.length) {
      // Every eligible book is listed in place, grouped under its section heading.
      const groups = [];
      for (const choice of choices) {
        if (groups.at(-1)?.label !== choice.label) groups.push({ label: choice.label, items: [] });
        groups.at(-1).items.push(choice);
      }
      bookControl.replaceChildren(...groups.map(({ label, items }, index) => {
        const group = document.createElement('div');
        const heading = text('h4', label);
        heading.id = `chart-book-group-${index}`;
        group.className = 'chart-book-group';
        group.setAttribute('role', 'group');
        group.setAttribute('aria-labelledby', heading.id);
        group.append(heading, ...items.map(({ book }) => {
          const button = text('button', `${book.number}. ${book.title}`);
          button.type = 'button';
          button.className = 'chart-book-option';
          if (book.id === selectedBook) button.setAttribute('aria-current', 'true');
          button.addEventListener('click', () => {
            if (selectedBook !== book.id) { selectedBook = book.id; window.resetChartExpansion(); }
            closeBookMenu();
            bookToggle.focus({ preventScroll: true });
            window.renderCharts();
          });
          return button;
        }));
        return group;
      }));
      const selected = choices.find(({ book }) => book.id === selectedBook);
      const bookIdentity = JSON.stringify([identity, selected.label, selected.book.id]);
      if (bookIdentity !== chartIdentity) {
        window.resetChartExpansion();
        chartIdentity = bookIdentity;
        lineHint.textContent = '';
      }
      chartTrial = selected.forecast.remaining > 0 ? trials.get(selected.label.trim()) : null;
      const format = chartTrial && natural.formats.find(({ label }) => label === selected.label.trim());
      const trial = format && window.ReadingProjection.flatPace(format,
        selected.state, window.ReadingSchedule.today(), natural.horizon, chartTrial.pace).get(selected.forecast.id);
      let trialEnd = trial?.finish;
      if (trial && trialEnd == null && chartTrial.shown && chartTrial.pace > 0 && format.available) {
        const stream = format.streams.find(({ split, members }) => split && members.some(({ id }) => id === selected.forecast.id));
        if (stream) {
          // A trial still uses the shared stream. Preserve its natural chart window
          // even if the selected book's own sampled projection finishes sooner.
          const last = stream.members.reduce((a, b) => a.remaining >= b.remaining ? a : b);
          const { fin } = format.books.find(({ id }) => id === last.id);
          trialEnd = fin.late ?? fin.likely ?? parseDate(natural.horizon);
        }
      }
      if (trial) lineHint.textContent = '';
      lineControls.hidden = false;
      chartContainer.replaceChildren(chart(selected, trial, trialEnd, bundle.sessions[selected.book.id.trim()]));
      if (restoreFocus) chartContainer.querySelector('svg').focus({ preventScroll: true });
      bookSummary.textContent = bookSummary.title = selected.book.title;
    } else {
      lineControls.hidden = true;
      linePicker.open = false;
      lineHint.textContent = '';
      chartContainer.replaceChildren(text('p', bundle ? 'No currently reading books. Tap Reading Now in the chart menu\'s Book section to switch to All.' : 'Import a bundle to see charts.'));
      bookControl.replaceChildren(text('p', 'No books available in this view.'));
      bookSummary.textContent = 'No book selected';
      bookSummary.removeAttribute('title');
      forecastContent.replaceChildren();
      scheduleContent.textContent = '';
    }
    projectionToggle.checked = visible.has('projection');
    planToggle.checked = visible.has('planned');
    document.querySelector('#chart-projection-summary').textContent = projectionToggle.checked ? 'On' : 'Off';
    exploreToggle.disabled = !choices.length;
    resetView.disabled = !choices.length;
    for (const button of lineButtons) {
      const key = button.dataset.chartLine;
      button.setAttribute('aria-pressed', String(key === 'trial' ? !!chartTrial?.shown : visible.has(key)));
    }
    if (updateMetrics && (dialog.open || wideMetrics.matches)) renderMetrics();
  };
  all.addEventListener('click', () => {
    const showAll = all.dataset.show !== 'all';
    all.dataset.show = showAll ? 'all' : 'reading';
    all.textContent = showAll ? 'All' : 'Reading Now';
    window.renderCharts();
  });
  let chartSize = '';
  const resizeCharts = () => {
    const size = `${chartContainer.clientWidth}:${chartHeight()}`;
    if (chartContainer.clientWidth > 0 && size !== chartSize) {
      chartSize = size;
      window.renderCharts(false);
    }
  };
  const chartObserver = new ResizeObserver(resizeCharts);
  chartObserver.observe(chartContainer);
  chartObserver.observe(lineControls);
  chartObserver.observe(document.querySelector('.tab-bar'));
  window.addEventListener('resize', resizeCharts);

  const action = (label, callback) => { const button = text('button', label); button.type = 'button'; button.addEventListener('click', callback); return button; };
  const metricData = () => {
    const bundle = readBundleData();
    if (!bundle) return null;
    const planned = window.ReadingQuarter.plannedFromBundle(bundle.books);
    const activated = nextMetrics && planned ? window.ReadingQuarter.activate(bundle.books, planned.startDate) : null;
    const state = activated ? { startDate: activated.start, endDate: activated.end, restDays: (scheduleState || loadSchedule(bundle)).restDays.filter((range) => range.end >= activated.start) } : scheduleState || loadSchedule(bundle);
    const sections = activated ? window.ReadingSchedule.sectionsFromBooksFile({ sections: activated.sections }) : sectionsForState(bundle, state);
    const start = nextMetrics && activated ? state.startDate : iso(Math.min(parseDate(state.endDate), Math.max(parseDate(state.startDate), parseDate(window.ReadingSchedule.today()))));
    const days = availableDayCount(start, state.endDate, state.restDays);
    const totals = sections.map((section) => ({ label: section.label, count: section.books.length, remaining: section.books.reduce((sum, book) => sum + book.remaining, 0) }));
    const baselines = activated ? window.ReadingSchedule.calculateBaselines(sections, state.startDate, state.endDate, state.restDays, true)
      : { ...remainingBaselines(bundle), ...state.baselines };
    const pace = activated ? null : window.ReadingSchedule.requiredPace(sections, baselines, window.ReadingSchedule.today(), state.restDays);
    return { bundle, planned, state, sections, totals, days, baselines, pace };
  };

  // Metrics: three short tabs (Overview, Forecast, Timeline) shared by the phone page and the wide panel.
  const DAY_MS = 86400000;
  const METRIC_TABS = ['Overview', 'Forecast', 'Timeline'];
  const node = (tag, className, ...children) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.append(...children);
    return element;
  };
  const sum = (values) => values.reduce((total, value) => total + value, 0);
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const utcDate = (day) => new Date(day * DAY_MS);
  const dateLabel = (value, withYear = value.slice(0, 4) !== window.ReadingSchedule.today().slice(0, 4)) => utcDate(parseDate(value))
    .toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  const amount = (value, audio) => (audio ? window.formatReadingTime(value) : `${formatUnits(value)} pages`);
  const daily = (value, audio) => (audio ? window.formatReadingTime(value).replace(/:00$/, '') : `${formatUnits(value)} pages`);
  const monthStart = (month) => { const date = new Date(0); date.setUTCFullYear(Math.floor(month / 12), month % 12, 1); return Math.round(date.getTime() / DAY_MS); };
  const definitions = (className, rows) => {
    const list = node('dl', className);
    for (const [term, value, late] of rows) {
      const detail = node('dd', late ? 'late' : '', value);
      list.append(node('dt', '', term), detail);
    }
    return list;
  };
  const scheduledBooks = (data) => {
    const reference = nextMetrics ? data.state.startDate : window.ReadingSchedule.today();
    return data.sections.map((section) => ({ section, items: section.books.filter((book) => data.baselines[book.id]).map((book) => {
      const baseline = data.baselines[book.id];
      const from = iso(Math.max(parseDate(baseline.startDate), parseDate(reference)));
      return {
        book, baseline, audio: section.audio,
        daily: data.pace?.[book.id] ?? baseline.dailyTarget,
        days: availableDayCount(from, baseline.deadline, data.state.restDays),
        percent: book.total ? Math.round(book.completed / book.total * 100) : 100,
        started: baseline.startDate <= reference,
        late: baseline.deadline > data.state.endDate,
      };
    }) }));
  };
  const overviewTab = (data, groups) => {
    const { state, totals, days } = data;
    const items = groups.flatMap((group) => group.items);
    const active = items.filter((item) => item.started && item.book.remaining > 0);
    const pages = sum(active.filter((item) => !item.audio).map((item) => item.daily));
    const listening = sum(active.filter((item) => item.audio).map((item) => item.daily));
    const view = [node('p', 'metrics-today', nextMetrics ? 'First day' : 'Today',
      node('b', '', `${formatUnits(pages)} pages · ${daily(listening, true)}`),
      node('span', '', `across ${plural(active.length, 'book')} ${nextMetrics ? 'on the first day' : 'in progress'}`))];
    const natural = nextMetrics ? null : forecastModel(data);
    const unknown = natural?.open.some((book) => book.status === 'unknown');
    const late = natural?.late || [];
    const callout = node('div', `metrics-callout ${late.length || unknown ? 'bad' : 'ok'}`, node('span', '', late.length || unknown ? '⚠' : '✓'),
      node('div', '', !natural ? 'Baseline schedule only. Forecast starts when this plan begins.'
        : unknown ? 'Not enough history or progress to assess every deadline.'
          : late.length ? `Forecast deadline risk: ${late.map(({ title }) => title).join(', ')}.`
            : `Forecast: ${STATUS[natural.status]}. Estimated plan finish ${fd(natural.finish)}; not a guarantee.`));
    callout.firstChild.setAttribute('aria-hidden', 'true');
    view.push(callout);
    const pageTotals = totals.filter((item) => item.label !== 'Audiobooks');
    const audioTotal = totals.find((item) => item.label === 'Audiobooks');
    const stat = (value, label) => node('div', '', node('b', '', value), node('span', '', label));
    view.push(node('div', 'metrics-stats', stat(String(sum(pageTotals.map((item) => item.remaining))), 'pages left'),
      stat(window.formatReadingTime(audioTotal?.remaining || 0), 'listening left'), stat(String(days), nextMetrics ? 'reading days' : 'reading days left')));
    view.push(node('h3', '', 'Required pace per format'));
    const pace = (item) => (days ? item.remaining / days : 0);
    const peak = Math.max(0, ...pageTotals.map(pace));
    const endName = nextMetrics || data.bundle.plan.end_label !== 'Target finish date' ? 'plan end' : 'target finish date';
    for (const item of totals) {
      const audio = item.label === 'Audiobooks';
      const reference = audio ? pace(item) : peak;
      const last = groups.find((group) => group.section.label === item.label)?.items.map(({ baseline }) => baseline.deadline).sort().at(-1);
      const difference = last ? parseDate(last) - parseDate(state.endDate) : 0;
      const finish = !last ? 'No scheduled books' : difference === 0 ? `Baseline finishes on the ${endName}`
        : difference < 0 ? `Baseline finishes ${plural(-difference, 'day')} early` : `Baseline finishes ${plural(difference, 'day')} after the ${endName}`;
      const bar = node('span', 'metrics-bar', node('i'));
      bar.firstChild.style.width = `${reference ? pace(item) / reference * 100 : 0}%`;
      view.push(node('div', 'metrics-format', node('div', '', node('span', '', item.label), node('b', '', `${daily(pace(item), audio)}/day`)),
        bar, node('small', difference > 0 ? 'late' : '', `${finish} · ${amount(item.remaining, audio)} left`)));
    }
    return view;
  };
  // Month ticks between two day numbers, thinned so that even a decades-long span keeps about five labels.
  const monthTicks = (first, last) => {
    const firstDate = utcDate(first), lastDate = utcDate(last - 1);
    const startMonth = firstDate.getUTCFullYear() * 12 + firstDate.getUTCMonth() + (firstDate.getUTCDate() > 1 ? 1 : 0);
    const span = lastDate.getUTCFullYear() * 12 + lastDate.getUTCMonth() - startMonth;
    let step = Math.max(1, Math.ceil((span + 1) / 5));
    if (step > 12) step = Math.ceil(step / 12) * 12;
    const ticks = [];
    for (let month = startMonth; month <= startMonth + span; month += step) {
      const date = utcDate(monthStart(month));
      ticks.push({ day: monthStart(month), label: step >= 12 ? String(date.getUTCFullYear())
        : date.toLocaleDateString('en-US', { month: 'short', ...(span >= 12 ? { year: '2-digit' } : {}), timeZone: 'UTC' }) });
    }
    return ticks;
  };

  const RANK = { done: 0, safe: 1, tight: 2, risk: 3, late: 4, unknown: 5 };
  const STATUS = { done: 'Done', safe: 'On track', tight: 'Probably on time', risk: 'At risk', late: 'Late', unknown: 'Unknown' };
  // safe: the slow scenario makes it · tight: the likely pace does · risk: only the fastest does · late: none do.
  const statusOf = (due, fin) => (fin.likely === null && fin.early === null ? 'unknown'
    : fin.late !== null && fin.late <= due ? 'safe' : fin.likely !== null && fin.likely <= due ? 'tight'
    : fin.early !== null && fin.early <= due ? 'risk' : 'late');
  const worst = (list) => list.reduce((status, item) => (RANK[item.status] > RANK[status] ? item.status : status), 'done');
  const forecastModel = (data) => {
    const { state, sections, bundle, baselines } = data;
    const today = window.ReadingSchedule.today();
    const natural = window.ReadingProjection.fromBundle({ bundle, sections, state, today });
    const books = natural.books.map((book) => {
      const due = parseDate(baselines[book.id]?.deadline || state.endDate);
      return { ...book, due, status: !book.remaining ? 'done' : statusOf(due, book.fin) };
    });
    const open = books.filter((book) => book.remaining > 0);
    return { ...natural, books, open, status: worst(books),
      late: open.filter(({ status, fin, due }) => status !== 'unknown' && (fin.likely === null || fin.likely > due)).sort((a, b) => a.due - b.due),
      finish: open.some((book) => book.fin.likely === null) ? null : Math.max(parseDate(today), ...open.map((book) => book.fin.likely)) };
  };
  const fd = (day, withYear) => (day === null ? 'unknown' : dateLabel(iso(day), withYear));
  const rangeLabel = (a, b) => {
    if (a === null) return 'unknown';
    if (b === null) return `${fd(a)} – unknown (forecast horizon)`;
    if (a === b) return fd(a);
    const first = utcDate(a), last = utcDate(b);
    return first.getUTCMonth() === last.getUTCMonth() && first.getUTCFullYear() === last.getUTCFullYear() ? `${fd(a)}–${last.getUTCDate()}` : `${fd(a)} – ${fd(b)}`;
  };
  const badge = (status, label) => node('span', `forecast-badge st-${status}`, label);
  const ledgerDates = (label, before, after, beforeText = 'Unknown', afterText = beforeText) => {
    const date = (day, fallback) => {
      if (day == null) return fallback;
      const time = node('time', '', fd(day));
      time.dateTime = iso(day);
      return time;
    };
    const change = before !== after || (after == null && beforeText !== afterText);
    return node('div', '', node('dt', '', label), node('dd', 'forecast-date',
      ...(change ? [node('span', 'forecast-previous', date(before, beforeText)), ' → '] : []),
      node('strong', '', date(after, afterText))));
  };
  const forecastTab = (data, prefix) => {
    if (nextMetrics) return [text('p', 'The forecast starts once this plan begins. Switch back to the current plan to see it.')];
    const { state, bundle, sections, baselines } = data;
    const today = window.ReadingSchedule.today();
    const model = window.ReadingProjection.fromBundle({ bundle, sections, state, today });
    const formats = model.formats.filter((format) => format.books.length);
    if (!formats.length) return [text('p', 'No scheduled books.')];
    const partner = !!window.ReadingPartnerFrame;
    const retained = window.forecastReadingSessions(bundle);
    const logged = new Map(bundle.books.sections.flatMap((section) => section.books.map((raw) => {
      const id = raw.id.trim(), label = section.label.trim(), audio = label === 'Audiobooks';
      const end = audio ? raw.end_time_seconds ?? raw.duration_seconds ?? raw.pages : raw.end_page ?? raw.pages;
      const sessions = (retained ? retained.filter((row) => row.book_id === id && row.format === label) : bundle.sessions[id] || [])
        .filter((row) => !row.deleted && row.date <= today).sort((a, b) => a.date.localeCompare(b.date));
      const start = sessions.find((row) => (audio ? row.time_listened_seconds : row.pages_read) > 0);
      const finish = sessions.find((row) => (audio ? row.current_time_seconds ?? end - row.remaining_time_seconds : row.current_page) >= end);
      return [id, { start: start ? parseDate(start.date) : null, finish: finish ? parseDate(finish.date) : null }];
    })));
    const { flatPace, flatObservedPace } = window.ReadingProjection;
    const observedDates = new Map(formats.map((format) => [format.label, flatObservedPace(format, state, today, model.horizon)]));
    const ledger = node('div', 'forecast-ledger');
    const chips = node('div', 'forecast-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Formats');
    const show = (format) => {
      forecastFormat = format.label;
      [...chips.children].forEach((chip, index) => chip.setAttribute('aria-pressed', String(formats[index] === format)));
      const summary = node('div', 'forecast-summary');
      summary.setAttribute('role', 'status');
      summary.setAttribute('aria-atomic', 'true');
      const rows = node('div', 'forecast-rows');
      const comparison = node('p', 'forecast-comparison', 'My pace → What if');
      const scale = format.audio ? 60 : 1, unit = format.audio ? 'minutes' : 'pages';
      const initial = format.pace > 0 ? Math.max(1, Math.round(format.pace / scale)) : 0;
      const max = Math.max(format.audio ? 360 : 300, Math.ceil(format.pace / scale));
      const unfinished = format.books.some((book) => book.remaining > 0);
      const current = () => (trials.get(format.label)?.pace ?? initial * scale) / scale;
      const input = node('input');
      const error = node('p', 'forecast-error');
      error.id = `${prefix}-pace-error`;
      error.hidden = true;
      error.setAttribute('role', 'status');
      Object.assign(input, { id: `${prefix}-pace`, type: 'number', min: '0', max: String(max), step: '1',
        required: true, inputMode: 'numeric', disabled: partner, value: current() });
      input.setAttribute('aria-label', `${format.label} pace in ${unit} per reading day`);
      input.setAttribute('aria-describedby', error.id);
      const reset = action('Back to my pace', () => {
        if (reset.getAttribute('aria-disabled') === 'true') return;
        trials.delete(format.label);
        input.value = initial;
        refresh();
      });
      reset.className = 'forecast-reset';
      const setError = (invalid) => {
        if (invalid) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
        error.hidden = !invalid;
        error.textContent = invalid ? `Enter a whole number from 0 to ${max}.` : '';
        reset.setAttribute('aria-disabled', String(!invalid && !trials.has(format.label)));
      };
      const refresh = () => {
        setError(false);
        refill();
        window.renderCharts(false);
      };
      const setPace = () => {
        if (partner) return;
        if (!input.validity.valid) { setError(true); return; }
        trials.set(format.label, { pace: input.valueAsNumber * scale, shown: trials.get(format.label)?.shown ?? true });
        refresh();
      };
      input.addEventListener('input', setPace);
      const step = (direction) => {
        const control = action(direction < 0 ? '−' : '+', () => {
          const next = Math.min(max, Math.max(0, current() + direction));
          if (next === current() && input.validity.valid) return;
          input.value = next;
          setPace();
        });
        control.setAttribute('aria-label', direction < 0 ? 'Decrease pace' : 'Increase pace');
        return control;
      };
      const refill = () => {
        const results = formats.map((item) => {
          const trial = trials.get(item.label);
          const before = observedDates.get(item.label);
          const after = trial ? flatPace(item, state, today, model.horizon, trial.pace) : before;
          return item.books.map((book) => {
            const record = logged.get(book.id);
            const due = parseDate(baselines[book.id]?.deadline || state.endDate);
            const start = (book.completed > 0 ? record?.start : before.get(book.id)?.start) ?? null;
            const nextStart = book.completed > 0 ? start : after.get(book.id)?.start ?? null;
            const finish = (book.remaining > 0 ? before.get(book.id)?.finish : record?.finish) ?? null;
            const nextFinish = book.remaining > 0 ? after.get(book.id)?.finish ?? null : finish;
            return { book, due, start, nextStart, finish, nextFinish };
          });
        });
        const items = results[formats.indexOf(format)], allBooks = results.flat();
        const onTime = (list) => list.filter(({ nextFinish, due }) => nextFinish != null && nextFinish <= due).length;
        const open = items.filter(({ book }) => book.remaining > 0);
        const trial = trials.get(format.label), paused = trial?.pace === 0;
        comparison.hidden = !trial;
        const last = (key) => open.length && open.every((item) => item[key] != null) ? Math.max(...open.map((item) => item[key])) : null;
        const before = last('finish'), after = last('nextFinish');
        const change = before == null || after == null ? null : before - after;
        const shift = !trial || change == null ? '' : change === 0 ? 'Same finish date'
          : `${plural(Math.abs(change), 'day')} ${change > 0 ? 'sooner' : 'later'}`;
        summary.replaceChildren(
          node('div', '', node('span', '', 'Last book finishes'), node('b', '', !unfinished ? 'Done' : paused ? 'Paused' : after == null ? 'Unknown' : fd(after)),
            ...(shift ? [node('small', '', shift)] : [])),
          node('div', '', node('span', '', 'On time'), node('b', '', `${onTime(items)}/${items.length}`),
            ...(allBooks.length !== items.length ? [node('small', '', `${onTime(allBooks)}/${allBooks.length} overall`)] : [])));
        rows.replaceChildren(...items.map(({ book, due, start, nextStart, finish, nextFinish }) => {
          const late = nextFinish != null && nextFinish > due;
          const status = nextFinish == null ? !book.remaining ? 'Done' : paused ? 'Paused' : 'Unknown'
            : late ? `${nextFinish - due} d late` : 'On time';
          const startText = book.completed ? 'Started' : 'Unknown', finishText = book.remaining ? 'Unknown' : 'Done';
          return node('article', 'forecast-row',
            node('div', 'forecast-row-heading', node('h4', '', book.title), badge(late ? 'late' : nextFinish != null ? 'safe' : 'unknown', status)),
            node('dl', 'forecast-dates',
              ledgerDates('Start', start, nextStart, startText, paused && !book.completed ? 'Paused' : startText),
              ledgerDates('Finish', finish, nextFinish, finishText, paused && book.remaining ? 'Paused' : finishText),
              ledgerDates('Due', due, due)));
        }));
      };
      setError(false);
      refill();
      const observed = [format.pace > 0 ? `My pace: ${Math.round(format.pace / scale * 10) / 10} ${unit} / reading day` : '',
        !format.available ? format.limitation : ''].filter(Boolean).join(' · ');
      const label = node('label', '', partner ? 'Observed pace' : 'Try a pace');
      label.htmlFor = input.id;
      const controls = node('div', 'forecast-pace', node('div', 'forecast-pace-heading', label, ...(!partner ? [reset] : [])),
        node('div', 'forecast-stepper', ...(!partner ? [step(-1), input, step(1)] : [input]), node('span', '', `${unit} / reading day`)),
        node('p', 'forecast-observed', observed), error);
      ledger.replaceChildren(...(unfinished ? [controls] : []), summary, comparison, rows);
    };
    const names = { 'Physical books': 'Physical', 'Digital books': 'Digital', Audiobooks: 'Audio' };
    for (const format of formats) {
      const chip = action(names[format.label] || format.label, () => show(format));
      chip.setAttribute('aria-label', format.label);
      chips.append(chip);
    }
    show(formats.find(({ label }) => label === forecastFormat) || formats[0]);
    const details = node('details', 'forecast-how', node('summary', '', 'Forecast details'),
      node('p', '', 'Both sets of dates use a steady pace, skip rest days and follow plan order. My pace splits reading equally among unfinished books in a simultaneous group. When one finishes, the others share the freed pace. What if splits the pace by remaining work, so group members finish together. What if also appears on charts for this format; Projection still samples reading history. No changes are saved.'));
    return [chips, ledger, details];
  };
  const timelineTab = (data, groups) => {
    const { state } = data;
    const items = groups.flatMap((group) => group.items);
    if (!items.length) return [text('p', 'No scheduled books.')];
    const first = Math.min(parseDate(state.startDate), ...items.map(({ baseline }) => parseDate(baseline.startDate)));
    const natural = nextMetrics ? null : forecastModel(data);
    const last = Math.max(parseDate(state.endDate), ...items.map(({ baseline }) => parseDate(baseline.deadline)),
      ...(natural?.books.flatMap((book) => [book.fin.likely, book.fin.late].filter((day) => day !== null)) || [])) + 1;
    const position = (day) => Math.min(100, Math.max(0, (day - first) / (last - first) * 100));
    const place = (element, from, to) => {
      element.style.left = `${position(from)}%`;
      if (to !== undefined) element.style.width = `${Math.max(0, position(to) - position(from))}%`;
      return element;
    };
    const axis = node('div', 'metrics-axis');
    for (const tick of monthTicks(first, last)) axis.append(place(node('span', '', tick.label), tick.day));
    axis.setAttribute('aria-hidden', 'true');
    const lines = node('div', 'metrics-lines');
    lines.setAttribute('aria-hidden', 'true');
    for (const range of state.restDays.slice(0, 200)) {
      const from = Math.max(first, parseDate(range.start)), to = Math.min(last, parseDate(range.end) + 1);
      if (from < to) lines.append(place(node('span', 'rest'), from, to));
    }
    const today = parseDate(window.ReadingSchedule.today());
    if (today >= first && today < last) lines.append(place(node('span', 'today'), today));
    lines.append(place(node('span', 'end'), parseDate(state.endDate) + 1));
    const rows = items.map(({ book, baseline, percent, late }) => {
      const bar = place(node('span', `metrics-span${late ? ' late' : ''}`, node('i')), parseDate(baseline.startDate), parseDate(baseline.deadline) + 1);
      bar.firstChild.style.width = `${percent}%`;
      bar.title = `${dateLabel(baseline.startDate)} – ${dateLabel(baseline.deadline)}`;
      const label = node('span', 'label', book.title);
      label.title = book.title;
      const track = node('span', 'track', bar);
      const prediction = natural?.books.find((item) => item.id === book.id);
      if (prediction && prediction.fin.early !== null) {
        const range = place(node('span', 'metrics-prediction'), prediction.fin.early, (prediction.fin.late ?? last - 1) + 1);
        range.title = `Predicted P10–P90 ${rangeLabel(prediction.fin.early, prediction.fin.late)}`;
        track.append(range);
      }
      if (prediction && prediction.fin.likely !== null) {
        const marker = place(node('span', 'metrics-predicted-finish'), prediction.fin.likely);
        marker.title = `Predicted finish ${fd(prediction.fin.likely)}`;
        track.append(marker);
      }
      return node('div', 'metrics-row', label, track);
    });
    const legend = node('div', 'metrics-legend');
    const key = (className, label) => node('span', '', node('i', className), label);
    if (today >= first && today < last) legend.append(key('today', `Today ${dateLabel(window.ReadingSchedule.today())}`));
    legend.append(key('end', `Plan end ${dateLabel(state.endDate)}`));
    if (state.restDays.length) legend.append(key('rest', 'Rest days'));
    legend.append(key('done', 'Done'));
    if (natural) legend.append(key('predicted', 'Predicted P10–P90; mark = median'));
    legend.setAttribute('aria-hidden', 'true');
    const deadlines = [...items].sort((a, b) => a.baseline.deadline.localeCompare(b.baseline.deadline))
      .map(({ book, baseline, late }) => {
        const prediction = natural?.books.find((item) => item.id === book.id);
        return [book.title, `Baseline ${dateLabel(baseline.deadline)}${late ? ' · late' : ''}${prediction ? ` · predicted ${fd(prediction.fin.likely)} · P10–P90 ${rangeLabel(prediction.fin.early, prediction.fin.late)}${prediction.limitation ? ` · ${prediction.limitation}` : ''}` : ''}`, late];
      });
    return [node('div', 'metrics-gantt', axis, lines, ...rows), legend, node('h3', '', 'Baseline and predicted finish'), definitions('metrics-deadlines', deadlines)];
  };
  const fillMetrics = (container, prefix) => {
    container.replaceChildren();
    const plan = document.querySelector(`#${prefix}-plan`);
    plan.replaceChildren();
    plan.removeAttribute('title');
    const data = metricData();
    if (!data) { container.append(text('p', 'Import a bundle to see metrics.')); return; }
    const { state } = data;
    // Compact plan summary beside the title; the full wording stays in the tooltip.
    const readingDays = plural(availableDayCount(state.startDate, state.endDate, state.restDays), 'reading day');
    plan.title = `${nextMetrics ? 'Next plan' : 'Current plan'} · ${dateLabel(state.startDate, true)} – ${dateLabel(state.endDate, true)} · ${readingDays}`;
    plan.append(node('b', '', `${dateLabel(state.startDate)} – ${dateLabel(state.endDate)}`), node('span', '', nextMetrics ? `Next plan · ${readingDays}` : readingDays));
    if (data.planned) {
      const toggle = action(nextMetrics ? 'Show current plan' : `Show next plan — ${data.planned.startDate}`, () => { nextMetrics = !nextMetrics; renderMetrics(); });
      toggle.className = 'metrics-plan-toggle';
      container.append(toggle);
    }
    const tablist = node('div', 'metrics-tabs');
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Metrics views');
    const panel = node('div', 'metrics-view');
    panel.id = `${prefix}-view`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', `${prefix}-tab-${metricsTab}`);
    const select = (tab) => { metricsTab = tab; renderMetrics(); container.querySelector(`#${prefix}-tab-${tab}`)?.focus(); };
    for (const tab of METRIC_TABS) {
      const button = action(tab, () => select(tab));
      button.id = `${prefix}-tab-${tab}`;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(tab === metricsTab));
      button.setAttribute('aria-controls', panel.id);
      button.tabIndex = tab === metricsTab ? 0 : -1;
      button.addEventListener('keydown', (event) => {
        const move = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!move) return;
        event.preventDefault();
        select(METRIC_TABS[(METRIC_TABS.indexOf(tab) + move + METRIC_TABS.length) % METRIC_TABS.length]);
      });
      tablist.append(button);
    }
    const groups = scheduledBooks(data);
    panel.append(...(metricsTab === 'Forecast' ? forecastTab(data, prefix) : metricsTab === 'Timeline' ? timelineTab(data, groups) : overviewTab(data, groups)));
    container.append(tablist, panel);
  };
  const renderMetrics = () => {
    if (dialog.open) fillMetrics(content, 'metrics-page');
    if (wideMetrics.matches) fillMetrics(panelContent, 'metrics-panel');
  };
  document.querySelector('#metrics-open').addEventListener('click', () => { window.closeChartMenu(); nextMetrics = false; dialog.showModal(); renderMetrics(); content.scrollTop = 0; });
  dialog.addEventListener('close', () => menuToggle.focus({ preventScroll: true }));
  close.addEventListener('click', () => dialog.close());
  wideMetrics.addEventListener('change', () => { if (wideMetrics.matches && dialog.open) dialog.close(); renderMetrics(); });
  window.renderCharts();
})();
