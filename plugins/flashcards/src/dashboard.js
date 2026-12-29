// Library-wide scheduling summaries, rendered only from the backend snapshot.
import { createTranslator } from './i18n.js';

const stateKeys = [['new', 'dashboard.state.new'], ['learning', 'dashboard.state.learning'], ['review', 'dashboard.state.review'], ['relearning', 'dashboard.state.relearning']];
const svgNamespace = 'http://www.w3.org/2000/svg';
const count = value => Number.isFinite(value) && value > 0 ? value : 0;
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function svgElement(tag, attributes = {}, text) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}
function dateLabels(day, tr) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
  if (!parts) return { weekday: '', date: day || '', full: day || '' };
  // Day keys are civil dates, not UTC timestamps. Local noon also avoids DST gaps.
  const date = new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), 12);
  return {
    weekday: tr.formatDate(date, { weekday: 'short' }),
    date: tr.formatDate(date, { month: 'short', day: 'numeric' }),
    full: tr.formatDate(date, { weekday: 'short', month: 'short', day: 'numeric' }),
  };
}

export function mountDashboard({ ctx, container, signal }) {
  const tr = createTranslator(ctx);
  const root = element('section', 'fc-dashboard');
  const heading = element('h2', 'fc-dashboard-heading');
  const loading = element('p', 'fc-muted'); loading.setAttribute('role', 'status');
  const stateTitle = element('h3');
  const stateBar = element('div', 'fc-state-bar'); stateBar.setAttribute('aria-hidden', 'true');
  const legend = element('ul', 'fc-state-legend');
  const stateCaption = element('p', 'fc-chart-caption');
  const charts = element('div', 'fc-chart-grid');
  root.append(heading, loading, stateTitle, stateBar, legend, stateCaption, charts);
  const stateNodes = stateKeys.map(([key, labelKey]) => {
    const segment = element('span', 'fc-state-segment'); segment.dataset.state = key; stateBar.append(segment);
    const item = element('li'); item.dataset.state = key;
    const name = element('span'), value = element('strong', '', '0');
    item.append(name, document.createTextNode(' '), value); legend.append(item);
    return { key, labelKey, name, segment, value };
  });
  function chart(kind, titleKey, captionKey) {
    const figure = element('figure', 'fc-chart'), chartTitle = element('h3'), captionEl = element('figcaption', 'fc-chart-caption');
    figure.dataset.chart = kind;
    const scroll = element('div', 'fc-chart-scroll');
    const svg = svgElement('svg', { class: 'fc-chart-svg', role: 'img', width: '100%', preserveAspectRatio: 'xMidYMid meet' });
    scroll.append(svg); figure.append(chartTitle, scroll, captionEl); charts.append(figure);
    return { titleKey, captionKey, chartTitle, captionEl, svg };
  }
  const due = chart('due', 'dashboard.dueTitle', 'dashboard.dueCaption');
  const activity = chart('activity', 'dashboard.activityTitle', 'dashboard.activityCaption');
  let disposed = false, lastStatistics = undefined;
  function applyStaticLabels() {
    const title = tr.t('dashboard.title');
    root.setAttribute('aria-label', title);
    heading.textContent = title;
    loading.textContent = tr.t('dashboard.loading');
    stateTitle.textContent = tr.t('dashboard.currentStates');
    stateCaption.textContent = tr.t('dashboard.stateCaption');
    for (const node of stateNodes) node.name.textContent = tr.t(node.labelKey);
    for (const item of [due, activity]) {
      item.chartTitle.textContent = tr.t(item.titleKey);
      item.captionEl.textContent = tr.t(item.captionKey);
    }
  }
  function renderChart(chart, values, kind, width) {
    const rows = Array.isArray(values) ? values : [];
    const step = width / Math.max(rows.length, 1), baseline = 130;
    const maximum = Math.max(1, ...rows.map(row => count(row.count)));
    chart.svg.replaceChildren(); chart.svg.setAttribute('viewBox', `0 0 ${width} 184`);
    const descriptions = [];
    for (const [index, row] of rows.entries()) {
      const labels = dateLabels(row.day, tr);
      const specialKey = kind === 'due' && row.day === null ? 'dashboard.overdue' : (kind === 'due' && index === 1) || (kind === 'activity' && index === rows.length - 1) ? 'dashboard.today' : '';
      const special = specialKey ? tr.t(specialKey) : '';
      const label = special || (kind === 'due' ? labels.weekday : labels.date);
      const detail = special || labels.full, value = count(row.count);
      descriptions.push(`${detail}: ${value}`);
      const group = svgElement('g', { 'data-day': row.day ?? 'overdue' });
      const x = step * (index + .5), height = Math.max(1, value / maximum * 104);
      const bucket = kind === 'activity' ? 'activity' : specialKey === 'dashboard.overdue' ? 'overdue' : specialKey === 'dashboard.today' ? 'today' : 'future';
      // Palette hooks belong to bars, never their groups or foreground labels.
      group.append(svgElement('rect', { class: 'fc-chart-bar', 'data-bucket': bucket, x: x - step * .3, y: baseline - height, width: step * .6, height, fill: 'currentColor', opacity: '.6', rx: 2 }));
      group.append(svgElement('text', { class: 'fc-chart-count', x, y: baseline - height - 6, 'text-anchor': 'middle', 'font-size': 12, fill: 'currentColor' }, String(value)));
      const dateText = svgElement('text', { class: 'fc-chart-label', x, y: 151, 'text-anchor': 'middle', 'font-size': 10, fill: 'currentColor' });
      dateText.append(svgElement('tspan', { x }, label));
      if (kind === 'due' && !special) dateText.append(svgElement('tspan', { class: 'fc-chart-date', x, dy: 15 }, labels.date));
      group.append(dateText); chart.svg.append(group);
    }
    const accessible = `${tr.t(chart.titleKey)}: ${descriptions.length ? descriptions.join('; ') : tr.t('dashboard.noData')}`;
    chart.svg.setAttribute('aria-label', accessible);
  }
  function update(statistics) {
    if (disposed || signal.aborted) return;
    lastStatistics = statistics;
    loading.hidden = statistics != null;
    const total = stateKeys.reduce((sum, [key]) => sum + count(statistics?.states?.[key]), 0);
    for (const node of stateNodes) {
      const value = count(statistics?.states?.[node.key]);
      node.value.textContent = String(value); node.segment.style.width = `${total ? value / total * 100 : 0}%`;
      node.segment.title = `${tr.t(node.labelKey)}: ${value}`;
    }
    // Equal-width cards must share SVG proportions so baselines and captions align.
    const width = Math.max(320, Array.isArray(statistics?.due) ? statistics.due.length * 64 : 0, Array.isArray(statistics?.activity) ? statistics.activity.length * 48 : 0);
    renderChart(due, statistics?.due, 'due', width); renderChart(activity, statistics?.activity, 'activity', width);
  }
  const unsubscribe = tr.onChange(() => {
    if (disposed || signal.aborted) return;
    applyStaticLabels();
    update(lastStatistics);
  });
  function dispose() {
    if (disposed) return;
    disposed = true; unsubscribe(); signal.removeEventListener('abort', dispose); root.remove();
  }
  applyStaticLabels();
  if (signal.aborted) dispose();
  else { container.append(root); signal.addEventListener('abort', dispose, { once: true }); update(); }
  return { update, dispose };
}
