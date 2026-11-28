import { User } from 'firebase/auth';
import { onAuthChange, loginWithGoogle, logout } from './auth';
import { showToast, openOverlay, closeOverlay, textEl, button } from './ui';
import { submitFeedback } from './feedback';
import { hashString, labelOf, todayKey } from './dates';
import {
  subscribeProblems, createProblem, saveProblem, deleteProblem,
  subscribeDrills, createDrill, deleteDrill,
} from './store';
import { calcStats, overdueCount, stepComplete } from './stats';
import { renderStepBody } from './sheet';
import { diagnose, Diagnosis, FOCUS_DRILLS } from './diagnosis';
import { compareGrowth, doneSheetsAsc, MIN_COMPARE, sheetMetrics } from './history';
import { DAILY_WORDS, DRILL_PROMPTS, OUTCOMES, POINTS_PER_SHEET, STEPS } from './words';
import { Drill, IssueKey, Outcome, Problem, ProblemData } from './types';
import { initClickTracking } from './analytics';
import { initExec, renderExec, sendFromSheet, setExecUser, hasSentProject } from './exec-view';

initClickTracking();

// ============================================================
// DOM refs
// ============================================================
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const loginScreen = $('login-screen');
const appEl = $('app');
const userInfo = $('user-info');
const userAvatar = $<HTMLImageElement>('user-avatar');
const userName = $('user-name');
const btnGoogleLogin = $<HTMLButtonElement>('btn-google-login');
const btnLogout = $<HTMLButtonElement>('btn-logout');

const viewHome = $('view-home');
const viewSheet = $('view-sheet');
const viewHistory = $('view-history');
const viewExec = $('view-exec');
const modeSwitch = $('mode-switch');
const sheetSend = $('sheet-send');
const btnSheetSend = $<HTMLButtonElement>('btn-sheet-send');
const sheetSendNote = $('sheet-send-note');
const btnOpenHistory = $<HTMLButtonElement>('btn-open-history');
const historyLinkSub = $('history-link-sub');
const btnOpenHistoryDone = $<HTMLButtonElement>('btn-open-history-done');
const btnHistoryBack = $<HTMLButtonElement>('btn-history-back');
const growthEl = $('growth');
const historyFilterEl = $('history-filter');
const historySortEl = $('history-sort');
const historyList = $('history-list');
const historyEmpty = $('history-empty');

const dailyWordEl = $('daily-word');
const statPoints = $('stat-points');
const statTitle = $('stat-title');
const statNext = $('stat-next');
const statDone = $('stat-done');
const statSolved = $('stat-solved');
const statDrills = $('stat-drills');
const statStreak = $('stat-streak');
const stepRatesEl = $('step-rates');
const statAdvice = $('stat-advice');
const karteEl = $('karte');

const drillDoneBadge = $('drill-done-badge');
const drillForm = $<HTMLFormElement>('drill-form');
const drillPromptEl = $('drill-prompt');
const btnDrillShuffle = $<HTMLButtonElement>('btn-drill-shuffle');
const inputDrillCause = $<HTMLTextAreaElement>('input-drill-cause');
const inputDrillIdeas = [1, 2, 3].map((n) => $<HTMLInputElement>(`input-drill-idea-${n}`));
const btnDrillSubmit = $<HTMLButtonElement>('btn-drill-submit');
const drillList = $('drill-list');
const drillEmpty = $('drill-empty');
const btnDrillMore = $<HTMLButtonElement>('btn-drill-more');
const sectionDrill = $('section-drill');
const drillFocusBox = $('drill-focus');
const drillFocusName = $('drill-focus-name');
const drillFocusPoint = $('drill-focus-point');
const btnDrillFocusClear = $<HTMLButtonElement>('btn-drill-focus-clear');
const drillCauseLabel = $('drill-cause-label');
const drillCauseHint = $('drill-cause-hint');
const drillIdeasLabel = $('drill-ideas-label');
const drillIdeasHint = $('drill-ideas-hint');

const problemForm = $<HTMLFormElement>('problem-form');
const inputProblemTitle = $<HTMLInputElement>('input-problem-title');
const btnProblemSubmit = $<HTMLButtonElement>('btn-problem-submit');
const problemTabs = $('problem-tabs');
const countActive = $('count-active');
const countDone = $('count-done');
const problemList = $('problem-list');
const problemEmpty = $('problem-empty');
const shelfList = $('shelf-list');
const shelfEmpty = $('shelf-empty');

const btnSheetBack = $<HTMLButtonElement>('btn-sheet-back');
const btnSheetDelete = $<HTMLButtonElement>('btn-sheet-delete');
const inputSheetTitle = $<HTMLInputElement>('input-sheet-title');
const stepperEl = $('stepper');
const stepNo = $('step-no');
const stepTitle = $('step-title');
const stepGuide = $('step-guide');
const stepAlert = $('step-alert');
const stepAlertText = $('step-alert-text');
const stepBody = $('step-body');
const btnStepPrev = $<HTMLButtonElement>('btn-step-prev');
const btnStepSave = $<HTMLButtonElement>('btn-step-save');
const btnStepNext = $<HTMLButtonElement>('btn-step-next');

const leaveOverlay = $('leave-dialog-overlay');
const btnLeaveDiscard = $<HTMLButtonElement>('btn-leave-discard');
const btnLeaveSave = $<HTMLButtonElement>('btn-leave-save');

const confirmOverlay = $('confirm-dialog-overlay');
const confirmDialogTitle = $('confirm-dialog-title');
const btnConfirmCancel = $<HTMLButtonElement>('btn-confirm-cancel');
const btnConfirmDelete = $<HTMLButtonElement>('btn-confirm-delete');

const feedbackBtn = $<HTMLButtonElement>('feedback-btn');
const feedbackOverlay = $('feedback-modal-overlay');
const inputFeedbackMessage = $<HTMLTextAreaElement>('input-feedback-message');
const btnFeedbackClose = $<HTMLButtonElement>('btn-feedback-close');
const btnFeedbackSend = $<HTMLButtonElement>('btn-feedback-send');

// ============================================================
// State
// ============================================================
type ProblemFilter = 'active' | 'done';
type View = 'home' | 'sheet' | 'history' | 'exec';
type HistoryFilter = 'all' | Outcome;

interface State {
  uid: string | null;
  unsubscribers: (() => void)[];
  problems: Problem[];
  drills: Drill[];
  loaded: boolean;
  problemFilter: ProblemFilter;
  view: View;
  /** シートを閉じたときに戻る画面 */
  sheetReturn: 'home' | 'history';
  historyFilter: HistoryFilter;
  historySort: 'asc' | 'desc';
  drillLimit: number;
  /** 今日のお題からのずらし量（「別のお題」で増える） */
  promptOffset: number;
  /** 課題カルテの「この課題を稽古する」で選んだ課題（ふだんの稽古は null） */
  drillFocus: IssueKey | null;
  /** 編集中のシート（スナップショットで上書きしないよう独立したコピーを持つ） */
  draft: Problem | null;
  viewStep: number;
  dirty: boolean;
  pending: Set<string>;
  confirmAction: (() => Promise<void>) | null;
}

const DRILL_PAGE = 5;

const state: State = {
  uid: null,
  unsubscribers: [],
  problems: [],
  drills: [],
  loaded: false,
  problemFilter: 'active',
  view: 'home',
  sheetReturn: 'home',
  historyFilter: 'all',
  historySort: 'asc',
  drillLimit: DRILL_PAGE,
  promptOffset: 0,
  drillFocus: null,
  draft: null,
  viewStep: 0,
  dirty: false,
  pending: new Set(),
  confirmAction: null,
};

// ============================================================
// Helpers
// ============================================================
/** 同じキーの処理が進行中なら何もしない（二重送信防止） */
async function withLock(key: string, fn: () => Promise<void>, errorMessage = '保存に失敗しました。通信環境を確認してください'): Promise<boolean> {
  if (state.pending.has(key)) return false;
  state.pending.add(key);
  renderBusy();
  try {
    await fn();
    return true;
  } catch (err) {
    console.error(err);
    showToast(errorMessage);
    return false;
  } finally {
    state.pending.delete(key);
    renderBusy();
  }
}

function askConfirm(title: string, action: () => Promise<void>): void {
  confirmDialogTitle.textContent = title;
  state.confirmAction = action;
  openOverlay(confirmOverlay);
}

function cloneProblem(p: Problem): Problem {
  return {
    ...p,
    whys: [...p.whys],
    ideas: p.ideas.map((i) => ({ ...i })),
    actions: p.actions.map((a) => ({ ...a })),
  };
}

function todayPrompt(): string {
  const base = hashString(todayKey());
  return DRILL_PROMPTS[(base + state.promptOffset) % DRILL_PROMPTS.length];
}

function stepMark(i: number): string {
  return '①②③④⑤⑥'[i] ?? '';
}

// ============================================================
// Render: home
// ============================================================
function renderBusy(): void {
  btnDrillSubmit.disabled = state.pending.has('drill');
  btnProblemSubmit.disabled = state.pending.has('problem');
  const saving = state.pending.has('sheet');
  btnStepSave.disabled = saving;
  btnStepNext.disabled = saving;
  btnLeaveSave.disabled = saving;
}

function renderDashboard(dx: Diagnosis): void {
  const s = calcStats(state.problems, state.drills);
  dailyWordEl.textContent = DAILY_WORDS[hashString(todayKey()) % DAILY_WORDS.length];
  statPoints.textContent = String(s.points);
  statTitle.textContent = s.title;
  statNext.textContent = s.next ? `「${s.next.name}」まであと${s.next.remain}pt` : '最高の称号に到達！';
  statDone.textContent = String(s.doneSheets);
  statSolved.textContent = String(s.solved);
  statDrills.textContent = String(s.drills);
  statStreak.textContent = String(s.streak);
  drillDoneBadge.classList.toggle('hidden', !s.drilledToday);

  stepRatesEl.replaceChildren(...STEPS.map((step, i) => {
    const rate = s.stepRates[i];
    const row = document.createElement('div');
    row.className = `step-rate${s.weakStep === i ? ' is-weak' : ''}`;
    row.appendChild(textEl('span', 'step-rate__label', `${stepMark(i)} ${step.label}`));
    const track = document.createElement('div');
    track.className = 'step-rate__track';
    const bar = document.createElement('div');
    bar.className = 'step-rate__bar';
    bar.style.width = `${rate ?? 0}%`;
    track.appendChild(bar);
    row.appendChild(track);
    row.appendChild(textEl('span', 'step-rate__num', rate === null ? '—' : `${rate}%`));
    return row;
  }));

  if (dx.issues.length) {
    statAdvice.textContent = `コンパスの指す先：まずは下の課題カルテの課題1（${dx.issues[0].title}）から取り組みましょう。`;
  } else if (s.weakStep !== null) {
    statAdvice.textContent = `コンパスの指す先：次は「${STEPS[s.weakStep].label}」を丁寧に。${STEPS[s.weakStep].guide.split('。')[0]}。`;
  } else if (state.problems.length) {
    statAdvice.textContent = 'どのステップも型どおり。この調子で次の問題へ進みましょう。';
  } else {
    statAdvice.textContent = '解決シートを進めると、ステップごとの充実度がここに表示されます。';
  }
}

function renderDrillForm(): void {
  drillPromptEl.textContent = todayPrompt();
  const f = state.drillFocus ? FOCUS_DRILLS[state.drillFocus] : null;
  drillFocusBox.classList.toggle('hidden', !f);
  drillFocusName.textContent = f ? f.label : '';
  drillFocusPoint.textContent = f ? f.point : '';
  drillCauseLabel.textContent = f ? f.causeLabel : 'いちばんの原因は？';
  drillCauseHint.textContent = f ? '' : '「なぜ？」を何回か繰り返してから書くのがコツ';
  inputDrillCause.placeholder = f ? f.causePlaceholder : '例：議題とゴールが事前に決まっていない';
  drillIdeasLabel.textContent = f ? f.ideasLabel : '打ち手';
  const min = f ? f.minIdeas : 1;
  drillIdeasHint.textContent = min >= 3 ? '3つすべて' : '1つ以上、最大3つ';
  inputDrillIdeas[0].placeholder = f ? f.ideasPlaceholder : '例：議題とゴールを前日までに共有する';
  inputDrillIdeas.slice(1).forEach((inp, i) => {
    inp.placeholder = `${f ? f.ideasLabel.replace(/（.*）$/, '') : '打ち手'}${i + 2}${min >= 3 ? '' : '（任意）'}`;
  });
}

function startFocusDrill(key: IssueKey): void {
  state.drillFocus = key;
  renderDrillForm();
  renderKarte(diagnose(state.problems));
  sectionDrill.scrollIntoView({ behavior: 'smooth', block: 'start' });
  window.setTimeout(() => inputDrillCause.focus({ preventScroll: true }), 400);
}

function renderKarte(dx: Diagnosis): void {
  if (!state.loaded) {
    karteEl.replaceChildren();
    return;
  }
  if (!dx.ready) {
    const card = document.createElement('div');
    card.className = 'karte-wait card-surface';
    card.appendChild(textEl('p', 'karte-wait__title', `あと${dx.remain}件で診断できます`));
    card.appendChild(textEl('p', 'karte-wait__text', '解決シートを「なぜなぜ分析」より先まで進めると、診断が始まります。現状の書き方・「なぜ」の深さ・打ち手の数と選び方・期限・止まりやすいステップなどから、あなたの課題を見つけます。'));
    karteEl.replaceChildren(card);
    return;
  }

  const nodes: HTMLElement[] = [];
  if (!dx.issues.length) {
    const ok = document.createElement('div');
    ok.className = 'karte-wait card-surface';
    ok.appendChild(textEl('p', 'karte-wait__title', 'いまのところ、大きな課題は見つかっていません'));
    ok.appendChild(textEl('p', 'karte-wait__text', 'この調子で解決シートを進めましょう。記録が増えると、新しい課題が見つかることもあります。'));
    nodes.push(ok);
  }

  const list = document.createElement('ol');
  list.className = 'karte-list';
  dx.issues.forEach((issue, i) => {
    const li = document.createElement('li');
    li.className = 'karte-issue card-surface';
    const head = document.createElement('div');
    head.className = 'karte-issue__head';
    head.appendChild(textEl('span', 'karte-issue__rank', `課題${i + 1}`));
    head.appendChild(textEl('span', 'karte-issue__step', `${stepMark(issue.step)} ${STEPS[issue.step].label}`));
    const high = issue.severity >= 0.5;
    head.appendChild(textEl('span', `karte-issue__level${high ? ' is-high' : ''}`, high ? '要注意' : '気をつけたい'));
    li.appendChild(head);
    li.appendChild(textEl('h3', 'karte-issue__title', issue.title));
    li.appendChild(textEl('p', 'karte-issue__evidence', issue.evidence));
    const meter = document.createElement('div');
    meter.className = 'karte-issue__meter';
    meter.setAttribute('aria-hidden', 'true');
    const bar = document.createElement('div');
    bar.className = 'karte-issue__bar';
    bar.style.width = `${Math.max(8, Math.round(issue.severity * 100))}%`;
    meter.appendChild(bar);
    li.appendChild(meter);
    li.appendChild(textEl('p', 'karte-issue__advice', issue.advice));
    const active = state.drillFocus === issue.key;
    const b = button(active ? '稽古中' : 'この課題を稽古する', `btn btn--sm ${active ? 'btn--ghost' : 'btn--primary'}`, () => startFocusDrill(issue.key));
    li.appendChild(b);
    list.appendChild(li);
  });
  if (dx.issues.length) nodes.push(list);

  if (dx.goods.length) {
    const goods = document.createElement('div');
    goods.className = 'karte-goods';
    goods.appendChild(textEl('p', 'karte-goods__title', 'できていること'));
    const ul = document.createElement('ul');
    dx.goods.forEach((g) => ul.appendChild(textEl('li', '', g)));
    goods.appendChild(ul);
    nodes.push(goods);
  }
  karteEl.replaceChildren(...nodes);
}

function renderDrills(): void {
  const sorted = [...state.drills].sort((a, b) => b.createdAt - a.createdAt);
  const shown = sorted.slice(0, state.drillLimit);
  drillList.replaceChildren(...shown.map((d) => {
    const li = document.createElement('li');
    li.className = 'drill-item card-surface';
    const head = document.createElement('div');
    head.className = 'drill-item__head';
    head.appendChild(textEl('span', 'drill-item__date', labelOf(d.createdAt)));
    const del = button('削除', 'btn btn--ghost btn--sm is-danger', () => {
      const uid = state.uid;
      if (!uid) return;
      askConfirm('この稽古の記録を削除しますか？', () => deleteDrill(uid, d.id));
    });
    head.appendChild(del);
    li.appendChild(head);
    if (d.focus) li.appendChild(textEl('span', 'drill-item__focus', `課題の稽古：${FOCUS_DRILLS[d.focus].label}`));
    li.appendChild(textEl('p', 'drill-item__prompt', d.prompt));
    if (d.cause) li.appendChild(textEl('p', 'drill-item__cause', `原因：${d.cause}`));
    if (d.ideas.length) {
      const ul = document.createElement('ul');
      ul.className = 'drill-item__ideas';
      d.ideas.forEach((idea) => ul.appendChild(textEl('li', '', idea)));
      li.appendChild(ul);
    }
    return li;
  }));
  drillEmpty.classList.toggle('hidden', state.drills.length > 0 || !state.loaded);
  btnDrillMore.classList.toggle('hidden', sorted.length <= state.drillLimit);
}

function problemCard(p: Problem): HTMLElement {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'problem-card card-surface';
  card.addEventListener('click', () => openSheet(p.id));

  const head = document.createElement('div');
  head.className = 'problem-card__head';
  head.appendChild(textEl('span', 'problem-card__title', p.title));
  if (p.status === 'done') {
    const o = OUTCOMES.find((x) => x.key === p.outcome);
    head.appendChild(textEl('span', `outcome-badge outcome-badge--${p.outcome ?? 'none'}`, o ? o.label : '踏破'));
  }
  card.appendChild(head);

  const dots = document.createElement('div');
  dots.className = 'progress-dots';
  STEPS.forEach((_, i) => {
    const dot = document.createElement('span');
    const cls = stepComplete(p, i) ? ' is-complete' : (p.status === 'active' && i === p.step ? ' is-current' : '');
    dot.className = `progress-dots__dot${cls}`;
    dots.appendChild(dot);
  });
  card.appendChild(dots);

  const meta = document.createElement('div');
  meta.className = 'problem-card__meta';
  if (p.status === 'active') {
    meta.appendChild(textEl('span', '', `いまは ${stepMark(p.step)} ${STEPS[p.step].label}`));
    const overdue = overdueCount(p);
    if (overdue) meta.appendChild(textEl('span', 'problem-card__overdue', `期限切れの行動 ${overdue}件`));
  } else if (p.doneAt) {
    meta.appendChild(textEl('span', '', `${labelOf(p.doneAt)} に踏破`));
  }
  card.appendChild(meta);
  return card;
}

function renderProblems(): void {
  const active = state.problems.filter((p) => p.status === 'active').sort((a, b) => b.updatedAt - a.updatedAt);
  const done = state.problems.filter((p) => p.status === 'done').sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  countActive.textContent = String(active.length);
  countDone.textContent = String(done.length);
  problemTabs.querySelectorAll<HTMLButtonElement>('.tabs__btn').forEach((b) => {
    const on = b.dataset.filter === state.problemFilter;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', String(on));
  });
  const list = state.problemFilter === 'active' ? active : done;
  problemList.replaceChildren(...list.map(problemCard));
  problemEmpty.textContent = state.problemFilter === 'active'
    ? '進行中のシートはありません。いま気になっている問題を1つ登録してみましょう。'
    : 'まだ踏破したシートはありません。ふりかえりまで進めると、ここに並びます。';
  problemEmpty.classList.toggle('hidden', list.length > 0 || !state.loaded);
  btnOpenHistoryDone.classList.toggle('hidden', state.problemFilter !== 'done' || done.length === 0);
  historyLinkSub.textContent = done.length
    ? `踏破 ${done.length}件の一覧と、はじめの頃との比較`
    : 'ふりかえりまで進めたシートが、ここに記録されていきます';
}

function renderShelf(): void {
  const items = state.problems
    .filter((p) => p.status === 'done' && (p.nextTime.trim() || p.learning.trim()))
    .sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  shelfList.replaceChildren(...items.map((p) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'shelf-item card-surface';
    b.addEventListener('click', () => openSheet(p.id));
    b.appendChild(textEl('p', 'shelf-item__next', p.nextTime.trim() || p.learning.trim()));
    if (p.nextTime.trim() && p.learning.trim()) b.appendChild(textEl('p', 'shelf-item__learning', p.learning.trim()));
    b.appendChild(textEl('p', 'shelf-item__from', `${p.title}${p.doneAt ? `（${labelOf(p.doneAt)}）` : ''}`));
    li.appendChild(b);
    return li;
  }));
  shelfEmpty.classList.toggle('hidden', items.length > 0 || !state.loaded);
}

function renderHome(): void {
  const dx = diagnose(state.problems);
  renderDashboard(dx);
  renderKarte(dx);
  renderDrills();
  renderProblems();
  renderShelf();
  if (state.view === 'history') renderHistory();
  renderBusy();
}

// ============================================================
// Render: 解決の軌跡
// ============================================================
const HISTORY_FILTERS: { key: HistoryFilter; label: string }[] = [
  { key: 'all', label: 'すべて' },
  ...OUTCOMES.map((o) => ({ key: o.key as HistoryFilter, label: o.label })),
];

function shortDate(ms: number | null): string {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function renderGrowth(doneAsc: Problem[]): void {
  const nodes: HTMLElement[] = [];
  const growth = compareGrowth(doneAsc);
  if (!growth) {
    nodes.push(textEl('h3', 'growth__title', 'はじめの頃と比べる'));
    const remain = MIN_COMPARE - doneAsc.length;
    nodes.push(textEl('p', 'growth__text', doneAsc.length
      ? `あと${remain}件踏破すると、はじめの頃のシートと最近のシートを比べられます。`
      : `解決シートを${MIN_COMPARE}件踏破すると、はじめの頃と最近を比べられます。まずは1件、ふりかえりまで進めてみましょう。`));
    const meter = document.createElement('div');
    meter.className = 'growth__meter';
    meter.setAttribute('role', 'progressbar');
    meter.setAttribute('aria-valuemin', '0');
    meter.setAttribute('aria-valuemax', String(MIN_COMPARE));
    meter.setAttribute('aria-valuenow', String(doneAsc.length));
    const bar = document.createElement('div');
    bar.className = 'growth__bar';
    bar.style.width = `${(doneAsc.length / MIN_COMPARE) * 100}%`;
    meter.appendChild(bar);
    nodes.push(meter, textEl('p', 'growth__count', `${doneAsc.length} / ${MIN_COMPARE}件`));
    growthEl.replaceChildren(...nodes);
    return;
  }

  const n = doneAsc.length;
  const early = doneAsc.slice(0, growth.size);
  const recent = doneAsc.slice(-growth.size);
  nodes.push(textEl('h3', 'growth__title', `はじめの${growth.size}件と、最近の${growth.size}件`));
  nodes.push(textEl('p', 'growth__period',
    `No.1〜${growth.size}（${shortDate(early[0].doneAt)}〜${shortDate(early[early.length - 1].doneAt)}） → No.${n - growth.size + 1}〜${n}（${shortDate(recent[0].doneAt)}〜${shortDate(recent[recent.length - 1].doneAt)}）`));

  const head = document.createElement('div');
  head.className = 'growth-row growth-row--head';
  head.append(textEl('span', '', ''), textEl('span', '', 'はじめ'), textEl('span', '', '最近'), textEl('span', '', '変化'));
  const table = document.createElement('div');
  table.className = 'growth__table';
  table.appendChild(head);
  growth.rows.forEach((r) => {
    const row = document.createElement('div');
    row.className = `growth-row is-${r.trend}`;
    row.append(
      textEl('span', 'growth-row__label', r.label),
      textEl('span', 'growth-row__before', r.before),
      textEl('span', 'growth-row__after', r.after),
      textEl('span', 'growth-row__diff', r.diff),
    );
    table.appendChild(row);
  });
  nodes.push(table);
  nodes.push(textEl('p', 'growth__summary', growth.improvedCount
    ? `${growth.rows.length}項目中 ${growth.improvedCount}項目で、はじめの頃より伸びています。`
    : 'まだ大きな変化はありません。課題カルテを参考に、型を意識して続けましょう。'));
  growthEl.replaceChildren(...nodes);
}

function historyItem(p: Problem, no: number): HTMLElement {
  const m = sheetMetrics(p);
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'history-item card-surface';
  b.addEventListener('click', () => openSheet(p.id));

  const head = document.createElement('div');
  head.className = 'history-item__head';
  head.appendChild(textEl('span', 'history-item__no', `No.${no}`));
  if (p.doneAt) head.appendChild(textEl('span', 'history-item__date', labelOf(p.doneAt)));
  const o = OUTCOMES.find((x) => x.key === p.outcome);
  head.appendChild(textEl('span', `outcome-badge outcome-badge--${p.outcome ?? 'none'}`, o ? o.label : '踏破'));
  b.appendChild(head);
  b.appendChild(textEl('p', 'history-item__title', p.title));

  const chips = document.createElement('div');
  chips.className = 'history-item__chips';
  [
    `なぜ ${m.whys}段`,
    `打ち手 ${m.ideas}個`,
    `型 ${m.form}/6`,
    m.days === 0 ? '当日に踏破' : `${m.days}日で踏破`,
  ].forEach((t) => chips.appendChild(textEl('span', 'history-item__chip', t)));
  b.appendChild(chips);

  const lesson = p.nextTime.trim() || p.learning.trim();
  if (lesson) b.appendChild(textEl('p', 'history-item__lesson', `次に活かす：${lesson}`));
  li.appendChild(b);
  return li;
}

function renderHistory(): void {
  const doneAsc = doneSheetsAsc(state.problems);
  renderGrowth(doneAsc);

  historyFilterEl.replaceChildren(...HISTORY_FILTERS.map((f) => {
    const count = f.key === 'all' ? doneAsc.length : doneAsc.filter((p) => p.outcome === f.key).length;
    const on = state.historyFilter === f.key;
    const b = button(`${f.label} ${count}`, `tabs__btn${on ? ' is-active' : ''}`, () => {
      state.historyFilter = f.key;
      renderHistory();
    });
    b.dataset.filter = f.key;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(on));
    return b;
  }));
  historySortEl.querySelectorAll<HTMLButtonElement>('.sort-toggle__btn').forEach((b) => {
    const on = b.dataset.sort === state.historySort;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-pressed', String(on));
  });

  const numbered = doneAsc.map((p, i) => ({ p, no: i + 1 }));
  const filtered = numbered.filter(({ p }) => state.historyFilter === 'all' || p.outcome === state.historyFilter);
  if (state.historySort === 'desc') filtered.reverse();
  historyList.replaceChildren(...filtered.map(({ p, no }) => historyItem(p, no)));
  historyEmpty.textContent = doneAsc.length
    ? 'この条件に当てはまるシートはありません。'
    : 'まだ踏破したシートはありません。解決シートをふりかえりまで進めると、ここに記録が並びます。';
  historyEmpty.classList.toggle('hidden', filtered.length > 0 || !state.loaded);
}

function openHistory(): void {
  state.historyFilter = 'all';
  showView('history');
  renderHistory();
}

// ============================================================
// Render: sheet editor
// ============================================================
function renderStepper(): void {
  const d = state.draft;
  if (!d) return;
  stepperEl.replaceChildren(...STEPS.map((step, i) => {
    const li = document.createElement('li');
    const cls = [
      'stepper__item',
      i === state.viewStep ? 'is-current' : '',
      stepComplete(d, i) ? 'is-complete' : '',
    ].filter(Boolean).join(' ');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.setAttribute('aria-current', i === state.viewStep ? 'step' : 'false');
    b.appendChild(textEl('span', 'stepper__num', String(i + 1)));
    b.appendChild(textEl('span', 'stepper__label', step.short));
    b.addEventListener('click', () => {
      state.viewStep = i;
      renderSheet();
    });
    li.appendChild(b);
    return li;
  }));
}

function renderSheetNav(): void {
  const d = state.draft;
  if (!d) return;
  btnStepPrev.disabled = state.viewStep === 0;
  if (state.viewStep < STEPS.length - 1) {
    btnStepNext.textContent = '保存して次へ →';
  } else {
    btnStepNext.textContent = d.status === 'done' ? '保存する' : 'ふりかえりを完了して踏破';
  }
  btnStepSave.classList.toggle('hidden', state.viewStep === STEPS.length - 1);
}

function onDraftChange(rerender: boolean): void {
  state.dirty = true;
  if (rerender) renderSheet(false);
  else {
    renderStepper();
    renderSheetSend();
  }
}

function renderSheet(scrollTop = true): void {
  const d = state.draft;
  if (!d) return;
  const step = STEPS[state.viewStep];
  stepNo.textContent = `STEP ${state.viewStep + 1} / ${STEPS.length}`;
  stepTitle.textContent = step.label;
  stepGuide.textContent = step.guide;
  const issue = diagnose(state.problems).issues.find((x) => x.step === state.viewStep);
  stepAlert.classList.toggle('hidden', !issue);
  stepAlertText.textContent = issue ? `${issue.title}。${issue.advice}` : '';
  renderStepBody(stepBody, d, state.viewStep, onDraftChange);
  renderSheetSend();
  renderStepper();
  renderSheetNav();
  renderBusy();
  if (scrollTop) window.scrollTo({ top: 0 });
}

/** ⑤行動計画のときだけ「実行タブに送る」を出す */
function renderSheetSend(): void {
  const d = state.draft;
  const show = !!d && state.viewStep === 4;
  sheetSend.classList.toggle('hidden', !show);
  if (!d || !show) return;
  const open = d.actions.filter((a) => a.text.trim() && !a.done).length;
  btnSheetSend.disabled = open === 0;
  sheetSendNote.textContent = open === 0
    ? '送れる行動がありません。まだ終わっていない行動を書くと送れます。'
    : hasSentProject(d.id)
      ? `このシートのプロジェクトに、まだ送っていない行動（最大${open}件）を追加します。`
      : `まだ終わっていない行動${open}件を「やり切る」画面のタスクにします。次の一手として1つずつ示されます。`;
}

function showView(view: View): void {
  state.view = view;
  viewHome.classList.toggle('hidden', view !== 'home');
  viewSheet.classList.toggle('hidden', view !== 'sheet');
  viewHistory.classList.toggle('hidden', view !== 'history');
  viewExec.classList.toggle('hidden', view !== 'exec');
  // 「考える / やり切る」の切り替えは、その2画面のときだけ出す
  modeSwitch.classList.toggle('hidden', view !== 'home' && view !== 'exec');
  modeSwitch.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) => {
    const on = b.dataset.mode === view;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', String(on));
  });
  window.scrollTo({ top: 0 });
}

function openSheet(id: string): void {
  const p = state.problems.find((x) => x.id === id);
  if (!p) return;
  state.draft = cloneProblem(p);
  state.viewStep = p.status === 'done' ? STEPS.length - 1 : p.step;
  state.dirty = false;
  state.sheetReturn = state.view === 'history' ? 'history' : 'home';
  inputSheetTitle.value = p.title;
  showView('sheet');
  renderSheet();
}

function closeSheet(): void {
  state.draft = null;
  state.dirty = false;
  showView(state.sheetReturn);
  renderHome();
}

/** draft を保存用データに整える（空欄の行動・打ち手を除く） */
function toData(d: Problem, step: number): ProblemData {
  const ideas = d.ideas.filter((i) => i.text.trim());
  return {
    title: d.title.trim() || '無題の問題',
    status: d.status,
    step,
    updatedAt: Date.now(),
    doneAt: d.doneAt,
    ideal: d.ideal.trim(),
    current: d.current.trim(),
    gap: d.gap.trim(),
    whys: d.whys.map((w) => w.trim()),
    rootCause: d.rootCause.trim(),
    ideas,
    chosenIdeaId: ideas.some((i) => i.id === d.chosenIdeaId) ? d.chosenIdeaId : '',
    actions: d.actions.map((a) => ({ ...a, text: a.text.trim() })).filter((a) => a.text),
    outcome: d.outcome,
    result: d.result.trim(),
    learning: d.learning.trim(),
    nextTime: d.nextTime.trim(),
  };
}

async function saveDraft(nextStep: number, extra: Partial<Problem> = {}): Promise<boolean> {
  const uid = state.uid;
  const d = state.draft;
  if (!uid || !d) return false;
  Object.assign(d, extra);
  // 進行中のシートは、到達したいちばん先のステップを記録する
  const step = d.status === 'done' ? d.step : Math.max(d.step, nextStep);
  const data = toData(d, step);
  const ok = await withLock('sheet', () => saveProblem(uid, d.id, data));
  if (ok && state.draft && state.draft.id === d.id) {
    state.draft = cloneProblem({ ...d, ...data });
    state.dirty = false;
  }
  return ok;
}

// ============================================================
// Auth
// ============================================================
function onLoadError(err: Error): void {
  console.error(err);
  showToast('データの読み込みに失敗しました。再読み込みしてください');
}

function handleUser(user: User | null): void {
  state.unsubscribers.forEach((fn) => fn());
  state.unsubscribers = [];
  state.problems = [];
  state.drills = [];
  state.loaded = false;
  state.drillFocus = null;
  state.uid = user?.uid ?? null;
  state.draft = null;
  state.dirty = false;
  showView('home');
  setExecUser(user?.uid ?? null, onLoadError);

  if (!user) {
    loginScreen.classList.remove('hidden');
    appEl.classList.add('hidden');
    userInfo.classList.add('hidden');
    return;
  }

  loginScreen.classList.add('hidden');
  appEl.classList.remove('hidden');
  userInfo.classList.remove('hidden');
  userName.textContent = user.displayName ?? '';
  if (user.photoURL) {
    userAvatar.src = user.photoURL;
    userAvatar.classList.remove('hidden');
  } else {
    userAvatar.classList.add('hidden');
  }

  renderDrillForm();
  renderHome();
  let gotProblems = false;
  let gotDrills = false;
  const markLoaded = (): void => { state.loaded = gotProblems && gotDrills; };
  state.unsubscribers.push(
    subscribeProblems(user.uid, (list) => {
      state.problems = list;
      gotProblems = true;
      markLoaded();
      renderHome();
    }, onLoadError),
    subscribeDrills(user.uid, (list) => {
      state.drills = list;
      gotDrills = true;
      markLoaded();
      renderHome();
    }, onLoadError),
  );
}

// ============================================================
// Events: auth
// ============================================================
btnGoogleLogin.addEventListener('click', async () => {
  btnGoogleLogin.disabled = true;
  try {
    await loginWithGoogle();
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
      console.error(err);
      showToast('ログインに失敗しました');
    }
  } finally {
    btnGoogleLogin.disabled = false;
  }
});

btnLogout.addEventListener('click', async () => {
  try {
    await logout();
  } catch (err) {
    console.error(err);
    showToast('ログアウトに失敗しました');
  }
});

// ============================================================
// Events: drill
// ============================================================
btnDrillShuffle.addEventListener('click', () => {
  state.promptOffset += 1;
  renderDrillForm();
});

drillForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const uid = state.uid;
  if (!uid) return;
  const cause = inputDrillCause.value.trim().slice(0, 300);
  const ideas = inputDrillIdeas.map((i) => i.value.trim().slice(0, 100)).filter(Boolean);
  if (!cause) {
    showToast('原因を書いてみましょう');
    inputDrillCause.focus();
    return;
  }
  const focus = state.drillFocus;
  const f = focus ? FOCUS_DRILLS[focus] : null;
  if (f?.needsNumber && !/[0-9０-９]/.test(cause)) {
    showToast('数字を1つ入れてみましょう（例：週3回、平均30分）');
    inputDrillCause.focus();
    return;
  }
  const minIdeas = f ? f.minIdeas : 1;
  if (ideas.length < minIdeas) {
    showToast(minIdeas >= 3 ? '3つすべて埋めてみましょう' : '打ち手を1つ以上書いてみましょう');
    inputDrillIdeas[Math.min(ideas.length, 2)].focus();
    return;
  }
  const prompt = todayPrompt();
  void withLock('drill', async () => {
    await createDrill(uid, { prompt, cause, ideas, focus, dateKey: todayKey(), createdAt: Date.now() });
    inputDrillCause.value = '';
    inputDrillIdeas.forEach((i) => { i.value = ''; });
    state.promptOffset += 1;
    state.drillFocus = null;
    renderDrillForm();
    showToast(focus ? '課題の稽古おつかれさま！ +2pt' : '稽古おつかれさま！ +2pt');
  });
});

btnDrillFocusClear.addEventListener('click', () => {
  state.drillFocus = null;
  renderDrillForm();
  renderKarte(diagnose(state.problems));
});

btnDrillMore.addEventListener('click', () => {
  state.drillLimit += DRILL_PAGE;
  renderDrills();
});

// ============================================================
// Events: problems
// ============================================================
problemForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const uid = state.uid;
  if (!uid) return;
  const title = inputProblemTitle.value.trim().slice(0, 80);
  if (!title) {
    showToast('取り組む問題を入力してください');
    inputProblemTitle.focus();
    return;
  }
  void withLock('problem', async () => {
    const id = await createProblem(uid, title);
    inputProblemTitle.value = '';
    state.problemFilter = 'active';
    // スナップショット反映後にシートを開く
    const tryOpen = (n: number): void => {
      if (state.problems.some((p) => p.id === id)) openSheet(id);
      else if (n > 0) window.setTimeout(() => tryOpen(n - 1), 100);
    };
    tryOpen(20);
  });
});

problemTabs.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.tabs__btn');
  const filter = btn?.dataset.filter;
  if (filter !== 'active' && filter !== 'done') return;
  state.problemFilter = filter;
  renderProblems();
});

// ============================================================
// Events: 解決の軌跡
// ============================================================
btnOpenHistory.addEventListener('click', openHistory);
btnOpenHistoryDone.addEventListener('click', openHistory);
btnHistoryBack.addEventListener('click', () => {
  showView('home');
  renderHome();
});

historySortEl.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.sort-toggle__btn');
  const sort = btn?.dataset.sort;
  if (sort !== 'asc' && sort !== 'desc') return;
  state.historySort = sort;
  renderHistory();
});

// ============================================================
// Events: sheet editor
// ============================================================
inputSheetTitle.addEventListener('input', () => {
  if (!state.draft) return;
  state.draft.title = inputSheetTitle.value;
  state.dirty = true;
});

// ============================================================
// Events: 考える / やり切る（実行）
// ============================================================
initExec({ askConfirm });

modeSwitch.addEventListener('click', (e) => {
  const mode = (e.target as HTMLElement).closest<HTMLElement>('[data-mode]')?.dataset.mode;
  if (mode === 'exec') {
    showView('exec');
    renderExec();
  } else if (mode === 'home') {
    showView('home');
    renderHome();
  }
});

btnSheetSend.addEventListener('click', async () => {
  const d = state.draft;
  if (!d || btnSheetSend.disabled) return;
  btnSheetSend.disabled = true;
  const added = await sendFromSheet(d.id, d.title.trim() || '無題の問題', d.actions);
  renderSheetSend();
  if (added === null) return;
  showToast(added === 0 ? 'すべて送信済みです。「やり切る」画面で確認できます' : `${added}件を「やり切る」画面に送りました`);
});

btnSheetBack.addEventListener('click', () => {
  if (state.dirty) openOverlay(leaveOverlay);
  else closeSheet();
});

btnLeaveDiscard.addEventListener('click', () => {
  closeOverlay(leaveOverlay);
  closeSheet();
});

btnLeaveSave.addEventListener('click', async () => {
  if (!state.draft) return;
  if (await saveDraft(state.viewStep)) {
    closeOverlay(leaveOverlay);
    closeSheet();
    showToast('保存しました');
  }
});

btnSheetDelete.addEventListener('click', () => {
  const uid = state.uid;
  const d = state.draft;
  if (!uid || !d) return;
  askConfirm('この解決シートを削除しますか？', async () => {
    await deleteProblem(uid, d.id);
    closeSheet();
    showToast('削除しました');
  });
});

btnStepPrev.addEventListener('click', () => {
  if (state.viewStep === 0) return;
  state.viewStep -= 1;
  renderSheet();
});

btnStepSave.addEventListener('click', async () => {
  if (await saveDraft(state.viewStep)) {
    showToast('保存しました');
    renderSheet(false);
  }
});

btnStepNext.addEventListener('click', async () => {
  const d = state.draft;
  if (!d) return;
  const last = state.viewStep === STEPS.length - 1;
  if (!last) {
    if (await saveDraft(state.viewStep + 1)) {
      state.viewStep += 1;
      renderSheet();
    }
    return;
  }
  if (!d.outcome) {
    showToast('結果を選んでください');
    return;
  }
  if (!d.learning.trim()) {
    showToast('うまくいった理由・いかなかった理由を書きましょう');
    document.getElementById('f-learning')?.focus();
    return;
  }
  const wasDone = d.status === 'done';
  const extra: Partial<Problem> = wasDone ? {} : { status: 'done', doneAt: Date.now() };
  if (await saveDraft(state.viewStep, extra)) {
    closeSheet();
    showToast(wasDone ? '保存しました' : `踏破おめでとう！ +${POINTS_PER_SHEET}pt`);
  } else if (!wasDone && state.draft) {
    // 保存に失敗したら完了状態を戻す
    state.draft.status = 'active';
    state.draft.doneAt = null;
  }
});

// ============================================================
// Events: dialogs / feedback
// ============================================================
btnConfirmCancel.addEventListener('click', () => {
  state.confirmAction = null;
  closeOverlay(confirmOverlay);
});

btnConfirmDelete.addEventListener('click', async () => {
  const action = state.confirmAction;
  if (!action) return;
  btnConfirmDelete.disabled = true;
  try {
    state.confirmAction = null;
    closeOverlay(confirmOverlay);
    await action();
  } catch (err) {
    console.error(err);
    showToast('削除に失敗しました');
  } finally {
    btnConfirmDelete.disabled = false;
  }
});

feedbackBtn.addEventListener('click', () => {
  openOverlay(feedbackOverlay);
  inputFeedbackMessage.focus();
});

btnFeedbackClose.addEventListener('click', () => closeOverlay(feedbackOverlay));

btnFeedbackSend.addEventListener('click', async () => {
  const message = inputFeedbackMessage.value.trim();
  if (!message) {
    showToast('内容を入力してください');
    return;
  }
  if (btnFeedbackSend.disabled) return;
  btnFeedbackSend.disabled = true;
  const ok = await submitFeedback(message);
  btnFeedbackSend.disabled = false;
  if (ok) {
    inputFeedbackMessage.value = '';
    closeOverlay(feedbackOverlay);
    showToast('送信しました。ありがとうございます！');
  } else {
    showToast('送信に失敗しました。時間をおいてお試しください');
  }
});

// オーバーレイの背景クリック / Escで閉じる
const overlays = [leaveOverlay, feedbackOverlay, confirmOverlay, $('ex-project-modal')];

function closeAllOverlays(target?: HTMLElement): void {
  (target ? [target] : overlays).forEach((o) => {
    closeOverlay(o);
    if (o === confirmOverlay) state.confirmAction = null;
  });
}

overlays.forEach((overlay) => {
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeAllOverlays(overlay);
  });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAllOverlays();
});

// 保存していない入力があるままページを離れようとしたら警告する
window.addEventListener('beforeunload', (e) => {
  if (state.dirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// 日付が変わったら「今日のお題」「ひとこと」を更新する
let lastDay = todayKey();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.uid) return;
  if (todayKey() !== lastDay) {
    lastDay = todayKey();
    state.promptOffset = 0;
    renderDrillForm();
  }
  if (!state.draft) renderHome();
});

onAuthChange(handleUser);
