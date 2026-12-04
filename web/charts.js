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
        if (progress.total > 0 && (all.dataset.show === 'all' || readingToday)) {
          choices.push({ book, label: section.label, sessions: bundle.sessions[String(book.id).trim()] || [], state, baselines });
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
            window.closeChartMenu();
            menuToggle.focus({ preventScroll: true });
            window.renderCharts();
          });
          return button;
        }));
        return group;
      }));
      const selected = choices.find(({ book }) => book.id === selectedBook);
      chartContainer.replaceChildren(chart(selected.book, selected.label, selected.sessions, selected.state, selected.baselines));
      document.querySelector('#chart-book-summary').textContent = selected.book.title;
    } else {
      chartContainer.replaceChildren(text('p', bundle ? 'No currently reading books. Tap Reading Now in the chart menu\'s Book section to switch to All.' : 'Import a bundle to see charts.'));
      bookControl.replaceChildren(text('p', 'No books available in this view.'));
      document.querySelector('#chart-book-summary').textContent = 'No book selected';
      forecastContent.replaceChildren();
      scheduleContent.textContent = '';
    }
    document.querySelector('#chart-projection-summary').textContent = showProjection ? 'On' : 'Off';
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
    const late = items.filter((item) => item.late);
    const callout = node('div', `metrics-callout ${late.length ? 'bad' : 'ok'}`, node('span', '', late.length ? '⚠' : '✓'),
      node('div', '', late.length ? late.map(({ book, baseline }) => `${book.title} is due ${dateLabel(baseline.deadline)}, ${plural(parseDate(baseline.deadline) - parseDate(state.endDate), 'day')} after the plan end.`).join(' ')
        : `Every book finishes by ${dateLabel(state.endDate)}.`));
    callout.firstChild.setAttribute('aria-hidden', 'true');
    view.push(callout);
    const pageTotals = totals.filter((item) => item.label !== 'Audiobooks');
    const audioTotal = totals.find((item) => item.label === 'Audiobooks');
    const stat = (value, label) => node('div', '', node('b', '', value), node('span', '', label));
    view.push(node('div', 'metrics-stats', stat(String(sum(pageTotals.map((item) => item.remaining))), 'pages left'),
      stat(window.formatReadingTime(audioTotal?.remaining || 0), 'listening left'), stat(String(days), nextMetrics ? 'reading days' : 'reading days left')));
    view.push(node('h3', '', 'Pace per format'));
    const pace = (item) => (days ? item.remaining / days : 0);
    const peak = Math.max(0, ...pageTotals.map(pace));
    const endName = nextMetrics || data.bundle.plan.end_label !== 'Target finish date' ? 'plan end' : 'target finish date';
    for (const item of totals) {
      const audio = item.label === 'Audiobooks';
      const reference = audio ? pace(item) : peak;
      const last = groups.find((group) => group.section.label === item.label)?.items.map(({ baseline }) => baseline.deadline).sort().at(-1);
      const difference = last ? parseDate(last) - parseDate(state.endDate) : 0;
      const finish = !last ? 'No scheduled books' : difference === 0 ? `Finishes on the ${endName}`
        : difference < 0 ? `Finishes ${plural(-difference, 'day')} early` : `Finishes ${plural(difference, 'day')} after the ${endName}`;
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

  // Forecast: finish dates at the recent pace, per format, with a burndown against the plan.
  let forecastWindow = 14;
  let forecastKind = 'pages';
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
  const segmented = (prefix, name, label, options, current, pick) => {
    const group = node('div', 'metrics-seg');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    for (const [value, caption] of options) {
      const button = action(caption, () => {
        pick(value);
        renderMetrics();
        document.querySelector(`#${prefix}-view [data-seg="${name}"][data-value="${value}"]`)?.focus();
      });
      button.dataset.seg = name;
      button.dataset.value = value;
      button.setAttribute('aria-pressed', String(value === current));
      group.append(button);
    }
    return group;
  };
  const rate = (value, audio) => (audio ? `${daily(Math.round(value), true)}/day` : `${formatUnits(Math.round(value * 10) / 10)} p/day`);
  const burndown = ({ total, remaining, actual, planStart, planEnd, today, from, finish, audio }) => {
    const W = 348, H = 180, L = 44, R = 10, T = 18, B = 22;
    const first = planStart, planLast = planEnd + 1;
    // Keep a slow projection from squeezing the plan into a sliver.
    const last = Math.max(planLast, Math.min(finish === null ? planLast : finish + 1, planLast + 2 * (planLast - first))) + Math.max(1, Math.round((planLast - first) * .03));
    const x = (day) => L + (W - L - R) * (day - first) / (last - first);
    const y = (value) => T + (H - T - B) * (1 - (total ? value / total : 0));
    const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', class: 'metrics-burndown',
      'aria-label': `${audio ? 'Listening' : 'Pages'} left against the plan` });
    const label = (value) => (audio ? `${formatUnits(Math.round(value / 360) / 10)} h` : String(Math.round(value)));
    for (const value of [total, total / 2, 0]) {
      chart.append(svg('line', { x1: L, x2: W - R, y1: y(value), y2: y(value), class: 'grid' }),
        svg('text', { x: L - 6, y: y(value) + 4, 'text-anchor': 'end' }, label(value)));
    }
    for (const tick of monthTicks(first, last)) chart.append(svg('text', { x: x(tick.day), y: H - 5, 'text-anchor': 'middle' }, tick.label));
    chart.append(svg('line', { x1: x(first), y1: y(total), x2: x(planLast), y2: y(0), class: 'plan' }));
    if (actual.length) {
      let left = total;
      const points = [`${x(first)},${y(total)}`];
      for (const [day, value] of actual) { left -= value; points.push(`${x(day + 1)},${y(left)}`); }
      chart.append(svg('polyline', { points: points.join(' '), class: 'actual' }));
    }
    const late = finish === null || finish > planEnd;
    if (remaining > 0 && finish !== null) {
      const end = Math.min(finish + 1, last);
      const endValue = remaining * (1 - (end - from) / Math.max(1, finish + 1 - from));
      chart.append(svg('line', { x1: x(from), y1: y(remaining), x2: x(end), y2: y(endValue), class: `projection${late ? ' late' : ''}` }));
      if (end === finish + 1) {
        chart.append(svg('circle', { cx: x(end), cy: y(0), r: 5, class: `finish${late ? ' late' : ''}` }),
          svg('text', { x: x(end), y: y(0) - 9, 'text-anchor': x(end) > W - 70 ? 'end' : 'middle', class: `finish${late ? ' late' : ''}` }, dateLabel(iso(finish))));
      }
    }
    if (today >= first && today < last) {
      chart.append(svg('line', { x1: x(today), x2: x(today), y1: T - 6, y2: H - B, class: 'today' }),
        svg('text', { x: x(today) + 4, y: T - 4, class: 'today' }, 'Today'));
    }
    chart.append(svg('line', { x1: x(planLast), x2: x(planLast), y1: T - 6, y2: H - B, class: 'end' }),
      svg('text', { x: x(planLast) - 4, y: T - 4, 'text-anchor': 'end', class: 'end' }, 'Plan end'));
    return chart;
  };
  const forecastTab = (data, prefix) => {
    if (nextMetrics) return [text('p', 'The forecast starts once this plan begins. Switch back to the current plan to see it.')];
    const { state, sections, bundle } = data;
    const todayIso = window.ReadingSchedule.today(), today = parseDate(todayIso);
    const planStart = parseDate(state.startDate), planEnd = parseDate(state.endDate);
    const rest = window.ReadingSchedule.normalizeRestDays(state.restDays);
    const windowStart = today - forecastWindow + 1;
    const windowDays = availableDayCount(iso(windowStart), todayIso, state.restDays);
    const daysLeft = data.days;
    // Sum logged amounts per format: within the pace window, since the plan start (per day), and today.
    const formats = sections.map((section) => {
      const perDay = new Map();
      let recent = 0, readToday = false;
      for (const book of section.books) {
        for (const session of bundle.sessions[String(book.id).trim()] || []) {
          if (session.deleted) continue;
          const day = parseDate(session.date);
          if (day > today) continue;
          const value = Number(section.audio ? session.time_listened_seconds : session.pages_read) || 0;
          if (day >= windowStart) recent += value;
          if (day === today && value > 0) readToday = true;
          if (day >= planStart) perDay.set(day, (perDay.get(day) || 0) + value);
        }
      }
      const remaining = section.books.reduce((total, book) => total + book.remaining, 0);
      return { label: section.label, audio: section.audio, remaining, perDay, readToday,
        pace: windowDays ? recent / windowDays : 0, need: daysLeft ? remaining / daysLeft : remaining };
    });
    const project = (remaining, pace, readToday) => {
      const from = Math.max(planStart, readToday ? today + 1 : today);
      if (remaining <= 0) return { from, finish: today };
      if (pace <= 0) return { from, finish: null };
      const count = Math.ceil(remaining / pace - 1e-9);
      const finish = count > LAST_DAY - from ? null : nthReadingDay(from, count, rest);
      return { from, finish: finish !== null && finish <= LAST_DAY ? finish : null };
    };
    for (const format of formats) Object.assign(format, project(format.remaining, format.pace, format.readToday));
    const view = [node('div', 'metrics-segrow', node('span', '', 'Pace from the last'),
      segmented(prefix, 'window', 'Pace window', [[7, '7 d'], [14, '14 d'], [30, '30 d']], forecastWindow, (value) => { forecastWindow = value; }))];

    const open = formats.filter((format) => format.remaining > 0);
    const stalled = open.filter((format) => format.finish === null);
    const lastFinish = Math.max(today, ...open.map((format) => format.finish ?? today));
    const endName = dateLabel(state.endDate);
    const [mark, title, detail] = !open.length ? ['✓', 'Everything is read', 'Nothing is left in this plan.']
      : stalled.length ? ['!', `${stalled.map((format) => format.label).join(' and ')} won't finish`, `There's no ${forecastWindow}-day pace to project, so they never catch up.`]
        : lastFinish > planEnd ? ['!', `Last book finishes ${dateLabel(iso(lastFinish), true)}`, `${plural(lastFinish - planEnd, 'day')} after the plan ends (${endName}).`]
          : ['✓', `Everything finishes by ${dateLabel(iso(lastFinish), true)}`, lastFinish === planEnd ? 'Right on the plan end.' : `${plural(planEnd - lastFinish, 'day')} before the plan ends.`];
    const callout = node('div', `metrics-callout ${mark === '✓' ? 'ok' : 'bad'}`, node('span', '', mark), node('div', '', node('b', '', title), ` ${detail}`));
    callout.firstChild.setAttribute('aria-hidden', 'true');
    view.push(callout);

    const kinds = [['pages', 'Pages', formats.filter((format) => !format.audio)], ['audio', 'Listening', formats.filter((format) => format.audio)]]
      .map(([kind, caption, members]) => {
        const actual = new Map();
        for (const format of members) for (const [day, value] of format.perDay) actual.set(day, (actual.get(day) || 0) + value);
        const remaining = sum(members.map((format) => format.remaining));
        return { kind, caption, actual: [...actual].sort((a, b) => a[0] - b[0]), remaining,
          total: remaining + sum([...actual.values()]), pace: sum(members.map((format) => format.pace)),
          readToday: members.some((format) => format.readToday), audio: kind === 'audio' };
      }).filter((item) => item.total > 0);
    if (kinds.length) {
      const chosen = kinds.find((item) => item.kind === forecastKind) || kinds[0];
      const heading = node('h3', '', 'Left to read');
      view.push(kinds.length > 1 ? node('div', 'metrics-segrow', heading, segmented(prefix, 'kind', 'Chart',
        kinds.map((item) => [item.kind, item.caption]), chosen.kind, (value) => { forecastKind = value; })) : heading);
      view.push(burndown({ ...chosen, ...project(chosen.remaining, chosen.pace, chosen.readToday), planStart, planEnd, today }));
      const legend = node('div', 'metrics-legend');
      const key = (className, label) => node('span', '', node('i', className), label);
      legend.append(key('actual', 'Actual'), key('plan', 'Plan'), key('pace', 'At your pace'));
      legend.setAttribute('aria-hidden', 'true');
      view.push(legend);
    }

    view.push(node('h3', '', 'By format'));
    for (const format of formats) {
      const diff = format.finish === null ? null : planEnd - format.finish;
      const [badge, good] = format.remaining <= 0 ? ['Done', true] : diff === null ? [format.pace > 0 ? 'Too slow' : 'No pace', false]
        : diff === 0 ? ['On time', true] : diff > 0 ? [`${diff} d early`, true] : [`${-diff} d late`, false];
      view.push(node('div', 'metrics-forecast', node('span', 'name', format.label),
        node('b', '', format.remaining <= 0 ? 'Done' : format.finish === null ? '—' : dateLabel(iso(format.finish))),
        node('small', '', format.remaining <= 0 ? 'Nothing left' : `needs ${rate(format.need, format.audio)} · you do ${rate(format.pace, format.audio)}`),
        node('span', `metrics-badge ${good ? 'ok' : 'bad'}`, badge)));
    }
    const behind = formats.filter((format) => format.remaining > 0 && daysLeft > 0 && format.need > format.pace
      && (format.finish === null || format.finish > planEnd));
    if (behind.length) {
      view.push(node('div', 'metrics-fix', node('b', '', 'To finish on time'), behind.map((format) => (format.audio
        ? `Listen ${daily(Math.round(format.need - format.pace), true)} more a day.`
        : `Read ${formatUnits(Math.round((format.need - format.pace) * 10) / 10)} more ${format.label.toLowerCase().replace(/ books$/, '')} pages a day.`)).join(' ')));
    }
    view.push(node('p', 'metrics-note', `Pace is the average per reading day over the last ${forecastWindow} days (${plural(windowDays, 'reading day')}).`));
    return view;
  };
  const timelineTab = (data, groups) => {
    const { state } = data;
    const items = groups.flatMap((group) => group.items);
    if (!items.length) return [text('p', 'No scheduled books.')];
    const first = Math.min(parseDate(state.startDate), ...items.map(({ baseline }) => parseDate(baseline.startDate)));
    const last = Math.max(parseDate(state.endDate), ...items.map(({ baseline }) => parseDate(baseline.deadline))) + 1;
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
      return node('div', 'metrics-row', label, node('span', 'track', bar));
    });
    const legend = node('div', 'metrics-legend');
    const key = (className, label) => node('span', '', node('i', className), label);
    if (today >= first && today < last) legend.append(key('today', `Today ${dateLabel(window.ReadingSchedule.today())}`));
    legend.append(key('end', `Plan end ${dateLabel(state.endDate)}`));
    if (state.restDays.length) legend.append(key('rest', 'Rest days'));
    legend.append(key('done', 'Done'));
    legend.setAttribute('aria-hidden', 'true');
    const deadlines = [...items].sort((a, b) => a.baseline.deadline.localeCompare(b.baseline.deadline))
      .map(({ book, baseline, late }) => [book.title, `${dateLabel(baseline.deadline)}${late ? ' · late' : ''}`, late]);
    return [node('div', 'metrics-gantt', axis, lines, ...rows), legend, node('h3', '', 'Deadlines'), definitions('metrics-deadlines', deadlines)];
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
