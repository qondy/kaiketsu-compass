// 「実行」タブ（旧アプリ Tsugite を統合）。決めた行動をプロジェクト・タスクに分解し、「次の一手」をひとつだけ示して進める。
import {
  ExecProject, ExecTask, INBOX_TITLE, MAX_TITLE,
  subscribeExecProjects, subscribeExecTasks, createExecProject, renameExecProject, archiveExecProject,
  createExecTask, setExecTaskCompleted, deleteExecProjectWithTasks, deleteExecTaskWithDescendants,
  nextCandidates, isStalled, streakDays, recentCompleted, sendActionsToExec,
  parseTsugiteExport, importTsugite,
} from './exec-store';
import { showToast, openOverlay, closeOverlay, textEl, iconEl } from './ui';
import { track } from './analytics';
import { dayKey as chartDayKey, renderDailyChart, sumByDay } from './dailyChart';

interface Deps {
  askConfirm: (title: string, action: () => Promise<void>) => void;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const ICON = {
  check: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 33 L26 45 L50 19"/></svg>',
  done: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 33 L26 45 L50 19"/></svg>',
  skip: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="M18 16 L38 32 L18 48 Z"/><line x1="44" y1="16" x2="44" y2="48"/></svg>',
  warn: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="M32 12 L54 50 H10 Z"/><line x1="32" y1="26" x2="32" y2="38"/><circle cx="32" cy="44" r="1.5" fill="currentColor" stroke="none"/></svg>',
  tri: '<svg viewBox="0 0 64 64" fill="currentColor" stroke="none"><path d="M22 16 L46 32 L22 48 Z"/></svg>',
  pen: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="M40 12 L52 24 L24 52 L12 52 L12 40 Z"/><line x1="34" y1="18" x2="46" y2="30"/></svg>',
  archive: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 20 L32 10 L54 20 L32 30 Z"/><path d="M10 20 V46 L32 56 V30"/><path d="M54 20 V46 L32 56"/></svg>',
  restore: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="M22 22 H40 A14 14 0 1 1 40 50 H30"/><path d="M30 12 L18 22 L30 32"/></svg>',
  trash: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 18 H50"/><path d="M22 18 V12 Q22 10 24 10 H40 Q42 10 42 12 V18"/><path d="M18 18 L21 52 Q21 54 23 54 H41 Q43 54 43 52 L46 18"/><line x1="26" y1="26" x2="27" y2="46"/><line x1="38" y1="26" x2="37" y2="46"/></svg>',
  plus: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><line x1="32" y1="16" x2="32" y2="48"/><line x1="16" y1="32" x2="48" y2="32"/></svg>',
};

let deps: Deps;
let uid: string | null = null;
let unsubs: (() => void)[] = [];
let projects: ExecProject[] = [];
let tasks: ExecTask[] = [];
const expanded = new Set<string>();
let skipIndex = 0;
let editingProjectId: string | null = null;
const busy = new Set<string>();

async function lock(key: string, fn: () => Promise<void>, error = '保存に失敗しました。通信環境を確認してください'): Promise<void> {
  if (busy.has(key)) return;
  busy.add(key);
  try {
    await fn();
  } catch (e) {
    console.error(e);
    showToast(error);
  } finally {
    busy.delete(key);
  }
}

function iconBtn(svg: string, action: string, label: string, danger = false): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `ex-icon-btn${danger ? ' is-danger' : ''}`;
  b.dataset.action = action;
  b.setAttribute('aria-label', label);
  b.title = label;
  b.append(iconEl(svg, 'ex-icon'));
  return b;
}

// ============================================================
// 描画
// ============================================================
export function renderExec(): void {
  if (!uid) return;
  renderNext();
  $('ex-stat-streak').textContent = String(streakDays(tasks));
  $('ex-stat-weekly').textContent = String(recentCompleted(tasks));
  renderDailyChart(
    $('ex-daily-chart'),
    sumByDay(tasks.filter((t) => t.completed && t.completedAt).map((t) => [chartDayKey(new Date(t.completedAt!)), 1])),
    { label: '完了したタスク', format: (v) => `${v}件` },
  );
  renderProjects();
}

function renderNext(): void {
  const box = $('ex-next');
  box.replaceChildren();
  const list = nextCandidates(projects, tasks);
  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'ex-next ex-next--empty';
    empty.append(textEl('p', '', projects.length === 0
      ? 'まだプロジェクトがありません。下の「＋ 追加」か、解決シートの⑤行動計画から送ってみましょう。'
      : '今すぐ着手できるタスクはありません。プロジェクトにタスクを追加しましょう。'));
    box.append(empty);
    return;
  }
  skipIndex %= list.length;
  const c = list[skipIndex];
  const card = document.createElement('div');
  card.className = 'ex-next';
  card.dataset.taskId = c.task.id;
  card.append(textEl('div', 'ex-next__label', c.project.title));
  if (c.breadcrumb.length) card.append(textEl('div', 'ex-next__crumb', c.breadcrumb.join(' › ')));
  card.append(textEl('div', 'ex-next__title', c.task.title));
  const actions = document.createElement('div');
  actions.className = 'ex-next__actions';
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'btn ex-next__done';
  done.dataset.action = 'complete-next';
  done.append(iconEl(ICON.done, 'ex-icon'), document.createTextNode(' 完了にする'));
  actions.append(done);
  if (list.length > 1) {
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'btn ex-next__skip';
    skip.dataset.action = 'skip-next';
    skip.append(iconEl(ICON.skip, 'ex-icon'), document.createTextNode(' 後で'));
    actions.append(skip);
  }
  card.append(actions);
  if (c.isStalled) {
    const warn = document.createElement('div');
    warn.className = 'ex-next__crumb ex-next__warn';
    warn.append(iconEl(ICON.warn, 'ex-icon'), document.createTextNode(' しばらく動きがありません。分解してみませんか？'));
    card.append(warn);
  }
  box.append(card);
}

function renderProjects(): void {
  const active = projects.filter((p) => !p.archived);
  const archived = projects.filter((p) => p.archived);
  $('ex-project-list').replaceChildren(...active.map(projectCard));
  $('ex-archived-list').replaceChildren(...archived.map(projectCard));
  $('ex-archived-count').textContent = String(archived.length);
  $('ex-archived').classList.toggle('hidden', archived.length === 0);
  $('ex-project-empty').classList.toggle('hidden', active.length > 0);
}

function projectCard(p: ExecProject): HTMLElement {
  const card = document.createElement('div');
  card.className = 'ex-project';
  card.dataset.id = p.id;
  const own = tasks.filter((t) => t.projectId === p.id);
  const open = expanded.has(p.id);

  const head = document.createElement('div');
  head.className = 'ex-project__head';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'ex-project__toggle';
  toggle.dataset.action = 'toggle-project';
  toggle.setAttribute('aria-expanded', String(open));
  toggle.append(iconEl(ICON.tri, `ex-project__tri${open ? ' is-open' : ''}`), textEl('span', 'ex-project__title', p.title));
  if (p.sourceProblemId) toggle.append(textEl('span', 'ex-project__from', '解決シート'));
  toggle.append(textEl('span', 'ex-project__progress', own.length ? `${own.filter((t) => t.completed).length}/${own.length}` : ''));
  const actions = document.createElement('div');
  actions.className = 'ex-project__actions';
  actions.append(
    iconBtn(ICON.pen, 'rename-project', '名前を変更'),
    p.archived ? iconBtn(ICON.restore, 'unarchive-project', 'アーカイブから戻す') : iconBtn(ICON.archive, 'archive-project', 'アーカイブ'),
    iconBtn(ICON.trash, 'delete-project', '削除', true),
  );
  head.append(toggle, actions);
  card.append(head);

  if (open) {
    const body = document.createElement('div');
    body.className = 'ex-project__body';
    const roots = own.filter((t) => t.parentId === null);
    if (roots.length) {
      const tree = document.createElement('div');
      tree.className = 'ex-tree';
      roots.forEach((t) => tree.append(taskItem(t, own)));
      body.append(tree);
    } else {
      body.append(textEl('p', 'section__desc', 'まだタスクがありません。'));
    }
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'btn btn--ghost btn--sm ex-add-root';
    add.dataset.action = 'add-root-task';
    add.textContent = '＋ タスク追加';
    body.append(add);
    card.append(body);
  }
  return card;
}

function taskItem(t: ExecTask, own: ExecTask[]): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = `ex-task${t.completed ? ' is-done' : ''}`;
  wrap.dataset.id = t.id;
  const row = document.createElement('div');
  row.className = 'ex-task__row';
  const check = document.createElement('button');
  check.type = 'button';
  check.className = `ex-task__check${t.completed ? ' is-done' : ''}`;
  check.dataset.action = 'toggle-task';
  check.setAttribute('aria-label', t.completed ? '未完了に戻す' : '完了にする');
  check.setAttribute('aria-pressed', String(t.completed));
  check.append(iconEl(ICON.check, 'ex-task__mark'));
  row.append(check, textEl('span', 'ex-task__text', t.title));
  if (isStalled(t, own)) row.append(textEl('span', 'ex-task__badge', '分解してみる？'));
  const actions = document.createElement('div');
  actions.className = 'ex-task__actions';
  actions.append(iconBtn(ICON.plus, 'add-subtask', 'サブタスクを追加'), iconBtn(ICON.trash, 'delete-task', '削除', true));
  row.append(actions);
  wrap.append(row);
  const children = own.filter((c) => c.parentId === t.id);
  if (children.length) {
    const nested = document.createElement('div');
    nested.className = 'ex-tree ex-tree--nested';
    children.forEach((c) => nested.append(taskItem(c, own)));
    wrap.append(nested);
  }
  return wrap;
}

function addForm(onSubmit: (title: string) => Promise<void>): HTMLFormElement {
  const form = document.createElement('form');
  form.className = 'ex-add-form';
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'タスク名を入力';
  input.maxLength = MAX_TITLE;
  input.setAttribute('aria-label', 'タスク名');
  const btn = document.createElement('button');
  btn.type = 'submit';
  btn.className = 'btn btn--primary btn--sm';
  btn.textContent = '追加';
  form.append(input, btn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = input.value.trim();
    if (!title || btn.disabled) return;
    btn.disabled = true;
    onSubmit(title).finally(() => form.remove());
  });
  window.setTimeout(() => input.focus(), 0);
  return form;
}

// ============================================================
// 操作
// ============================================================
function onProjectListClick(e: MouseEvent): void {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
  if (!btn || !uid) return;
  const u = uid;
  const card = btn.closest<HTMLElement>('.ex-project');
  const projectId = card?.dataset.id;
  const item = btn.closest<HTMLElement>('.ex-task');
  const taskId = item?.dataset.id;
  const project = projects.find((p) => p.id === projectId);
  const task = tasks.find((t) => t.id === taskId);

  switch (btn.dataset.action) {
    case 'toggle-project':
      if (!projectId) return;
      if (expanded.has(projectId)) expanded.delete(projectId); else expanded.add(projectId);
      renderProjects();
      break;
    case 'rename-project':
      if (project) openProjectModal(project);
      break;
    case 'archive-project':
    case 'unarchive-project':
      if (!projectId) return;
      void lock(`archive-${projectId}`, () => archiveExecProject(u, projectId, btn.dataset.action === 'archive-project'));
      break;
    case 'delete-project':
      if (!project) return;
      deps.askConfirm(`「${project.title}」を削除しますか？（中のタスクもすべて削除されます）`,
        () => deleteExecProjectWithTasks(u, project.id, tasks).then(() => showToast('削除しました')));
      break;
    case 'toggle-task':
      if (!task) return;
      void lock(`task-${task.id}`, () => setExecTaskCompleted(u, task.id, !task.completed));
      if (!task.completed) track('exec_task_done');
      break;
    case 'delete-task':
      if (!task) return;
      deps.askConfirm(`「${task.title}」を削除しますか？`,
        () => deleteExecTaskWithDescendants(u, task.id, tasks).then(() => showToast('削除しました')));
      break;
    case 'add-subtask':
      if (!task || !item || item.querySelector(':scope > .ex-add-form')) return;
      item.querySelector('.ex-task__row')!.after(addForm((title) => lock('add-task', async () => {
        await createExecTask(u, task.projectId, task.id, title, tasks.filter((t) => t.parentId === task.id).length);
      }, '追加に失敗しました')));
      break;
    case 'add-root-task':
      if (!projectId || !card || card.querySelector('.ex-add-form')) return;
      btn.before(addForm((title) => lock('add-task', async () => {
        await createExecTask(u, projectId, null, title, tasks.filter((t) => t.projectId === projectId && t.parentId === null).length);
      }, '追加に失敗しました')));
      break;
    default:
      break;
  }
}

function openProjectModal(project: ExecProject | null): void {
  editingProjectId = project ? project.id : null;
  $('ex-project-modal-title').textContent = project ? 'プロジェクト名を変更' : '新しいプロジェクト';
  $<HTMLInputElement>('ex-input-project-title').value = project ? project.title : '';
  openOverlay($('ex-project-modal'));
  window.setTimeout(() => $<HTMLInputElement>('ex-input-project-title').focus(), 0);
}

async function ensureInbox(u: string): Promise<string> {
  const inbox = projects.find((p) => p.title === INBOX_TITLE && !p.archived);
  if (inbox) return inbox.id;
  const id = await createExecProject(u, INBOX_TITLE, projects.length);
  expanded.add(id);
  renderProjects();
  return id;
}

// ============================================================
// 集中タイマー（25分）
// ============================================================
const FOCUS_SEC = 25 * 60;
let remaining = FOCUS_SEC;
let timerId: number | null = null;

function fmt(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(Math.max(0, sec % 60)).padStart(2, '0')}`;
}

function setTimerButtons(running: boolean): void {
  $('ex-timer-start').classList.toggle('hidden', running);
  $('ex-timer-pause').classList.toggle('hidden', !running);
}

function pauseTimer(): void {
  if (timerId !== null) window.clearInterval(timerId);
  timerId = null;
  setTimerButtons(false);
}

function startTimer(): void {
  if (timerId !== null) return;
  if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
  setTimerButtons(true);
  timerId = window.setInterval(() => {
    remaining -= 1;
    $('ex-timer').textContent = fmt(remaining);
    if (remaining <= 0) {
      pauseTimer();
      remaining = FOCUS_SEC;
      $('ex-timer').textContent = fmt(remaining);
      showToast('集中タイムが終わりました。お疲れさまでした！');
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('解決コンパス', { body: '集中タイムが終わりました。お疲れさまでした！', icon: 'favicon.svg' });
      }
    }
  }, 1000);
}

// ============================================================
// 初期化・ログイン状態
// ============================================================
export function initExec(d: Deps): void {
  deps = d;
  $('ex-project-list').addEventListener('click', onProjectListClick);
  $('ex-archived-list').addEventListener('click', onProjectListClick);

  $('ex-next').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    const taskId = btn?.closest<HTMLElement>('.ex-next')?.dataset.taskId;
    if (!btn || !taskId || !uid) return;
    const u = uid;
    if (btn.dataset.action === 'complete-next') {
      track('exec_task_done');
      void lock(`task-${taskId}`, () => setExecTaskCompleted(u, taskId, true).then(() => showToast('完了しました。次の一手へ')));
    } else if (btn.dataset.action === 'skip-next') {
      skipIndex += 1;
      renderNext();
    }
  });

  const capture = $<HTMLFormElement>('ex-capture');
  const captureInput = $<HTMLInputElement>('ex-capture-input');
  capture.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = captureInput.value.trim();
    if (!uid || !title) return;
    const u = uid;
    void lock('capture', async () => {
      const inboxId = await ensureInbox(u);
      await createExecTask(u, inboxId, null, title, tasks.filter((t) => t.projectId === inboxId && t.parentId === null).length);
      captureInput.value = '';
      showToast('Inboxに追加しました');
    }, '追加に失敗しました');
  });

  $('ex-add-project').addEventListener('click', () => openProjectModal(null));
  const closeModal = (): void => closeOverlay($('ex-project-modal'));
  $('ex-project-modal-close').addEventListener('click', closeModal);
  $('ex-project-cancel').addEventListener('click', closeModal);
  $('ex-project-modal').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeModal(); });
  $<HTMLFormElement>('ex-project-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const title = $<HTMLInputElement>('ex-input-project-title').value.trim();
    if (!uid || !title) return;
    const u = uid;
    const editing = editingProjectId;
    const submit = $<HTMLButtonElement>('ex-project-save');
    submit.disabled = true;
    void lock('project', async () => {
      if (editing) await renameExecProject(u, editing, title);
      else expanded.add(await createExecProject(u, title, projects.length));
      renderProjects();
      closeModal();
      showToast('保存しました');
    }).finally(() => { submit.disabled = false; });
  });

  $('ex-timer').textContent = fmt(remaining);
  $('ex-timer-start').addEventListener('click', startTimer);
  $('ex-timer-pause').addEventListener('click', pauseTimer);
  $('ex-timer-reset').addEventListener('click', () => {
    pauseTimer();
    remaining = FOCUS_SEC;
    $('ex-timer').textContent = fmt(remaining);
  });

  // Tsugite からの引っ越し
  const importText = $<HTMLTextAreaElement>('ex-import-text');
  $<HTMLInputElement>('ex-import-file').addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { showToast('ファイルが大きすぎます'); return; }
    importText.value = await file.text();
    showToast('ファイルを読み込みました。「取り込む」を押してください');
  });
  $('ex-import-btn').addEventListener('click', () => {
    if (!uid) return;
    const u = uid;
    let data: ReturnType<typeof parseTsugiteExport>;
    try {
      data = parseTsugiteExport(importText.value.trim());
    } catch (err) {
      showToast((err as Error).message);
      return;
    }
    const btn = $<HTMLButtonElement>('ex-import-btn');
    btn.disabled = true;
    void lock('import', async () => {
      const r = await importTsugite(u, data, projects);
      importText.value = '';
      $<HTMLInputElement>('ex-import-file').value = '';
      track('exec_import', { projects: r.projects, tasks: r.tasks });
      showToast(r.projects === 0 && r.skipped > 0
        ? 'このデータはすでに取り込み済みです'
        : `プロジェクト${r.projects}件・タスク${r.tasks}件を取り込みました${r.skipped ? `（取り込み済み${r.skipped}件は省略）` : ''}`);
    }, '取り込みに失敗しました。通信環境を確認してください').finally(() => { btn.disabled = false; });
  });

  // 1分ごとに「放置」表示と連続日数を最新にする
  window.setInterval(() => { if (uid && !$('view-exec').classList.contains('hidden')) renderExec(); }, 60000);
}

export function setExecUser(nextUid: string | null, onError: (e: Error) => void): void {
  unsubs.forEach((f) => f());
  unsubs = [];
  uid = nextUid;
  projects = [];
  tasks = [];
  expanded.clear();
  skipIndex = 0;
  pauseTimer();
  if (!nextUid) return;
  unsubs.push(
    subscribeExecProjects(nextUid, (list) => { projects = list; renderExec(); }, onError),
    subscribeExecTasks(nextUid, (list) => { tasks = list; renderExec(); }, onError),
  );
}

/** 解決シート⑤の行動を「実行」に送る（同じシートから送るとタスクを足していく） */
export async function sendFromSheet(problemId: string, title: string, actions: { text: string; done: boolean }[]): Promise<number | null> {
  if (!uid) return null;
  const u = uid;
  let added: number | null = null;
  await lock('send', async () => {
    const r = await sendActionsToExec(u, problemId, title, actions, projects, tasks);
    expanded.add(r.projectId);
    renderProjects();
    added = r.added;
    track('exec_send_from_sheet', { added: r.added });
  }, '実行タブに送れませんでした。通信環境を確認してください');
  return added;
}

/** そのシートからすでに送ったプロジェクトがあるか */
export function hasSentProject(problemId: string): boolean {
  return projects.some((p) => p.sourceProblemId === problemId);
}
