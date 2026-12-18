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
  let showProjection = true, showHistory = false;
  const text = (tag, value) => { const element = document.createElement(tag); element.textContent = value; return element; };
  // Same disclosure and drill-in behavior as FermentStation's BatchMenu.
  const menu = document.querySelector('#chart-menu');
  const menuToggle = document.querySelector('#chart-menu-toggle');
  const bookToggle = document.querySelector('#chart-book-toggle');
  const bookMenu = document.querySelector('#chart-book-menu');
  const menuList = document.querySelector('#chart-menu-list');
  const menuTool = document.querySelector('#chart-menu-tool');
  const menuBack = document.querySelector('#chart-menu-back');
  const bookControl = document.querySelector('#chart-book-control');
  const projectionToggle = document.querySelector('#chart-projection-toggle');
  const planToggle = document.querySelector('#chart-plan-toggle');
  const legendPlan = document.querySelector('.chart-legend-plan');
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
    document.querySelector('#chart-menu-title').textContent = { projection: 'Projection and legend' }[view] || '';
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
    menu.hidden = true;
    menuToggle.setAttribute('aria-expanded', 'false');
    showMenuView(null, false);
  };
  menuToggle.addEventListener('click', () => {
    closeBookMenu();
    if (!menu.hidden) { window.closeChartMenu(); menuToggle.focus(); return; }
    menu.hidden = false;
    menuToggle.setAttribute('aria-expanded', 'true');
    menuList.querySelector('button').focus({ preventScroll: true });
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
  document.addEventListener('pointerdown', (event) => {
    if (event.target.closest('#android-select-options')) return;
    if (!menu.hidden && !menu.contains(event.target) && !menuToggle.contains(event.target)) window.closeChartMenu();
    if (!bookMenu.hidden && !bookMenu.contains(event.target) && !bookToggle.contains(event.target)) closeBookMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || dialog.open || !document.querySelector('#android-select-options').hidden) return;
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
  projectionToggle.addEventListener('change', () => { showProjection = projectionToggle.checked; window.renderCharts(); });
  planToggle.addEventListener('change', () => { showHistory = planToggle.checked; window.renderCharts(); });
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
  const axisTicks = (max, limit) => {
    if (!limit) return Array.from({ length: 5 }, (_, index) => max * index / 4);
    const raw = Math.max(1, max) / limit, magnitude = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 1.5, 2, 2.5, 5, 10].map((factor) => factor * magnitude)
      .find((value) => max / value <= limit + 1e-9) ?? 10 * magnitude;
    const values = [];
    for (let value = 0; value <= max + 1e-9; value += step) values.push(Math.round(value * 1e6) / 1e6);
    // Label the total as well when it is far enough from the last round line to stay legible.
    if (max - values.at(-1) >= max * .08) values.push(max);
    return values;
  };
  const svgElement = (tag, attributes = {}, value = '') => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, item] of Object.entries(attributes)) element.setAttribute(key, item);
    element.textContent = value;
    return element;
  };
  // A book without a saved baseline still has its own scheduled window: the same
  // remaining-work plan the Books view shows. Never fall back to plan-wide dates.
  const remainingBaselines = (bundle) => {
    const baselines = {};
    try {
      for (const section of bundle.books.sections) {
        const targets = window.ReadingSchedule.todayReading(bundle.plan, bundle.books, section.label);
        for (const [id, target] of Object.entries(targets)) {
          baselines[String(id).trim()] = { startDate: target.startDate, deadline: target.deadline, dailyTarget: target.dailyTarget };
        }
      }
    } catch {
      // Unreadable plan dates leave the saved baselines as the only schedule.
    }
    return baselines;
  };
  const chart = (book, label, sessions, state, baselines, forecast) => {
    const today = window.ReadingSchedule.today(), day = parseDate(today);
    const audio = label.trim() === 'Audiobooks';
    const progress = units(book, audio);
    const baseline = baselines[String(book.id).trim()];
    const scheduledStart = parseDate(baseline?.startDate || state.startDate);
    const deadline = parseDate(baseline?.deadline || state.endDate);
    const horizon = parseDate(forecast.horizon);
    const ordered = sessions.filter((session) => !session.deleted && parseDate(session.date) <= day)
      .sort((a, b) => parseDate(a.date) - parseDate(b.date));
    const firstSession = ordered.length ? parseDate(ordered[0].date) : scheduledStart;
    // Reserve one supported day for the chart's nonzero-width x axis.
    const start = Math.max(day - 3660, Math.min(scheduledStart, firstSession, horizon - 1));
    const end = Math.max(start + 1, Math.min(horizon, Math.max(deadline, day,
      forecast.projectedDeadline ? parseDate(forecast.projectedDeadline) : forecast.rangeAvailable ? horizon : day,
      forecast.latestDeadline ? parseDate(forecast.latestDeadline) : day)));
    const rest = window.ReadingSchedule.normalizeRestDays(state.restDays);
    const isReadingDay = (day) => !rest.some((range) => range.start <= day && day <= range.end);
    const from = Number(audio ? book.start_time_seconds || 0 : book.start_page ?? 1);
    const endPosition = Number(audio ? book.end_time_seconds ?? book.duration_seconds : book.end_page ?? book.pages);
    const actualOn = (date) => Math.max(0, ...ordered.filter((session) => parseDate(session.date) <= date).map((session) =>
      (audio ? session.current_time_seconds ?? endPosition - session.remaining_time_seconds : session.current_page) - from + (audio ? 0 : 1)));
    const dailyRead = new Map();
    for (const session of ordered) dailyRead.set(parseDate(session.date), (dailyRead.get(parseDate(session.date)) || 0) + Number(audio ? session.time_listened_seconds : session.pages_read));
    const initialDays = scheduledStart < start ? availableDayCount(iso(scheduledStart), iso(start - 1), state.restDays) : 0;
    let plannedDays = initialDays;
    const completed = Math.min(progress.total, Math.max(0, forecast.completed));
    // Freeze the target at the start of today: reading logged today moves Actual only.
    const todayRead = dailyRead.get(day) || 0;
    const completedBefore = Math.min(progress.total, Math.max(0, completed - todayRead));
    const targetRemaining = Math.max(0, progress.total - completedBefore);
    const targetFrom = completedBefore > 0 && day > scheduledStart ? day : scheduledStart;
    const targetDays = availableDayCount(iso(Math.max(day, scheduledStart)), iso(deadline), state.restDays);
    const targetPace = targetDays ? targetRemaining / targetDays : 0;
    let targetSeen = targetFrom < day ? availableDayCount(iso(targetFrom), iso(day - 1), state.restDays) : 0;
    const data = [];
    let daysRemaining = availableDayCount(iso(Math.max(start, scheduledStart)), iso(Math.max(start, deadline)), state.restDays);
    for (let date = start; date <= end; date += 1) {
      const isReading = isReadingDay(date);
      if (date >= scheduledStart && isReading) plannedDays += 1;
      const actual = date < day ? actualOn(date) : forecast.completed;
      const required = date > deadline ? -1 : date < day ? dailyRead.get(date) || 0
        : date >= scheduledStart && isReading && daysRemaining ? Math.ceil((progress.total - actual) / daysRemaining - 1e-9) : 0;
      let target = -1;
      if (date >= day && date >= targetFrom) {
        if (date <= deadline && isReading) targetSeen += 1;
        if (targetRemaining <= 0 || date > deadline) target = progress.total;
        else if (targetPace > 0) target = Math.min(progress.total, completedBefore + Math.ceil(targetPace * targetSeen - 1e-9));
        else target = completedBefore;
      }
      data.push({ date, planned: date > deadline ? progress.total : Math.min(progress.total, Math.ceil((baseline?.dailyTarget || 0) * plannedDays - 1e-9)),
        target, actual, required,
        projection: date >= day ? forecast.atDay(date) : -1,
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
    svg.append(svgElement('desc', {}, `${audio ? 'Time (top); time/day (bottom strip)' : 'Pages (top); pages/day (bottom strip)'}. Daily strip: actual daily reading before today; required pace from today, assuming no further progress, through the deadline. Tap a day to read its target, read and daily amounts.${showHistory ? ' Original plan line shown.' : ''}${showProjection ? ` ${forecast.projectionLabel}. ${forecast.rangeLabel}.` : ''}`));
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
    const plot = svgElement('g', { role: 'img', 'aria-label': `Reading chart for ${book.title}` });
    const description = svg.querySelector('desc');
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
      control.append(svgElement('title', {}, 'Expand chart; activate again to restore the default view.'),
        svgElement('rect', { width: 38, height: 38, rx: 11, fill: '#fff8f0', 'fill-opacity': .9, stroke: '#d6baa1' }),
        svgElement('path', { d: 'M12 26 L26 12 M18 12 H26 V20', fill: 'none', stroke: '#6f4e37', 'stroke-width': 1.8,
          'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
      control.addEventListener('click', (event) => { event.stopPropagation(); expand(panel); });
      control.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (!event.repeat) expand(panel); }
      });
      svg.append(control);
      return control;
    });
    const cappedAxis = dailyAxis(data, day, audio), fullAxis = dailyAxis(data, day, audio, true);
    const defaultHeight = Math.round(Math.max(64, (bottom - top) * .24));
    const mainTickLimit = Math.max(4, Math.min(9, Math.floor((bottom - top - 28) * .8 / 26)));
    let inspected = null;
    const targetHeight = () => expandedPlot ? (bottom - top - 28) * (expandedPlot === 'daily' ? .8 : .2) : defaultHeight;
    const targetAxis = () => expandedPlot === 'daily' ? fullAxis : cappedAxis;
    let displayedHeight = targetHeight(), displayedMax = targetAxis().max;
    const clipId = `chart-daily-clip-${++chartCount}`;
    const mainClipId = `${clipId}-main`;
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
      controls.forEach((control, index) => {
        const pressed = expandedPlot === (index ? 'daily' : 'main');
        const panelTop = index ? stripTop : top, panelBottom = index ? bottom : mainBottom;
        control.setAttribute('transform', `translate(${right - 40} ${Math.max(panelTop + 2, Math.min(panelBottom - 40, panelTop + 8))})`);
        control.setAttribute('aria-pressed', String(pressed));
        control.lastChild.setAttribute('transform', pressed ? 'rotate(180 19 19)' : '');
      });
      const y = (value) => mainBottom - value / Math.max(1, progress.total) * (mainBottom - top);
      const yDaily = (value) => bottom - value / dailyScale.max * stripHeight;
      const formatValue = (value) => audio ? window.formatReadingTime(value) : String(value);
      const mainTicks = axisTicks(progress.total, expandedPlot === 'main' ? mainTickLimit : 0);
      for (const value of mainTicks) {
        plot.append(svgElement('line', { x1: left, x2: right, y1: y(value), y2: y(value), stroke: '#d6baa1' }),
          svgElement('text', { x: 8, y: y(value) + 4, fill: '#6f4e37', 'font-size': 11, class: 'chart-left-tick' }, formatValue(Math.ceil(value - 1e-9))));
      }
      for (const value of dailyScale.ticks) {
        plot.append(svgElement('line', { x1: left, x2: right, y1: yDaily(value), y2: yDaily(value), stroke: '#d6baa1' }),
          svgElement('text', { x: 8, y: yDaily(value) + 4, fill: '#b56b3c', 'font-size': 11, class: 'chart-daily-tick' }, formatValue(Math.round(value))));
      }
      const points = (key, values = data, scale = y) => values.filter((item) => item[key] >= 0).map((item) => `${x(item.date)},${scale(item[key])}`).join(' ');
      const band = data.filter((item) => item.lower >= 0 && item.upper >= 0);
      if (showProjection && band.length) plot.append(svgElement('polygon', { points: `${points('upper', band)} ${points('lower', [...band].reverse())}`,
        fill: '#7c3aed', opacity: .19, 'clip-path': `url(#${mainClipId})` }));
      const clip = svgElement('clipPath', { id: clipId });
      clip.append(svgElement('rect', { x: left, y: stripTop - 1, width: right - left, height: stripHeight + 1 }));
      plot.append(clip);
      const mainClip = svgElement('clipPath', { id: mainClipId });
      mainClip.append(svgElement('rect', { x: left, y: top - 1, width: right - left, height: mainBottom - top + 2 }));
      plot.append(mainClip);
      const series = [
        ...(showHistory ? [['planned', '#6f4e37']] : []),
        ['target', '#2a6f97'],
        ['actual', '#3d6b4f'],
        ['required', '#b56b3c', yDaily],
        ...(showProjection ? [['projection', '#7c3aed']] : []),
      ];
      for (const [key, color, scale] of series) {
        plot.append(svgElement('polyline', { points: points(key, data, scale), fill: 'none', stroke: color, 'stroke-width': key === 'target' ? 3 : 2,
          'clip-path': `url(#${key === 'required' ? clipId : mainClipId})`,
          ...(key === 'projection' ? { 'stroke-dasharray': '4 4' } : key === 'required' ? { 'stroke-dasharray': '7 5' } : {}) }));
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
        fill: '#6f4e37', 'font-size': 11 }, audio ? 'Time' : 'Pages'));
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
        for (const [key, color, scale, panelTop, panelBottom] of [
          ...(showHistory ? [['planned', '#6f4e37', y, top, mainBottom]] : []),
          ['target', '#2a6f97', y, top, mainBottom],
          ['actual', '#3d6b4f', y, top, mainBottom], ...(showProjection ? [['projection', '#7c3aed', y, top, mainBottom]] : []),
          ['required', '#b56b3c', yDaily, stripTop, bottom]]) {
          const cy = scale(chosen[key]);
          if (chosen[key] >= 0 && cy >= panelTop - 1 && cy <= panelBottom + 1) plot.append(svgElement('circle', {
            cx: px, cy, r: 3.2, fill: color, stroke: '#fff8f0', 'stroke-width': 1.2 }));
        }
        const cardX = left + 8, cardTop = (expandedPlot === 'daily' ? stripTop : top) + 8;
        const cardWidth = Math.min(236, Math.max(160, right - left - 20));
        const amount = (value) => formatValue(Math.round(value));
        const totals = [];
        if (chosen.target >= 0) totals.push(`Target ${amount(chosen.target)}`);
        if (chosen.date <= day) totals.push(`Read ${amount(chosen.actual)}`);
        else if (showProjection && chosen.projection >= 0) totals.push(`Projected ${amount(chosen.projection)}`);
        const lines = [dateLabel(iso(chosen.date)), ...(totals.length ? [totals.join(' · ')] : []),
          ...(showHistory && chosen.planned >= 0 ? [`Plan ${amount(chosen.planned)}`] : []),
          ...(chosen.required < 0 ? [] : [chosen.date < day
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

  window.renderCharts = () => {
    const restoreFocus = document.activeElement?.matches('.reading-chart-plot');
    disposeChart();
    cancelAnimationFrame(chartFrame);
    const bundle = readBundleData();
    const choices = [];
    const retained = bundle && window.forecastReadingSessions(bundle);
    if (bundle) {
      const state = scheduleState || loadSchedule(bundle);
      const baselines = { ...remainingBaselines(bundle), ...state.baselines };
      const today = window.ReadingSchedule.today();
      const natural = window.ReadingProjection.fromBundle({ bundle, sections: sectionsForState(bundle, state), state, today });
      for (const section of bundle.books.sections) for (const book of section.books) {
        const progress = units(book, section.label.trim() === 'Audiobooks');
        const baseline = baselines[String(book.id).trim()];
        const readingToday = progress.remaining > 0 && baseline && baseline.startDate <= today && today <= baseline.deadline;
        if (progress.total > 0 && (all.dataset.show === 'all' || readingToday)) {
          const sessions = retained ? retained.filter(row =>
            row.book_id === book.id.trim() && (row.format === 'Audiobooks') === (section.label.trim() === 'Audiobooks'))
            : bundle.sessions[String(book.id).trim()] || [];
          choices.push({ book, label: section.label, sessions, state, baselines,
            forecast: natural.books.find((item) => item.id === String(book.id).trim()) });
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
      const identity = JSON.stringify([bundle.lineage || [bundle.plan.start_date, bundle.plan.end_date], selected.label, selected.book.id]);
      if (identity !== chartIdentity) { window.resetChartExpansion(); chartIdentity = identity; }
      chartContainer.replaceChildren(chart(selected.book, selected.label, selected.sessions, selected.state, selected.baselines, selected.forecast));
      if (restoreFocus) chartContainer.querySelector('svg').focus({ preventScroll: true });
      document.querySelector('#chart-book-summary').textContent = selected.book.title;
    } else {
      chartContainer.replaceChildren(text('p', bundle ? 'No currently reading books. Tap Reading Now in the chart menu\'s Book section to switch to All.' : 'Import a bundle to see charts.'));
      bookControl.replaceChildren(text('p', 'No books available in this view.'));
      document.querySelector('#chart-book-summary').textContent = 'No book selected';
      forecastContent.replaceChildren();
      scheduleContent.textContent = '';
    }
    document.querySelector('#chart-projection-summary').textContent = showProjection ? 'On' : 'Off';
    exploreToggle.disabled = !choices.length;
    resetView.disabled = !choices.length;
    legendPlan.hidden = !showHistory;
    if (dialog.open || wideMetrics.matches) renderMetrics();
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
      window.renderCharts();
    }
  };
  const chartObserver = new ResizeObserver(resizeCharts);
  chartObserver.observe(chartContainer);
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
    const natural = nextMetrics ? null : forecastModel(data, {});
    const unknown = natural?.open.some((format) => format.status === 'unknown');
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

  // Forecast: "am I on track?" per format, then per book. Each format reads its books one after another in plan
  // order (a simultaneous group is one stream with one deadline) at the format's recent pace, or at a what-if pace.
  let forecastOverrides = {};
  let forecastDrill = null;
  const LAST_DAY = parseDate('9999-12-31');
  // The day on which `count` reading days starting at `from` are used up, skipping rest ranges arithmetically.
  const nthReadingDay = (from, count, rest) => {
    let day = from - 1, left = count;
    for (const range of rest) {
      if (range.end <= day) continue;
      const gap = range.start - day - 1;
      if (gap >= left) return day + left;
      left -= Math.max(0, gap);
      day = range.end;
    }
    return day + left;
  };
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attributes, label) => {
    const element = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    if (label !== undefined) element.textContent = label;
    return element;
  };
  const RANK = { done: 0, safe: 1, tight: 2, risk: 3, late: 4, unknown: 5 };
  const STATUS = { done: 'Done', safe: 'On track', tight: 'Probably on time', risk: 'At risk', late: 'Late', unknown: 'Unknown' };
  // safe: the slow scenario makes it · tight: the likely pace does · risk: only the fastest does · late: none do.
  const statusOf = (due, fin) => (fin.likely === null && fin.early === null ? 'unknown'
    : fin.late !== null && fin.late <= due ? 'safe' : fin.likely !== null && fin.likely <= due ? 'tight'
    : fin.early !== null && fin.early <= due ? 'risk' : 'late');
  const worst = (list) => list.reduce((status, item) => (RANK[item.status] > RANK[status] ? item.status : status), 'done');
  const flat = (value) => ({ low: value, likely: value, high: value });
  const isLate = (book) => !book.done && book.status !== 'unknown' && (book.fin.likely === null || book.fin.likely > book.due);
  const onTimeOf = (books) => books.filter((book) => book.done || (book.status !== 'unknown' && !isLate(book))).length;
  const forecastModel = (data, overrides = forecastOverrides) => {
    const { state, sections, bundle, baselines } = data;
    const today = parseDate(window.ReadingSchedule.today());
    const planStart = parseDate(state.startDate), planEnd = parseDate(state.endDate);
    const rest = window.ReadingSchedule.normalizeRestDays(state.restDays);
    const naturalModel = window.ReadingProjection.fromBundle({ bundle, sections, state, today: iso(today) });
    const readingDays = (from, to) => (to < from ? 0 : availableDayCount(iso(from), iso(to), state.restDays));
    const finishAfter = (from, days) => {
      if (days <= 0) return from - 1;
      const count = Math.ceil(days - 1e-9);
      if (count > LAST_DAY - from) return null;
      const day = nthReadingDay(from, count, rest);
      return day <= parseDate(naturalModel.horizon) ? day : null;
    };
    const formats = sections.filter((section) => section.books.length).map((section) => {
      const history = naturalModel.formats.find((format) => format.label === section.label);
      const { log } = history;
      const from = Math.max(planStart, today + 1);
      const paces = { w: history.pace };
      const natural = flat(history.pace);
      const formatPace = overrides[section.label] ?? null;
      const hypothetical = formatPace !== null || section.books.some((book) => overrides[`b:${book.id}`] !== undefined);
      const groupOf = new Map();
      for (const group of window.ReadingSchedule.activeGroups(section)) for (const number of group) groupOf.set(number, group);
      const byNumber = new Map(section.books.map((book) => [book.number, book]));
      const deadline = (book) => {
        const baseline = baselines[book.id] || baselines[String(book.id).trim()];
        return baseline ? parseDate(baseline.deadline) : planEnd;
      };
      const streams = [], seen = new Set();
      for (const book of section.books) {
        const group = groupOf.get(book.number);
        if (group && seen.has(group)) continue;
        if (group) seen.add(group);
        const members = (group || [book.number]).map((number) => byNumber.get(number))
          .map((member) => naturalModel.books.find((item) => item.id === member.id));
        const key = `b:${String(book.id).trim()}`;
        const pace = overrides[key] ?? formatPace;
        streams.push({ key, label: members.map((member) => member.title).join(' + '), group: members.length > 1, members,
          audio: section.audio, paces, due: Math.max(...members.map(deadline)), remaining: sum(members.map((member) => Math.max(0, member.remaining))),
          pace: pace === null ? natural : flat(pace), overridden: hypothetical, fin: {} });
      }
      // Sequential queue: a stream finishes once every stream before it and its own work are read.
      for (const [scenario, speed] of [['early', 'high'], ['likely', 'likely'], ['late', 'low']]) {
        let days = 0, stalled = false;
        for (const stream of streams) {
          if (stream.remaining > 0) {
            if (stream.pace[speed] > 0) days += stream.remaining / stream.pace[speed];
            else stalled = true;
          }
          stream.fin[scenario] = stalled ? null : finishAfter(from, days);
        }
      }
      let queued = 0;
      for (const stream of streams) {
        if (!hypothetical) stream.fin = stream.members.find((member) => member.remaining > 0)?.fin || stream.members[0].fin;
        queued += stream.remaining;
        const days = readingDays(from, stream.due);
        stream.need = stream.remaining <= 0 ? 0 : days ? queued / days : Infinity;
        stream.status = stream.remaining <= 0 ? 'done' : !hypothetical && !history.available ? 'unknown' : statusOf(stream.due, stream.fin);
        stream.books = stream.members.map((member) => ({ id: member.id, title: member.title, due: deadline(member), fin: member.remaining <= 0 ? member.fin : stream.fin, format: section.label, limitation: history.limitation,
          done: member.remaining <= 0, status: member.remaining <= 0 ? 'done' : stream.status === 'unknown' ? 'unknown' : statusOf(deadline(member), stream.fin) }));
      }
      const open = streams.filter((stream) => stream.remaining > 0);
      const latest = (key) => (open.some((stream) => stream.fin[key] === null) ? null : Math.max(from - 1, ...open.map((stream) => stream.fin[key])));
      return { key: section.label, label: section.label, audio: section.audio, log, paces, streams, limitation: history.limitation,
        books: streams.flatMap((stream) => stream.books), remaining: sum(open.map((stream) => stream.remaining)),
        need: Math.max(0, ...streams.map((stream) => stream.need).filter(Number.isFinite)),
        fin: { early: latest('early'), likely: latest('likely'), late: latest('late') },
        status: worst(streams), pace: formatPace === null ? natural : flat(formatPace),
        overridden: hypothetical };
    });
    const books = formats.flatMap((format) => format.books);
    const open = formats.filter((format) => format.remaining > 0);
    return { today, rest, formats, books, open, status: worst(formats), onTime: onTimeOf(books),
      late: books.filter(isLate).sort((a, b) => a.due - b.due),
      finish: open.some((format) => format.fin.likely === null) ? null : Math.max(today, ...open.map((format) => format.fin.likely)) };
  };
  const fd = (day, withYear) => (day === null ? 'unknown' : dateLabel(iso(day), withYear));
  const hm = (seconds) => {
    const minutes = Math.round(seconds / 60), hours = Math.floor(minutes / 60), rest = minutes % 60;
    return hours ? (rest ? `${hours} h ${rest} min` : `${hours} h`) : `${rest} min`;
  };
  const paceText = (value, audio) => (audio ? hm(value) : `${Math.round(value * 10) / 10} p`);
  const rangeLabel = (a, b) => {
    if (a === null) return 'unknown';
    if (b === null) return `${fd(a)} – unknown (forecast horizon)`;
    if (a === b) return fd(a);
    const first = utcDate(a), last = utcDate(b);
    return first.getUTCMonth() === last.getUTCMonth() && first.getUTCFullYear() === last.getUTCFullYear() ? `${fd(a)}–${last.getUTCDate()}` : `${fd(a)} – ${fd(b)}`;
  };
  const deltaText = (item) => (item.done || item.remaining <= 0 ? 'Done' : item.fin.likely === null ? 'Unknown'
    : item.fin.likely === item.due ? 'On time' : item.fin.likely < item.due ? `${item.due - item.fin.likely} d early` : `${item.fin.likely - item.due} d late`);
  const sliderMax = (item) => {
    const top = Math.max(Number.isFinite(item.need) ? 3 * item.need : 0, 1.6 * item.paces.w, item.audio ? 600 : 5);
    return item.audio ? Math.ceil(top / 600) * 600 : Math.ceil(top / 5) * 5;
  };
  const badge = (status, label) => node('span', `forecast-badge st-${status}`, label);
  const arcPath = (cx, cy, r, from, to) => {
    const point = (angle) => [cx + r * Math.sin(angle * Math.PI / 180), cy - r * Math.cos(angle * Math.PI / 180)].map((value) => value.toFixed(1));
    const [x0, y0] = point(from), [x1, y1] = point(to);
    return `M${x0} ${y0} A${r} ${r} 0 0 1 ${x1} ${y1}`;
  };
  // One arc segment per book, earliest deadline on the left; inside a format the other formats fade out.
  const forecastGauge = (model, focus) => {
    const list = [...model.books].sort((a, b) => a.due - b.due), n = list.length, cx = 150, cy = 140, r = 110;
    const span = 180 / n, gap = Math.min(1.6, span / 4);
    const dial = svg('svg', { viewBox: '0 18 300 148', class: 'forecast-dial', role: 'img', 'aria-label': `${model.onTime} of ${n} books on time` });
    list.forEach((book, index) => {
      const segment = svg('path', { class: `seg st-${book.status}${focus && book.format !== focus ? ' dim' : ''}`,
        d: arcPath(cx, cy, r, -90 + index * span + gap, -90 + (index + 1) * span - gap) });
      segment.append(svg('title', {}, `${book.title}: ${deltaText(book)} (due ${fd(book.due)})`));
      dial.append(segment);
    });
    const format = focus && model.formats.find((item) => item.key === focus);
    dial.append(svg('text', { class: 'big', x: cx, y: cy - 14, 'text-anchor': 'middle' }, `${model.onTime}/${n}`),
      svg('text', { class: 'mid', x: cx, y: cy + 8, 'text-anchor': 'middle' }, format ? `${onTimeOf(format.books)} of ${format.books.length} in ${format.label.toLowerCase()}` : 'books on time'),
      svg('text', { x: cx - r, y: cy + 20, 'text-anchor': 'middle' }, 'first due'),
      svg('text', { x: cx + r, y: cy + 20, 'text-anchor': 'middle' }, 'last due'));
    const stalled = model.open.find((item) => item.fin.likely === null);
    const done = !model.open.length ? 'Everything is read' : stalled ? `${stalled.label}: finish unknown` : `Estimated finish ${fd(model.finish, true)}`;
    const late = model.late.slice(0, 2).map((book) => `${book.title} (${deltaText(book)})`).join(', ');
    return [dial, node('p', '', badge(model.status, STATUS[model.status]), ` ${done}`),
      node('p', 'sub', model.late.length ? `Forecast risk: ${late}${model.late.length > 2 ? ` +${model.late.length - 2} more` : ''}` : 'Forecast estimates, not guaranteed deadlines')];
  };
  // The last 30 days of reading with the needed pace (dashed) and the weighted recent pace.
  const forecastHistogram = (format, rest) => {
    const W = 320, G = 30, H = 66, T = 8, B = 14, today = parseDate(window.ReadingSchedule.today());
    const days = Array.from({ length: 30 }, (_, index) => today - 30 + index);
    const values = days.map((day) => format.log.get(day) || 0);
    const max = Math.max(...values, format.need, format.paces.w) * 1.12 || 1;
    const width = (W - G) / days.length, y = (value) => T + (H - T - B) * (1 - value / max);
    const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'forecast-hist', role: 'img', 'aria-label': `${format.label}, last 30 days` });
    days.forEach((day, index) => {
      if (!values[index] && rest.some((range) => day >= range.start && day <= range.end)) {
        chart.append(svg('line', { class: 'rest', x1: index * width + 2, x2: (index + 1) * width - 2, y1: H - B, y2: H - B }));
        return;
      }
      const bar = svg('rect', { x: index * width + 1, y: y(values[index]), width: width - 2, height: Math.max(0, H - B - y(values[index])), rx: 1.5 });
      bar.append(svg('title', {}, `${fd(day)}: ${amount(values[index], format.audio)}`));
      chart.append(bar);
    });
    let needY = y(format.need) + 3, youY = y(format.paces.w) + 3;
    if (Math.abs(needY - youY) < 10) {
      const middle = (needY + youY) / 2, up = format.need >= format.paces.w;
      needY = middle + (up ? -5 : 5);
      youY = middle + (up ? 5 : -5);
    }
    chart.append(svg('line', { class: 'need', x1: 0, x2: W - G, y1: y(format.need), y2: y(format.need) }),
      svg('line', { class: 'you', x1: 0, x2: W - G, y1: y(format.paces.w), y2: y(format.paces.w) }),
      svg('text', { class: 'need', x: W - G + 4, y: needY }, 'need'), svg('text', { class: 'you', x: W - G + 4, y: youY }, 'you'),
      svg('text', { x: 0, y: H - 2 }, '30 days ago'), svg('text', { x: W - G, y: H - 2, 'text-anchor': 'end' }, 'yesterday'));
    return chart;
  };
  const forecastTab = (data, prefix) => {
    if (nextMetrics) return [text('p', 'The forecast starts once this plan begins. Switch back to the current plan to see it.')];
    let model = forecastModel(data);
    if (!model.books.length) return [text('p', 'No scheduled books.')];
    if (forecastDrill !== null && !model.formats.some((format) => format.key === forecastDrill)) {
      forecastDrill = model.formats.reduce((pick, format) => (RANK[format.status] > RANK[pick.status] ? format : pick)).key;
    }
    const find = (current, key) => (key.startsWith('b:') ? current.formats.flatMap((format) => format.streams).find((stream) => stream.key === key)
      : current.formats.find((format) => format.key === key));
    // Slots refill in place while a slider moves, so the drag is never interrupted by a re-render.
    const slots = [];
    const slot = (tag, className, fill) => { const element = node(tag, className); slots.push([element, fill]); return element; };
    const refill = () => {
      for (const [element, fill] of slots) {
        const children = fill(model, element);
        if (children !== undefined) element.replaceChildren(...[children].flat());
      }
    };
    const rerender = (change, focus) => {
      change();
      renderMetrics();
      document.querySelector(`#${prefix}-view [data-forecast="${CSS.escape(focus)}"]`)?.focus();
    };
    const button = (className, id, label, onClick) => {
      const element = node('button', className, ...[label].flat());
      element.type = 'button';
      element.dataset.forecast = id;
      element.addEventListener('click', onClick);
      return element;
    };
    const rangeInput = (item, label) => {
      const max = sliderMax(item), input = document.createElement('input');
      Object.assign(input, { type: 'range', min: '0', max: String(max), step: item.audio ? '60' : '0.1' });
      input.value = String(Math.min(max, item.pace.likely));
      input.setAttribute('aria-label', `${label} daily pace`);
      input.addEventListener('input', () => {
        forecastOverrides[item.key] = Number(input.value);
        model = forecastModel(data);
        refill();
      });
      slots.push([input, (current) => { input.setAttribute('aria-valuetext', paceText(find(current, item.key).pace.likely, item.audio)); }]);
      return input;
    };
    const percent = (value, max) => `${Math.min(100, Math.max(0, value / max * 100))}%`;
    const fullSlider = (format) => {
      const max = sliderMax(format), { w } = format.paces;
      const tick = (value, className, label, title) => {
        const element = node('span', `tick ${className}`, node('i'), ...(label ? [node('em', '', label)] : []));
        element.style.left = percent(value, max);
        element.title = title;
        return element;
      };
      const ticks = node('div', 'forecast-ticks',
        tick(w, 'you', 'you', 'Your weighted observed category pace'),
        tick(format.need, 'need', 'need', 'Needed for every deadline'));
      ticks.setAttribute('aria-hidden', 'true');
      return node('div', 'forecast-slider',
        node('div', 'forecast-value', slot('span', '', (current) => paceText(find(current, format.key).pace.likely, format.audio)),
          node('small', '', `${format.audio ? 'listening' : 'pages'} per reading day`)),
        node('div', 'forecast-track', rangeInput(format, format.label), ticks));
    };
    const miniSlider = (stream) => {
      const max = sliderMax(stream), marks = node('span', 'marks', node('i', 'you'), node('i', 'need'));
      marks.children[0].style.left = percent(stream.paces.w, max);
      marks.children[1].style.left = percent(stream.need, max);
      marks.setAttribute('aria-hidden', 'true');
      return node('div', 'forecast-mini', node('span', 'forecast-mini-track', rangeInput(stream, stream.label), marks),
        slot('span', 'value', (current) => paceText(find(current, stream.key).pace.likely, stream.audio)));
    };
    const result = (current, key) => {
      const format = find(current, key);
      if (format.remaining <= 0) return [node('b', 'st-done', 'Done')];
      const late = format.books.filter(isLate);
      const range = format.overridden ? 'Hypothetical: if you keep exactly this pace' : `P10–P90 range ${rangeLabel(format.fin.early, format.fin.late)}. ${format.limitation}`;
      return [node('b', `st-${format.status}`, fd(format.fin.likely)),
        node('span', `st-${format.status}`, format.status === 'unknown' ? 'deadline risk unknown' : late.length ? `${plural(late.length, 'book')} late` : 'estimated on time'),
        node('small', '', `last book done · ${range}${late.length ? ` · first late: ${late[0].title}` : ''}`)];
    };
    const onTimeCount = (key) => (current) => {
      const format = find(current, key);
      return [node('b', `st-${format.status}`, `${onTimeOf(format.books)}/${format.books.length}`), ' on time'];
    };
    const reset = button('forecast-reset', 'reset', 'Reset to my real pace', () => rerender(() => { forecastOverrides = {}; }, 'reset'));
    const how = node('details', 'forecast-how', node('summary', '', 'How is this worked out?'), node('ul', '',
      node('li', '', window.ReadingProjection.fromBundle({ bundle: data.bundle, sections: data.sections, state: data.state, today: window.ReadingSchedule.today() }).formula),
      node('li', '', 'Books follow the plan: each format reads its books one after another in plan order, and each book is checked against its own deadline. A ',
        node('b', '', 'simultaneous group'), ' is read as one stream with one shared deadline.'),
      node('li', '', 'Sliders are hypothetical flat-pace scenarios, not learned forecasts. A format\'s slider sets the daily pace for all of its books. A book\'s slider changes the pace for that book only. Charts, Overview and Timeline always show the natural forecast.'),
      node('li', '', 'At least 7 completed observation days and positive progress are required. Fewer than 30 days is limited history. Future rest days are skipped; forecasts stop at ten calendar years or year 9999.')));
    const gauge = slot('div', 'forecast-gauge', (current) => forecastGauge(current, forecastDrill));
    const view = [gauge];
    if (forecastDrill === null) {
      view.push(node('p', 'forecast-intro', 'Drag to try a pace · tap a format for its books'));
      for (const format of model.formats) {
        view.push(node('section', 'forecast-card',
          node('header', '', node('h4', '', format.label), slot('span', '', (current) => badge(find(current, format.key).status, STATUS[find(current, format.key).status]))),
          forecastHistogram(format, model.rest), fullSlider(format),
          slot('div', 'forecast-result', (current) => result(current, format.key)),
          button('forecast-drill', `drill:${format.key}`, [node('span', '', `${plural(format.books.length, 'book')} · `, slot('span', '', onTimeCount(format.key))), node('span', '', '→')],
            () => rerender(() => { forecastDrill = format.key; forecastOverrides = {}; }, 'back'))));
      }
    } else {
      const format = model.formats.find((item) => item.key === forecastDrill);
      const chips = node('div', 'forecast-chips', ...model.formats.map((item) => {
        const chip = button('', `chip:${item.key}`, item.label, () => rerender(() => { forecastDrill = item.key; forecastOverrides = {}; }, `chip:${item.key}`));
        chip.setAttribute('aria-pressed', String(item.key === format.key));
        return chip;
      }));
      chips.setAttribute('role', 'group');
      chips.setAttribute('aria-label', 'Formats');
      const rows = [...format.streams].sort((a, b) => a.due - b.due).map((stream) => node('div', 'forecast-row',
        node('div', 'top', node('span', 'title', stream.label, ...(stream.group ? [node('span', 'forecast-tag', 'together')] : [])),
          slot('span', '', (current) => { const item = find(current, stream.key); return badge(item.status, deltaText(item)); })),
        slot('div', 'meta', (current) => {
          const item = find(current, stream.key);
          return item.remaining <= 0 ? 'Finished' : `${item.overridden ? 'Hypothetical · ' : ''}due ${fd(item.due)} · likely ${fd(item.fin.likely)}${item.overridden ? '' : ` (${rangeLabel(item.fin.early, item.fin.late)})`}`;
        }),
        ...(stream.remaining > 0 ? [miniSlider(stream)] : [])));
      view.push(button('forecast-back', 'back', '← All formats', () => rerender(() => { forecastDrill = null; forecastOverrides = {}; }, `drill:${format.key}`)),
        chips,
        node('div', 'forecast-dhead', node('h3', '', format.label), slot('span', '', (current) => badge(find(current, format.key).status, STATUS[find(current, format.key).status]))),
        slot('p', 'forecast-sub', (current) => {
          const item = find(current, format.key);
          return `${amount(item.remaining, item.audio)} left · last book ${item.remaining <= 0 ? 'done' : fd(item.fin.likely)} · ${onTimeOf(item.books)} of ${item.books.length} on time${item.overridden ? ' · Hypothetical' : item.limitation ? ` · ${item.limitation}` : ''}`;
        }),
        node('p', 'forecast-intro', 'By deadline · drag a row to change that book\'s pace'),
        node('div', 'forecast-rows', ...rows));
    }
    view.push(reset, how);
    refill();
    return view;
  };
  const timelineTab = (data, groups) => {
    const { state } = data;
    const items = groups.flatMap((group) => group.items);
    if (!items.length) return [text('p', 'No scheduled books.')];
    const first = Math.min(parseDate(state.startDate), ...items.map(({ baseline }) => parseDate(baseline.startDate)));
    const natural = nextMetrics ? null : forecastModel(data, {});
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
