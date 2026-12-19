/**
 * 直近30日の棒グラフ。ライブラリなし・素の SVG で描く。
 * 文字列は textContent / 属性で入れるので XSS の心配はない。
 */

const DAYS = 30;
const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEW_W = 300;
const VIEW_H = 100;
const SLOT = VIEW_W / DAYS;
const BAR_W = SLOT * 0.7;

export interface DailyChartOptions {
  /** 何の量か（例：「完了したタスク」） */
  label: string;
  /** 値を表示用の文字にする（例：v => `${v}件`） */
  format: (value: number) => string;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** ローカルタイムの YYYY-MM-DD */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** [YYYY-MM-DD, 値] の並び → 日ごとの合計 */
export function sumByDay(entries: [string, number][]): Map<string, number> {
  const map = new Map<string, number>();
  entries.forEach(([key, v]) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !Number.isFinite(v) || v <= 0) return;
    map.set(key, (map.get(key) ?? 0) + v);
  });
  return map;
}

function mdLabel(d: Date): string {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function renderDailyChart(container: HTMLElement, values: Map<string, number>, options: DailyChartOptions): void {
  const now = new Date();
  const days: { date: Date; value: number }[] = [];
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    days.push({ date: d, value: values.get(dayKey(d)) ?? 0 });
  }
  const max = Math.max(...days.map((d) => d.value));
  const total = days.reduce((s, d) => s + d.value, 0);
  const activeDays = days.filter((d) => d.value > 0).length;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${VIEW_W} ${VIEW_H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'daily-chart__svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `直近30日の${options.label}：合計${options.format(total)}`);

  const base = document.createElementNS(SVG_NS, 'line');
  base.setAttribute('x1', '0');
  base.setAttribute('x2', String(VIEW_W));
  base.setAttribute('y1', String(VIEW_H - 0.5));
  base.setAttribute('y2', String(VIEW_H - 0.5));
  base.setAttribute('class', 'daily-chart__base');
  svg.appendChild(base);

  days.forEach((d, i) => {
    if (d.value <= 0 || max <= 0) return;
    const h = Math.max(2, (d.value / max) * (VIEW_H - 4));
    const r = document.createElementNS(SVG_NS, 'rect');
    r.setAttribute('x', (i * SLOT + (SLOT - BAR_W) / 2).toFixed(2));
    r.setAttribute('y', (VIEW_H - h).toFixed(2));
    r.setAttribute('width', BAR_W.toFixed(2));
    r.setAttribute('height', h.toFixed(2));
    r.setAttribute('rx', '1');
    r.setAttribute('class', 'daily-chart__bar');
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = `${mdLabel(d.date)}：${options.format(d.value)}`;
    r.appendChild(title);
    svg.appendChild(r);
  });

  const axis = document.createElement('div');
  axis.className = 'daily-chart__axis';
  [days[0], days[Math.floor(DAYS / 2)], days[DAYS - 1]].forEach((d, i) => {
    const span = document.createElement('span');
    span.textContent = i === 2 ? '今日' : mdLabel(d.date);
    axis.appendChild(span);
  });

  const summary = document.createElement('p');
  summary.className = 'daily-chart__summary';
  summary.textContent = total > 0
    ? `30日で ${options.format(total)}（${activeDays}日）`
    : 'まだ記録がありません。記録すると、ここに日ごとの棒が並びます。';

  container.replaceChildren(svg, axis, summary);
}
