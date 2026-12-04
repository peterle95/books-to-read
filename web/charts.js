// Native-style reading charts and focused metrics; calculations never write plan state.
(() => {
  const { parseDate, iso, availableDayCount, units } = window.ReadingSchedule;
  const all = document.querySelector('#charts-all');
  const chartContainer = document.querySelector('#charts');
  const dialog = document.querySelector('#metrics-dialog');
  const content = document.querySelector('#metrics-content');
  let nextMetrics = false;
  let metricDetail = '';
  const handle = document.createElement('div');
  handle.className = 'metrics-handle';
  handle.setAttribute('aria-hidden', 'true');
  dialog.prepend(handle);
  const close = document.querySelector('#metrics-close');
  let dragStart = null;
  handle.addEventListener('pointerdown', (event) => { dragStart = event.clientY; handle.setPointerCapture(event.pointerId); });
  handle.addEventListener('pointermove', (event) => {
    if (dragStart !== null) dialog.style.transform = `translateY(${Math.max(0, event.clientY - dragStart)}px)`;
  });
  const endDrag = (event) => {
    if (dragStart === null) return;
    const distance = event.clientY - dragStart;
    dragStart = null;
    dialog.style.transform = '';
    if (event.type === 'pointerup' && distance > 120) dialog.close();
  };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  let selectedBook = null;
  let expandedPlot = null, chartFrame = 0;
  window.resetChartExpansion = () => {
    expandedPlot = null;
    cancelAnimationFrame(chartFrame);
  };
  let showProjection = true;
  const text = (tag, value) => { const element = document.createElement(tag); element.textContent = value; return element; };
  // Same disclosure and drill-in behavior as FermentStation's BatchMenu.
  const menu = document.querySelector('#chart-menu');
  const menuToggle = document.querySelector('#chart-menu-toggle');
  const menuList = document.querySelector('#chart-menu-list');
  const menuTool = document.querySelector('#chart-menu-tool');
  const menuBack = document.querySelector('#chart-menu-back');
  const bookControl = document.querySelector('#chart-book-control');
  const projectionToggle = document.querySelector('#chart-projection-toggle');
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
    document.querySelector('#chart-menu-title').textContent = { book: 'Book', projection: 'Projection and legend' }[view] || '';
    if (focus) (view ? menuBack : menu.querySelector(`[data-chart-view="${lastView}"]`))?.focus({ preventScroll: true });
    const to = menu.offsetHeight;
    if (from && to && from !== to && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      menu.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }],
        { duration: 300, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    }
  };
  window.closeChartMenu = () => {
    menu.hidden = true;
    menuToggle.setAttribute('aria-expanded', 'false');
    showMenuView(null, false);
  };
  menuToggle.addEventListener('click', () => {
    if (!menu.hidden) { window.closeChartMenu(); menuToggle.focus(); return; }
    menu.hidden = false;
    menuToggle.setAttribute('aria-expanded', 'true');
    menuList.querySelector('button').focus({ preventScroll: true });
  });
  menu.querySelectorAll('[data-chart-view]').forEach((row) => row.addEventListener('click', () => showMenuView(row.dataset.chartView)));
  menuBack.addEventListener('click', () => showMenuView(null));
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !menuToggle.contains(event.target)
      && !event.target.closest('#android-select-options')) window.closeChartMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || menu.hidden || dialog.open || !document.querySelector('#android-select-options').hidden) return;
    event.preventDefault();
    if (menuView) showMenuView(null);
    else { window.closeChartMenu(); menuToggle.focus({ preventScroll: true }); }
  });
  projectionToggle.addEventListener('change', () => { showProjection = projectionToggle.checked; window.renderCharts(); });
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
  const chart = (book, label, sessions, state, baselines) => {
    const today = window.ReadingSchedule.today(), day = parseDate(today);
    const audio = label.trim() === 'Audiobooks';
    const progress = units(book, audio);
    const forecast = window.ReadingProjection.forecast({ book, sectionLabel: label, sessions, restDays: state.restDays, today });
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
      forecast.projectedDeadline ? parseDate(forecast.projectedDeadline) : forecast.pace > 0 ? horizon : day,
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
    let forecastDays = start > day + 1 ? availableDayCount(iso(day + 1), iso(start - 1), state.restDays) : 0;
    const data = [];
    let daysRemaining = availableDayCount(iso(Math.max(start, scheduledStart)), iso(Math.max(start, deadline)), state.restDays);
    for (let date = start; date <= end; date += 1) {
      const isReading = isReadingDay(date);
      if (date >= scheduledStart && isReading) plannedDays += 1;
      if (date > day && isReading) forecastDays += 1;
      const actual = date < day ? actualOn(date) : forecast.completed;
      const required = date > deadline ? -1 : date < day ? dailyRead.get(date) || 0
        : date >= scheduledStart && isReading && daysRemaining ? Math.ceil((progress.total - actual) / daysRemaining - 1e-9) : 0;
      data.push({ date, planned: date > deadline ? progress.total : Math.min(progress.total, Math.ceil((baseline?.dailyTarget || 0) * plannedDays - 1e-9)),
        actual, required,
        projection: date >= day ? forecast.centralAt(forecastDays) : -1,
        lower: date >= day ? forecast.lowerAt(forecastDays) : -1, upper: date >= day ? forecast.upperAt(forecastDays) : -1 });
      if (date >= scheduledStart && date <= deadline && isReading) daysRemaining -= 1;
    }
    const figure = document.createElement('figure');
    figure.className = 'reading-chart';
    const width = Math.max(280, chartContainer.clientWidth), left = 54, right = width - 12;
    const top = 26;
    // No axis-title row below the dates, so the plot reclaims that space.
    const height = chartHeight(), bottom = height - 34;
    const svg = svgElement('svg', { class: 'reading-chart-plot', viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': `Reading chart for ${book.title}` });
    svg.style.cssText = `display:block;width:100%;min-width:0;height:${height}px;`;
    figure.append(svg);
    chartContainer.append(figure);
    svg.append(svgElement('desc', {}, `${audio ? 'Time (top); time/day (bottom strip)' : 'Pages (top); pages/day (bottom strip)'}. Daily strip: actual daily reading before today; required pace from today, assuming no further progress, through the deadline.${showProjection ? ` ${forecast.projectionLabel}. ${forecast.rangeLabel}.` : ''}`));
    forecastContent.replaceChildren(text('p', forecast.projectionLabel), text('p', forecast.rangeLabel));
    forecastContent.hidden = !showProjection;
    scheduleContent.textContent = `${label}: ${book.title} — ${baseline ? `${baseline.startDate} to ${baseline.deadline}` : 'No baseline calculated'}`;
    const x = (date) => left + (date - start) / (end - start) * (right - left);
    const plot = svgElement('g', { role: 'img', 'aria-label': `Reading chart for ${book.title}` });
    const description = svg.querySelector('desc');
    svg.append(plot);
    const controls = ['main', 'daily'].map((panel, index) => {
      const control = svgElement('rect', { class: 'chart-panel-control', x: 2, width: width - 4,
        fill: 'transparent', role: 'button', tabindex: 0,
        'aria-label': index ? (audio ? 'Time per day chart' : 'Pages per day chart') : (audio ? 'Time chart' : 'Pages chart') });
      control.append(svgElement('title', {}, 'Click to expand; click again to restore the default view.'));
      control.addEventListener('click', () => expand(panel));
      control.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (!event.repeat) expand(panel); }
      });
      svg.append(control);
      return control;
    });
    const cappedAxis = dailyAxis(data, day, audio), fullAxis = dailyAxis(data, day, audio, true);
    const defaultHeight = Math.round(Math.max(64, (bottom - top) * .24));
    const targetHeight = () => expandedPlot ? (bottom - top - 28) * (expandedPlot === 'daily' ? .8 : .2) : defaultHeight;
    const targetAxis = () => expandedPlot === 'daily' ? fullAxis : cappedAxis;
    let displayedHeight = targetHeight(), displayedMax = targetAxis().max;
    const clipId = `chart-daily-clip-${++chartCount}`;
    // Redraw geometry rather than stretching text and stroke widths with the panels.
    const draw = (stripHeight, max) => {
      displayedHeight = stripHeight;
      displayedMax = max;
      plot.replaceChildren(description);
      // Pages/day has a separate scale below the pages panel.
      const stripTop = bottom - stripHeight, mainBottom = stripTop - 28;
      const axis = targetAxis();
      const dailyScale = { max, ticks: axis.ticks.map((value) => value / axis.max * max) };
      controls.forEach((control, index) => {
        control.setAttribute('y', index ? stripTop - 20 : 2);
        control.setAttribute('height', index ? bottom + 28 - (stripTop - 20) : mainBottom + 6);
        control.setAttribute('aria-pressed', String(expandedPlot === (index ? 'daily' : 'main')));
      });
      const y = (value) => mainBottom - value / Math.max(1, progress.total) * (mainBottom - top);
      const yDaily = (value) => bottom - value / dailyScale.max * stripHeight;
      const formatValue = (value) => audio ? window.formatReadingTime(value) : String(value);
      for (let step = 0; step <= 4; step += 1) {
        const value = progress.total * step / 4;
        plot.append(svgElement('line', { x1: left, x2: right, y1: y(value), y2: y(value), stroke: '#d6baa1' }),
          svgElement('text', { x: 8, y: y(value) + 4, fill: '#6f4e37', 'font-size': 11, class: 'chart-left-tick' }, formatValue(Math.ceil(value - 1e-9))));
      }
      for (const value of dailyScale.ticks) {
        plot.append(svgElement('line', { x1: left, x2: right, y1: yDaily(value), y2: yDaily(value), stroke: '#d6baa1' }),
          svgElement('text', { x: 8, y: yDaily(value) + 4, fill: '#b56b3c', 'font-size': 11, class: 'chart-daily-tick' }, formatValue(Math.round(value))));
      }
      const points = (key, values = data, scale = y) => values.filter((item) => item[key] >= 0).map((item) => `${x(item.date)},${scale(item[key])}`).join(' ');
      const band = data.filter((item) => item.lower >= 0 && item.upper >= 0);
      if (showProjection && band.length) plot.append(svgElement('polygon', { points: `${points('upper', band)} ${points('lower', [...band].reverse())}`, fill: '#7c3aed', opacity: .19 }));
      const clip = svgElement('clipPath', { id: clipId });
      clip.append(svgElement('rect', { x: left, y: stripTop - 1, width: right - left, height: stripHeight + 1 }));
      plot.append(clip);
      for (const [key, color, scale] of [['planned', '#6f4e37'], ['actual', '#3d6b4f'], ['required', '#b56b3c', yDaily], ...(showProjection ? [['projection', '#7c3aed']] : [])]) {
        plot.append(svgElement('polyline', { points: points(key, data, scale), fill: 'none', stroke: color, 'stroke-width': key === 'planned' ? 3 : 2,
          ...(key === 'projection' ? { 'stroke-dasharray': '4 4' } : key === 'required' ? { 'stroke-dasharray': '7 5', 'clip-path': `url(#${clipId})` } : {}) }));
      }
      for (const [panelTop, panelBottom] of [[top, mainBottom], [stripTop, bottom]]) {
        plot.append(svgElement('line', { x1: left, x2: left, y1: panelTop, y2: panelBottom, stroke: '#3a241a', 'stroke-width': 2 }),
          svgElement('line', { x1: left, x2: right, y1: panelBottom, y2: panelBottom, stroke: '#3a241a', 'stroke-width': 2 }));
      }
      if (start <= day && day <= end) plot.append(
        svgElement('line', { x1: x(day), x2: x(day), y1: top, y2: mainBottom, stroke: '#9f3a2b', 'stroke-width': 2, 'stroke-dasharray': '6 4' }),
        svgElement('line', { x1: x(day), x2: x(day), y1: stripTop, y2: bottom, stroke: '#9f3a2b', 'stroke-width': 2, 'stroke-dasharray': '6 4' }),
        svgElement('text', { x: Math.max(left, Math.min(right - 35, x(day) - 17)), y: top - 10, fill: '#9f3a2b', 'font-size': 11 }, 'Today'));
      const axisLabelY = y(progress.total * 5 / 8); // Between the 50% and 75% ticks, clear of their labels.
      plot.append(svgElement('text', { ...(mainBottom - top < 160 ? { x: 8, y: top - 10 }
        : { x: 15, y: axisLabelY, transform: `rotate(-90 15 ${axisLabelY})`, 'text-anchor': 'middle' }),
        fill: '#6f4e37', 'font-size': 11 }, audio ? 'Time' : 'Pages'));
      plot.append(svgElement('text', { x: 8, y: stripTop - 10, fill: '#b56b3c', 'font-size': 11, class: 'chart-daily-label' }, audio ? 'Time/day' : 'Pages/day'));
      const intervals = Math.min(4, end - start);
      for (let tick = 0; tick <= intervals; tick += 1) {
        const date = start + Math.round((end - start) * tick / intervals);
        plot.append(svgElement('text', { x: x(date), y: bottom + 20, 'text-anchor': tick === 0 ? 'start' : tick === intervals ? 'end' : 'middle',
          fill: '#6f4e37', 'font-size': 11, class: 'chart-date-label' }, iso(date).slice(5)));
      }
    };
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
    cancelAnimationFrame(chartFrame);
    const focusedControl = bookControl.contains(document.activeElement)
      ? document.activeElement.getAttribute('role') || document.activeElement.tagName.toLowerCase() : null;
    const bundle = readBundleData();
    const choices = [];
    if (bundle) {
      const state = scheduleState || loadSchedule(bundle);
      const baselines = { ...remainingBaselines(bundle), ...state.baselines };
      const today = window.ReadingSchedule.today();
      for (const section of bundle.books.sections) for (const book of section.books) {
        const progress = units(book, section.label.trim() === 'Audiobooks');
        const baseline = baselines[String(book.id).trim()];
        const readingToday = progress.remaining > 0 && baseline && baseline.startDate <= today && today <= baseline.deadline;
        if (progress.total > 0 && (all.getAttribute('aria-pressed') === 'true' || readingToday)) {
          choices.push({ book, label: section.label, sessions: bundle.sessions[String(book.id).trim()] || [], state, baselines });
        }
      }
    }
    if (!choices.some(({ book }) => book.id === selectedBook)) {
      selectedBook = choices[0]?.book.id ?? null;
      window.resetChartExpansion();
    }
    if (choices.length) {
      const selector = document.createElement('select');
      selector.setAttribute('aria-label', 'Book');
      for (const { book, label } of choices) {
        const option = document.createElement('option');
        option.value = book.id;
        option.textContent = `${label} - ${book.number}. ${book.title}`;
        selector.append(option);
      }
      selector.value = selectedBook;
      selector.addEventListener('change', () => { selectedBook = selector.value; window.resetChartExpansion(); window.renderCharts(); });
      const selected = choices.find(({ book }) => book.id === selectedBook);
      bookControl.replaceChildren(selector);
      chartContainer.replaceChildren(chart(selected.book, selected.label, selected.sessions, selected.state, selected.baselines));
      document.querySelector('#chart-book-summary').textContent = selected.book.title;
      const trigger = window.AndroidControls.select(selector);
      if (focusedControl === 'combobox') trigger.focus({ preventScroll: true });
    } else {
      chartContainer.replaceChildren(text('p', bundle ? 'No currently reading books. Turn on All in the chart menu to see all books.' : 'Import a bundle to see charts.'));
      bookControl.replaceChildren(text('p', 'No books available in this view.'));
      document.querySelector('#chart-book-summary').textContent = 'No book selected';
      forecastContent.replaceChildren();
      scheduleContent.textContent = '';
    }
    document.querySelector('#chart-projection-summary').textContent = showProjection ? 'On' : 'Off';
    if (dialog.open) renderMetrics();
  };
  all.addEventListener('click', () => { all.setAttribute('aria-pressed', String(all.getAttribute('aria-pressed') !== 'true')); window.renderCharts(); });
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

  const table = (name, rows, headers = ['Metric', 'Value']) => {
    const result = document.createElement('table'); result.setAttribute('aria-label', name);
    const head = document.createElement('tr');
    for (const label of headers) { const cell = text('th', label); cell.scope = 'col'; head.append(cell); }
    const thead = document.createElement('thead'); thead.append(head); result.append(thead);
    const body = document.createElement('tbody');
    for (const row of rows) { const tr = document.createElement('tr'); for (const value of row) tr.append(text('td', String(value))); body.append(tr); }
    result.append(body); return result;
  };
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
  const renderMetrics = (detail = metricDetail) => {
    metricDetail = detail;
    content.replaceChildren();
    const data = metricData();
    const heading = document.createElement('div');
    heading.className = 'metrics-heading';
    heading.append(text('h2', `${detail || 'Metrics'}${nextMetrics ? ' — Next plan' : ''}`),
      action(detail ? 'Back to metrics' : 'Back to charts', () => { if (detail) renderMetrics(''); else dialog.close(); }));
    content.append(heading);
    if (!data) { content.append(text('p', 'Import a bundle to see metrics.')); return; }
    const { state, totals, days } = data;
    const physical = totals.find((item) => item.label === 'Physical books'), digital = totals.find((item) => item.label === 'Digital books'), audio = totals.find((item) => item.label === 'Audiobooks');
    const remaining = physical.remaining + digital.remaining;
    const highest = days ? Math.max(physical.remaining, digital.remaining) / days : 0;
    content.append(text('p', detail ? 'Choose Back to metrics to return to the schedules.' : nextMetrics ? 'Your next-quarter book schedules.' : 'Your current book schedules.'));
    if (data.planned) content.append(action(nextMetrics ? 'Show current plan' : `Show next plan — ${data.planned.startDate}`, () => { nextMetrics = !nextMetrics; renderMetrics(); }));
    if (!detail) {
      for (const section of data.sections) {
        const card = document.createElement('section');
        card.className = 'metrics-card';
        card.append(text('h3', section.label));
        const scheduled = section.books.filter((book) => data.baselines[book.id]);
        if (!scheduled.length) card.append(text('p', 'No scheduled books.'));
        else card.append(table(`${section.label} schedules`, scheduled.map((book) => {
          const baseline = data.baselines[book.id];
          const audioBook = section.audio;
          const remainingStart = iso(Math.max(parseDate(baseline.startDate), parseDate(window.ReadingSchedule.today())));
          const daily = data.pace ? data.pace[book.id] : baseline.dailyTarget;
          return [`${book.number}. ${book.title}`, audioBook ? window.formatReadingTime(daily).replace(/:00$/, '') : `${data.pace ? daily.toFixed(2) : formatUnits(daily)} pages`,
            audioBook ? window.formatReadingTime(book.remaining) : `${book.remaining} pages`,
            availableDayCount(remainingStart, baseline.deadline, state.restDays), baseline.startDate, baseline.deadline,
            baseline.deadline < state.endDate ? 'before end' : baseline.deadline === state.endDate ? 'on end date' : 'after end'];
        }), ['Book', 'Daily', 'Remaining', 'Remaining days', 'Start date', 'Deadline', 'Status']));
        content.append(card);
      }
      for (const label of ['Summary metrics', 'Schedule information', 'Key metrics']) content.append(action(label, () => renderMetrics(label)));
      return;
    }
    let rows = [];
    if (detail === 'Key metrics') rows = [['Overview', 'Remaining pages', remaining, 'Physical + digital'], ['Overview', 'Audiobook remaining time', window.formatReadingTime(audio.remaining), 'All audiobook titles'], ['Plan', 'Reading days', days, 'Rest days excluded'], ['Plan', 'Highest daily pace', `${formatUnits(highest)} pages/day`, 'Physical and digital'], ['Plan', 'Status', days || !totals.some((item) => item.remaining) ? 'Achievable at required pace' : 'No reading days available', nextMetrics ? 'Next plan' : 'Current plan']];
    if (detail === 'Schedule information') rows = [['Schedule', 'Plan period', `${state.startDate} to ${state.endDate}`, nextMetrics ? 'Quarter end' : data.bundle.plan.end_label || 'Plan end'], ...totals.map((item) => {
      const deadlines = data.sections.find((section) => section.label === item.label).books.map((book) => data.baselines[book.id]?.deadline).filter(Boolean).sort();
      const last = deadlines.at(-1);
      const difference = last ? parseDate(state.endDate) - parseDate(last) : 0;
      const endName = nextMetrics || data.bundle.plan.end_label !== 'Target finish date' ? 'quarter end date' : 'target finish date';
      const result = !last ? 'No books' : difference === 0 ? `You finish exactly on the ${endName}.`
        : `You finish ${Math.abs(difference)} day${Math.abs(difference) === 1 ? '' : 's'} ${difference > 0 ? 'before' : 'after'} the ${endName}.`;
      return [item.label, 'Daily pace', `${item.label === 'Audiobooks' ? window.formatReadingTime(days ? item.remaining / days : 0) : `${formatUnits(days ? item.remaining / days : 0)} pages`}/day`, result];
    })];
    if (detail === 'Summary metrics') {
      rows.push(['Physical book count', physical.count], ['Digital book count', digital.count], ['Audiobook count', audio.count]);
      rows.push(['Physical page share', `${(remaining ? physical.remaining / remaining * 100 : 0).toFixed(1)}%`], ['Digital page share', `${(remaining ? digital.remaining / remaining * 100 : 0).toFixed(1)}%`]);
      rows.push(['Physical average pages/book', (physical.count ? physical.remaining / physical.count : 0).toFixed(1)], ['Digital average pages/book', (digital.count ? digital.remaining / digital.count : 0).toFixed(1)], ['Audiobook average duration', window.formatReadingTime(audio.count ? audio.remaining / audio.count : 0)]);
      rows.push(['Reading period', `${availableDayCount(state.startDate, state.endDate, state.restDays)} days`]);
      rows.push(['Pace driver', `${[physical, digital].filter((item) => item.remaining > 0 && days && Math.abs(item.remaining / days - highest) < 1e-9).map((item) => item.label).join(', ') || 'None'} (${highest.toFixed(2)} pages/day)`]);
      rows = rows.map(([metric, value]) => ['Summary', metric, value, 'Optional metric']);
    }
    content.append(table(detail, rows, ['Area', 'Metric', 'Value', 'Details']));
  };
  document.querySelector('#metrics-open').addEventListener('click', () => { window.closeChartMenu(); nextMetrics = false; renderMetrics(''); dialog.showModal(); });
  dialog.addEventListener('close', () => menuToggle.focus({ preventScroll: true }));
  close.addEventListener('click', () => dialog.close());
  window.renderCharts();
})();
