// Projetos salvos no aparelho, como no CapCut: o edit fica no IndexedDB e os vídeos numa pasta privada do
// navegador (OPFS) ou, onde ela não dá pra gravar, também no IndexedDB. Nada sobe pra servidor.
import { useStore, uid } from './store';
import type { AudioSource, Clip, Recipe, Scene } from './types';
import type { Person } from './analysis/faces';

export type ProjectMeta = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  thumb: string;
  duration: number;
  cuts: number;
};

type StoredClip = Omit<Clip, 'url'>;
type ProjectData = {
  recipe: Recipe;
  scenes: Scene[];
  clips: StoredClip[];
  reference?: { name: string; duration: number };
  audio: { kind: 'none' } | { kind: 'reference' } | { kind: 'file'; name: string };
  brief: string;
  people: Person[];
};
type ProjectRecord = ProjectMeta & { data: ProjectData };

/* ---------- arquivos de vídeo: lembra qual arquivo está por trás de cada endereço blob: ---------- */
const blobs = new Map<string, Blob>();
export function keepFile(url: string, file: Blob) { blobs.set(url, file); }
/** O arquivo por trás de um endereço blob: (pra ler os quadros direto do arquivo no export). */
export async function fileOf(url: string): Promise<Blob> { return blobs.get(url) ?? (await (await fetch(url)).blob()); }

/* ---------- IndexedDB, sem biblioteca ---------- */
let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open('edyx', 1);
        req.onupgradeneeded = () => {
          req.result.createObjectStore('projects', { keyPath: 'id' });
          req.result.createObjectStore('files');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (e) { reject(e); }
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}
async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/* ---------- arquivos: OPFS quando dá, senão IndexedDB ---------- */
async function opfsDir(projectId: string, create: boolean): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (!navigator.storage?.getDirectory) return null;
    const root = await navigator.storage.getDirectory();
    const edyx = await root.getDirectoryHandle('edyx', { create: true });
    return await edyx.getDirectoryHandle(projectId, { create });
  } catch { return null; }
}
const canWriteOpfs = () => typeof FileSystemFileHandle !== 'undefined' && 'createWritable' in FileSystemFileHandle.prototype;

async function writeFile(projectId: string, key: string, blob: Blob) {
  if (canWriteOpfs()) {
    const dir = await opfsDir(projectId, true);
    if (dir) {
      const fh = await dir.getFileHandle(key, { create: true });
      const w = await (fh as any).createWritable();
      await w.write(blob);
      await w.close();
      return;
    }
  }
  await tx('files', 'readwrite', (s) => s.put(blob, `${projectId}/${key}`));
}
async function readFile(projectId: string, key: string): Promise<Blob | undefined> {
  const dir = await opfsDir(projectId, false);
  if (dir) {
    try { return await (await dir.getFileHandle(key)).getFile(); } catch { /* não está aqui, tenta no IndexedDB */ }
  }
  try { return (await tx<Blob | undefined>('files', 'readonly', (s) => s.get(`${projectId}/${key}`))) ?? undefined; } catch { return undefined; }
}
async function removeFiles(projectId: string) {
  try {
    const root = await navigator.storage?.getDirectory?.();
    const edyx = root && await root.getDirectoryHandle('edyx', { create: true });
    await edyx?.removeEntry(projectId, { recursive: true });
  } catch { /* não tinha pasta */ }
  try {
    await tx('files', 'readwrite', (s) => s.delete(IDBKeyRange.bound(`${projectId}/`, `${projectId}/￿`)));
  } catch { /* nada */ }
}

/* ---------- lista, salvar, abrir, apagar ---------- */
export async function storageOk(): Promise<boolean> {
  try { await db(); return true; } catch { return false; }
}

export async function listProjects(): Promise<ProjectMeta[]> {
  const all = await tx<ProjectRecord[]>('projects', 'readonly', (s) => s.getAll());
  return all.map(({ data: _d, ...meta }) => meta).sort((a, b) => b.updatedAt - a.updatedAt);
}

const savedFiles = new Map<string, Set<string>>(); // projeto → arquivos já gravados

function fileKeyOfAudio(a: AudioSource) { return a.kind === 'file' ? 'audio' : ''; }

/** Grava o projeto aberto agora (e os vídeos que ainda não foram gravados). */
export async function saveCurrent(): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId || (st.screen !== 'editor' && st.screen !== 'review')) return;
  const id = st.projectId;
  const done = savedFiles.get(id) ?? new Set<string>();
  savedFiles.set(id, done);
  // vídeos e música: uma vez só por projeto
  const pending: [string, string][] = st.clips.map((c) => [c.id, c.url]);
  if (st.reference) pending.push(['reference', st.reference.url]);
  if (st.audio.kind === 'file') pending.push([fileKeyOfAudio(st.audio), st.audio.url]);
  for (const [key, url] of pending) {
    if (done.has(key)) continue;
    const blob = blobs.get(url);
    if (!blob) continue;
    await writeFile(id, key, blob);
    done.add(key);
  }
  const first = st.recipe.slots[0];
  const thumb = st.scenes.find((s) => s.id === first?.sceneId)?.thumb ?? st.clips[0]?.thumb ?? '';
  const old = await tx<ProjectRecord | undefined>('projects', 'readonly', (s) => s.get(id)).catch(() => undefined);
  const rec: ProjectRecord = {
    id,
    name: st.projectName || old?.name || 'Edit sem nome',
    createdAt: old?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
    thumb,
    duration: st.recipe.slots.length ? st.recipe.slots[st.recipe.slots.length - 1].end : 0,
    cuts: st.recipe.slots.length,
    data: {
      recipe: st.recipe,
      scenes: st.scenes,
      clips: st.clips.map(({ url: _u, ...c }) => c),
      reference: st.reference ? { name: st.reference.name, duration: st.reference.duration } : undefined,
      audio: st.audio.kind === 'file' ? { kind: 'file', name: st.audio.name } : st.audio,
      brief: st.brief,
      people: st.people,
    },
  };
  await tx('projects', 'readwrite', (s) => s.put(rec));
}

/** Começa um projeto novo pro edit que acabou de ser montado. */
export function startProject(name: string) {
  useStore.setState({ projectId: uid(), projectName: name });
  void persistStorage();
  return saveSoon(0);
}

/** Pede ao navegador pra não apagar os projetos quando faltar espaço. */
async function persistStorage() { try { await navigator.storage?.persist?.(); } catch { /* ok */ } }

let timer = 0;
let saving: Promise<void> = Promise.resolve();
export function saveSoon(delay = 1200): Promise<void> {
  clearTimeout(timer);
  return new Promise((resolve) => {
    timer = window.setTimeout(() => {
      saving = saving.then(saveCurrent).catch((e) => console.warn('Edyx: não salvou o projeto', e));
      saving.then(resolve);
    }, delay);
  });
}

/** Salva já (ao sair do editor). */
export async function flushSave() { clearTimeout(timer); saving = saving.then(saveCurrent).catch(() => {}); await saving; }

export async function openProject(id: string): Promise<string[]> {
  const rec = await tx<ProjectRecord | undefined>('projects', 'readonly', (s) => s.get(id));
  if (!rec) throw new Error('Projeto não encontrado.');
  const missing: string[] = [];
  const urlOf = async (key: string, name: string) => {
    const b = await readFile(id, key);
    if (!b) { missing.push(name); return ''; }
    const url = URL.createObjectURL(b);
    keepFile(url, b);
    return url;
  };
  const clips: Clip[] = [];
  for (const c of rec.data.clips) {
    const url = await urlOf(c.id, c.name);
    if (url) clips.push({ ...c, url });
  }
  const refUrl = rec.data.reference ? await urlOf('reference', rec.data.reference.name) : '';
  let audio: AudioSource = { kind: 'none' };
  if (rec.data.audio.kind === 'reference' && refUrl) audio = { kind: 'reference' };
  if (rec.data.audio.kind === 'file') { const u = await urlOf('audio', rec.data.audio.name); if (u) audio = { kind: 'file', url: u, name: rec.data.audio.name }; }
  savedFiles.set(id, new Set([...clips.map((c) => c.id), ...(refUrl ? ['reference'] : []), ...(audio.kind === 'file' ? ['audio'] : [])]));
  const st = useStore.getState();
  st.reset();
  useStore.setState({
    projectId: id,
    projectName: rec.name,
    clips,
    scenes: rec.data.scenes.filter((s) => clips.some((c) => c.id === s.clipId)),
    reference: rec.data.reference && refUrl ? { ...rec.data.reference, url: refUrl } : undefined,
    audio,
    brief: rec.data.brief,
    people: rec.data.people ?? [],
    notice: missing.length ? [`Não achei salvos: ${missing.join(', ')}. Adicione esses vídeos de novo na aba Cenas.`] : [],
  });
  st.setRecipe(rec.data.recipe);
  st.setTime(0);
  st.setScreen('editor'); // como o CapCut: o projeto abre no editor
  return missing;
}

export async function renameProject(id: string, name: string) {
  const rec = await tx<ProjectRecord | undefined>('projects', 'readonly', (s) => s.get(id));
  if (!rec) return;
  await tx('projects', 'readwrite', (s) => s.put({ ...rec, name }));
  if (useStore.getState().projectId === id) useStore.setState({ projectName: name });
}

export async function deleteProject(id: string) {
  await tx('projects', 'readwrite', (s) => s.delete(id));
  savedFiles.delete(id);
  await removeFiles(id);
}

export async function duplicateProject(id: string) {
  const rec = await tx<ProjectRecord | undefined>('projects', 'readonly', (s) => s.get(id));
  if (!rec) return;
  const nid = uid();
  const keys = [...rec.data.clips.map((c) => c.id), 'reference', 'audio'];
  for (const k of keys) { const b = await readFile(id, k); if (b) await writeFile(nid, k, b); }
  await tx('projects', 'readwrite', (s) => s.put({ ...rec, id: nid, name: `${rec.name} (cópia)`, createdAt: Date.now(), updatedAt: Date.now() }));
}

/** Espaço usado no aparelho (pra mostrar na tela de projetos). */
export async function usage(): Promise<string> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (!e?.usage) return '';
    return `${(e.usage / 1e9).toFixed(e.usage > 1e9 ? 1 : 2)} GB usados no aparelho`;
  } catch { return ''; }
}

/** Salva sozinho: qualquer mudança no edit aberto grava em seguida. */
export function startAutosave() {
  useStore.subscribe((s, p) => {
    if ((s.screen !== 'editor' && s.screen !== 'review') || !s.projectId) return;
    if (s.recipe !== p.recipe || s.scenes !== p.scenes || s.clips !== p.clips || s.audio !== p.audio || s.brief !== p.brief || s.people !== p.people || s.projectName !== p.projectName) {
      void saveSoon();
    }
  });
}
