// 「実行」タブのデータ（旧アプリ Tsugite を統合したもの）
// users/{uid}/projects と users/{uid}/tasks に保存する。日時は他のデータと同じくミリ秒の数値。
import {
  collection, doc, onSnapshot, addDoc, updateDoc, writeBatch,
} from 'firebase/firestore';
import { db } from './firebase';

export interface ExecProject {
  id: string;
  title: string;
  order: number;
  archived: boolean;
  /** 解決シートの⑤から送った場合のシートID */
  sourceProblemId: string;
  /** Tsugiteから引っ越したときの元のID（二重取り込み防止） */
  importedFrom: string;
  createdAt: number;
  updatedAt: number;
}

export interface ExecTask {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  completed: boolean;
  completedAt: number | null;
  order: number;
  createdAt: number;
  updatedAt: number;
}

export const INBOX_TITLE = 'Inbox（未整理）';
export const MAX_TITLE = 60;

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const msOrNull = (v: unknown): number | null => (typeof v === 'number' && v > 0 ? v : null);

const projectsCol = (uid: string) => collection(db, 'users', uid, 'projects');
const tasksCol = (uid: string) => collection(db, 'users', uid, 'tasks');

export function subscribeExecProjects(uid: string, onData: (list: ExecProject[]) => void, onError: (e: Error) => void): () => void {
  return onSnapshot(projectsCol(uid), (snap) => {
    const list: ExecProject[] = [];
    snap.forEach((d) => {
      const x = d.data();
      if (typeof x.title !== 'string') return;
      const createdAt = num(x.createdAt, Date.now());
      list.push({
        id: d.id,
        title: str(x.title, MAX_TITLE),
        order: num(x.order),
        archived: x.archived === true,
        sourceProblemId: str(x.sourceProblemId, 40),
        importedFrom: str(x.importedFrom, 80),
        createdAt,
        updatedAt: num(x.updatedAt, createdAt),
      });
    });
    list.sort((a, b) => a.createdAt - b.createdAt);
    onData(list);
  }, onError);
}

export function subscribeExecTasks(uid: string, onData: (list: ExecTask[]) => void, onError: (e: Error) => void): () => void {
  return onSnapshot(tasksCol(uid), (snap) => {
    const list: ExecTask[] = [];
    snap.forEach((d) => {
      const x = d.data();
      if (typeof x.title !== 'string' || typeof x.projectId !== 'string') return;
      const createdAt = num(x.createdAt, Date.now());
      list.push({
        id: d.id,
        projectId: x.projectId,
        parentId: typeof x.parentId === 'string' ? x.parentId : null,
        title: str(x.title, MAX_TITLE),
        completed: x.completed === true,
        completedAt: msOrNull(x.completedAt),
        order: num(x.order),
        createdAt,
        updatedAt: num(x.updatedAt, createdAt),
      });
    });
    list.sort((a, b) => a.createdAt - b.createdAt);
    onData(list);
  }, onError);
}

export async function createExecProject(uid: string, title: string, order: number, sourceProblemId = ''): Promise<string> {
  const now = Date.now();
  const ref = await addDoc(projectsCol(uid), {
    title: title.slice(0, MAX_TITLE), order, archived: false, sourceProblemId, importedFrom: '', createdAt: now, updatedAt: now,
  });
  return ref.id;
}

export function renameExecProject(uid: string, id: string, title: string): Promise<void> {
  return updateDoc(doc(db, 'users', uid, 'projects', id), { title: title.slice(0, MAX_TITLE), updatedAt: Date.now() });
}

export function archiveExecProject(uid: string, id: string, archived: boolean): Promise<void> {
  return updateDoc(doc(db, 'users', uid, 'projects', id), { archived, updatedAt: Date.now() });
}

export async function createExecTask(uid: string, projectId: string, parentId: string | null, title: string, order: number): Promise<string> {
  const now = Date.now();
  const ref = await addDoc(tasksCol(uid), {
    projectId, parentId, title: title.slice(0, MAX_TITLE), completed: false, completedAt: null, order, createdAt: now, updatedAt: now,
  });
  return ref.id;
}

export function setExecTaskCompleted(uid: string, id: string, completed: boolean): Promise<void> {
  const now = Date.now();
  return updateDoc(doc(db, 'users', uid, 'tasks', id), { completed, completedAt: completed ? now : null, updatedAt: now });
}

/** 書き込みを500件ずつに分けてまとめて実行する */
async function commitInChunks(ops: ((b: ReturnType<typeof writeBatch>) => void)[]): Promise<void> {
  for (let i = 0; i < ops.length; i += 450) {
    const batch = writeBatch(db);
    ops.slice(i, i + 450).forEach((op) => op(batch));
    await batch.commit();
  }
}

export async function deleteExecProjectWithTasks(uid: string, projectId: string, tasks: ExecTask[]): Promise<void> {
  const ops = tasks.filter((t) => t.projectId === projectId)
    .map((t) => (b: ReturnType<typeof writeBatch>) => b.delete(doc(db, 'users', uid, 'tasks', t.id)));
  ops.push((b) => b.delete(doc(db, 'users', uid, 'projects', projectId)));
  await commitInChunks(ops);
}

export async function deleteExecTaskWithDescendants(uid: string, taskId: string, tasks: ExecTask[]): Promise<void> {
  const ids: string[] = [];
  const collect = (id: string): void => {
    ids.push(id);
    tasks.filter((t) => t.parentId === id).forEach((c) => collect(c.id));
  };
  collect(taskId);
  await commitInChunks(ids.map((id) => (b) => b.delete(doc(db, 'users', uid, 'tasks', id))));
}

// ============================================================
// 次の一手・推進力（Tsugite と同じ考え方）
// ============================================================
const STALLED_MS = 5 * 24 * 60 * 60 * 1000;

export interface NextCandidate {
  task: ExecTask;
  project: ExecProject;
  breadcrumb: string[];
  isStalled: boolean;
}

function isActionable(task: ExecTask, all: ExecTask[]): boolean {
  if (task.completed) return false;
  return all.filter((t) => t.parentId === task.id).every((c) => c.completed);
}

export function isStalled(task: ExecTask, all: ExecTask[]): boolean {
  return isActionable(task, all) && Date.now() - task.updatedAt > STALLED_MS;
}

export function nextCandidates(projects: ExecProject[], tasks: ExecTask[]): NextCandidate[] {
  const active = projects.filter((p) => !p.archived);
  const rank = new Map(active.map((p, i) => [p.id, i]));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const crumbs = (t: ExecTask): string[] => {
    const chain: string[] = [];
    let cur = t.parentId ? byId.get(t.parentId) : undefined;
    let guard = 0;
    while (cur && guard++ < 50) {
      chain.unshift(cur.title);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return chain;
  };
  return tasks
    .filter((t) => rank.has(t.projectId) && isActionable(t, tasks))
    .map((task) => ({
      task,
      project: active.find((p) => p.id === task.projectId)!,
      breadcrumb: crumbs(task),
      isStalled: Date.now() - task.updatedAt > STALLED_MS,
    }))
    .sort((a, b) => (rank.get(a.project.id)! - rank.get(b.project.id)!)
      || (a.task.order - b.task.order)
      || (a.task.createdAt - b.task.createdAt));
}

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function streakDays(tasks: ExecTask[]): number {
  const days = new Set(tasks.filter((t) => t.completed && t.completedAt).map((t) => dayKey(t.completedAt!)));
  if (days.size === 0) return 0;
  const cursor = new Date();
  if (!days.has(dayKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
    if (!days.has(dayKey(cursor.getTime()))) return 0;
  }
  let n = 0;
  while (days.has(dayKey(cursor.getTime()))) {
    n += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return n;
}

export function recentCompleted(tasks: ExecTask[], days = 7): number {
  const from = Date.now() - days * 24 * 60 * 60 * 1000;
  return tasks.filter((t) => t.completed && t.completedAt && t.completedAt >= from).length;
}

// ============================================================
// 解決シート⑤の行動を「実行」に送る
// ============================================================
export async function sendActionsToExec(
  uid: string, problemId: string, problemTitle: string, actions: { text: string; done: boolean }[],
  projects: ExecProject[], tasks: ExecTask[],
): Promise<{ projectId: string; added: number }> {
  const project = projects.find((p) => p.sourceProblemId === problemId);
  const projectId = project ? project.id : await createExecProject(uid, problemTitle, projects.length, problemId);
  if (project?.archived) await archiveExecProject(uid, project.id, false);
  const existing = new Set(tasks.filter((t) => t.projectId === projectId && t.parentId === null).map((t) => t.title.trim()));
  const rootCount = tasks.filter((t) => t.projectId === projectId && t.parentId === null).length;
  const toAdd = actions.filter((a) => !a.done && a.text.trim() && !existing.has(a.text.trim().slice(0, MAX_TITLE)));
  const now = Date.now();
  await commitInChunks(toAdd.map((a, i) => (b) => b.set(doc(tasksCol(uid)), {
    projectId, parentId: null, title: a.text.trim().slice(0, MAX_TITLE), completed: false, completedAt: null,
    order: rootCount + i, createdAt: now + i, updatedAt: now + i,
  })));
  return { projectId, added: toAdd.length };
}

// ============================================================
// Tsugite からの引っ越し（Tsugite の「引っ越し用データ」を読み込む）
// ============================================================
interface ImportProject { id: string; title: string; order: number; archived: boolean; createdAt: number; updatedAt: number }
interface ImportTask { id: string; projectId: string; parentId: string | null; title: string; completed: boolean; completedAt: number | null; order: number; createdAt: number; updatedAt: number }

export function parseTsugiteExport(text: string): { projects: ImportProject[]; tasks: ImportTask[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('引っ越し用データの形式が正しくありません');
  }
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (o.app !== 'tsugite' || !Array.isArray(o.projects) || !Array.isArray(o.tasks)) {
    throw new Error('Tsugiteの引っ越し用データではありません');
  }
  const projects = (o.projects as unknown[]).slice(0, 500).map((x) => {
    const p = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    return {
      id: str(p.id, 80), title: str(p.title, MAX_TITLE).trim(), order: num(p.order), archived: p.archived === true,
      createdAt: num(p.createdAt, Date.now()), updatedAt: num(p.updatedAt, num(p.createdAt, Date.now())),
    };
  }).filter((p) => p.id && p.title);
  const ids = new Set(projects.map((p) => p.id));
  const tasks = (o.tasks as unknown[]).slice(0, 5000).map((x) => {
    const t = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    return {
      id: str(t.id, 80), projectId: str(t.projectId, 80), parentId: typeof t.parentId === 'string' ? t.parentId : null,
      title: str(t.title, MAX_TITLE).trim(), completed: t.completed === true, completedAt: msOrNull(t.completedAt),
      order: num(t.order), createdAt: num(t.createdAt, Date.now()), updatedAt: num(t.updatedAt, num(t.createdAt, Date.now())),
    };
  }).filter((t) => t.id && t.title && ids.has(t.projectId));
  return { projects, tasks };
}

/** 取り込み。すでに取り込んだプロジェクト（importedFrom が同じ）は飛ばす */
export async function importTsugite(
  uid: string, data: { projects: ImportProject[]; tasks: ImportTask[] }, existing: ExecProject[],
): Promise<{ projects: number; tasks: number; skipped: number }> {
  const done = new Set(existing.map((p) => p.importedFrom).filter(Boolean));
  const targets = data.projects.filter((p) => !done.has(`tsugite:${p.id}`));
  const projectIdMap = new Map<string, string>();
  const taskIdMap = new Map<string, string>();
  targets.forEach((p) => projectIdMap.set(p.id, doc(projectsCol(uid)).id));
  const tasks = data.tasks.filter((t) => projectIdMap.has(t.projectId));
  tasks.forEach((t) => taskIdMap.set(t.id, doc(tasksCol(uid)).id));

  const ops: ((b: ReturnType<typeof writeBatch>) => void)[] = [];
  targets.forEach((p, i) => ops.push((b) => b.set(doc(db, 'users', uid, 'projects', projectIdMap.get(p.id)!), {
    title: p.title, order: existing.length + i, archived: p.archived, sourceProblemId: '',
    importedFrom: `tsugite:${p.id}`, createdAt: p.createdAt, updatedAt: p.updatedAt,
  })));
  tasks.forEach((t) => ops.push((b) => b.set(doc(db, 'users', uid, 'tasks', taskIdMap.get(t.id)!), {
    projectId: projectIdMap.get(t.projectId)!,
    parentId: t.parentId ? (taskIdMap.get(t.parentId) ?? null) : null,
    title: t.title, completed: t.completed, completedAt: t.completed ? t.completedAt : null,
    order: t.order, createdAt: t.createdAt, updatedAt: t.updatedAt,
  })));
  await commitInChunks(ops);
  return { projects: targets.length, tasks: tasks.length, skipped: data.projects.length - targets.length };
}
