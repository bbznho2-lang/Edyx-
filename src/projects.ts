// Projetos salvos no aparelho, como no CapCut: o edit fica no IndexedDB e os vídeos numa pasta privada do
// navegador (OPFS) ou, onde ela não dá pra gravar, também no IndexedDB. Nada sobe pra servidor.
import { useStore, uid } from './store';
import type { AudioSource, Clip, Layer, Recipe, Scene } from './types';
import type { Person } from './analysis/faces';
import { cloudDelete, cloudGet, cloudList, cloudSave, currentAccount } from './account';

export type ProjectMeta = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  thumb: string;
  duration: number;
  cuts: number;
  /** na conta: 'synced' = aqui e na conta; 'only' = só na conta (abre e pede os vídeos) */
  cloud?: 'synced' | 'only';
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
  /** vídeo/música do projeto → arquivo guardado UMA vez pra todos os projetos (assinatura do conteúdo) */
  files?: Record<string, string>;
  /** cenas e elenco gravados à parte (`<id>/__scenes` no store 'files'): só mudam na análise, e eram 6,6 MB
   *  copiados a cada mudança do edit. Aqui ficam vazios. */
  split?: boolean;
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
/* ---------- arquivos compartilhados entre projetos ----------
 * Antes cada projeto guardava a sua cópia do vídeo (395 MB num episódio em 2560): poucos projetos com o mesmo vídeo
 * enchiam o espaço do navegador e ele apagava TUDO do Edyx de uma vez. Agora o mesmo arquivo é guardado uma vez só
 * (pasta edyx/shared, nome = tamanho + resumo do começo e do fim) e cada projeto só aponta pra ele. */
async function sigOf(blob: Blob): Promise<string> {
  const MB = 1 << 20;
  const head = await blob.slice(0, MB).arrayBuffer();
  const tail = await blob.slice(Math.max(0, blob.size - MB)).arrayBuffer();
  const all = new Uint8Array(head.byteLength + tail.byteLength);
  all.set(new Uint8Array(head), 0); all.set(new Uint8Array(tail), head.byteLength);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  return `${blob.size}-${[...h.slice(0, 10)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
async function readShared(sig: string): Promise<Blob | undefined> {
  const dir = await opfsDir('shared', false);
  if (dir) { try { return await (await dir.getFileHandle(sig)).getFile(); } catch { /* tenta no IndexedDB */ } }
  try { return (await tx<Blob | undefined>('files', 'readonly', (s) => s.get(`shared/${sig}`))) ?? undefined; } catch { return undefined; }
}
async function writeShared(sig: string, blob: Blob) {
  const have = await readShared(sig);
  if (have && have.size === blob.size) return; // já guardado (outro projeto com o mesmo vídeo)
  await writeFile('shared', sig, blob);
}
export const readSharedFile = (key: string) => readShared(key);
export const writeSharedFile = (key: string, blob: Blob) => writeShared(key, blob);
export const sigOfFile = (blob: Blob) => sigOf(blob);
async function removeShared(sig: string) {
  const dir = await opfsDir('shared', false);
  try { await dir?.removeEntry(sig); } catch { /* não estava */ }
  try { await tx('files', 'readwrite', (s) => s.delete(`shared/${sig}`)); } catch { /* nada */ }
}
async function removeOwn(projectId: string, key: string) {
  const dir = await opfsDir(projectId, false);
  try { await dir?.removeEntry(key); } catch { /* não tinha */ }
  try { await tx('files', 'readwrite', (s) => s.delete(`${projectId}/${key}`)); } catch { /* nada */ }
}
/** Apaga os arquivos que nenhum projeto usa mais. */
async function sweepShared() {
  const all = await tx<ProjectRecord[]>('projects', 'readonly', (s) => s.getAll()).catch(() => [] as ProjectRecord[]);
  const used = new Set(all.flatMap((r) => Object.values(r.data.files ?? {})));
  // cópia leve pra editar (proxy) vale enquanto o vídeo dela é usado
  const isUsed = (name: string) => used.has(name) || used.has(name.replace(/\.p\d+$/, ''));
  const dir = await opfsDir('shared', false);
  if (dir) for await (const name of (dir as any).keys()) if (!isUsed(name)) await removeShared(name);
  const keys = await tx<IDBValidKey[]>('files', 'readonly', (s) => s.getAllKeys(IDBKeyRange.bound('shared/', 'shared/\uffff'))).catch(() => [] as IDBValidKey[]);
  for (const k of keys) { const sig = String(k).slice(7); if (!isUsed(sig)) await removeShared(sig); }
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
  const local: ProjectMeta[] = all.map(({ data: _d, ...meta }) => meta);
  if (currentAccount()) {
    try {
      const cloud = await cloudList();
      const inCloud = new Set(cloud.map((p) => p.id));
      for (const m of local) if (inCloud.has(m.id)) m.cloud = 'synced';
      // projeto só do aparelho: sobe pra conta (é o que evita perder quando o navegador apaga)
      for (const r of all) if (!inCloud.has(r.id)) void cloudSave(r).catch(() => {});
      for (const p of cloud) if (!local.some((m) => m.id === p.id)) local.push({ ...p, cloud: 'only' });
    } catch (e) { console.warn('[edyx] conta: lista não veio', e); }
  }
  return local.sort((a, b) => b.updatedAt - a.updatedAt);
}

const savedFiles = new Map<string, Set<string>>(); // projeto → arquivos já gravados

function fileKeyOfAudio(a: AudioSource) { return a.kind === 'file' ? 'audio' : ''; }

/** Grava o projeto aberto agora (e os vídeos que ainda não foram gravados). */
/** O que já foi gravado de cada projeto (pra não ler o registro inteiro nem regravar as cenas a cada mudança). */
const savedMeta = new Map<string, { createdAt: number; name: string; files: Record<string, string> }>();
const savedScenes = new Map<string, { scenes: Scene[]; people: Person[] }>();
const scenesKey = (id: string) => `${id}/__scenes`;
async function readScenes(id: string): Promise<{ scenes: Scene[]; people: Person[] } | undefined> {
  try { return (await tx<{ scenes: Scene[]; people: Person[] } | undefined>('files', 'readonly', (s) => s.get(scenesKey(id)))) ?? undefined; } catch { return undefined; }
}

export async function saveCurrent(): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId || (st.screen !== 'editor' && st.screen !== 'review')) return;
  const id = st.projectId;
  const done = savedFiles.get(id) ?? new Set<string>();
  savedFiles.set(id, done);
  let meta = savedMeta.get(id);
  if (!meta) {
    const o = await tx<ProjectRecord | undefined>('projects', 'readonly', (s) => s.get(id)).catch(() => undefined);
    meta = { createdAt: o?.createdAt ?? Date.now(), name: o?.name ?? '', files: o?.data.files ?? {} };
    savedMeta.set(id, meta);
  }
  const old = { name: meta.name, createdAt: meta.createdAt, data: { files: meta.files } };
  // vídeos e música: a assinatura de cada um (o arquivo em si é gravado depois do projeto)
  const pending: [string, string][] = st.clips.map((c) => [c.id, c.url]);
  if (st.reference) pending.push(['reference', st.reference.url]);
  if (st.audio.kind === 'file') pending.push([fileKeyOfAudio(st.audio), st.audio.url]);
  for (const L of st.recipe.layers ?? []) pending.push([`layer:${L.id}`, L.url]);
  const files: Record<string, string> = { ...(old?.data.files ?? {}) };
  const toWrite: [string, Blob][] = [];
  for (const [key, url] of pending) {
    const blob = blobs.get(url);
    if (!blob) continue;
    // sem assinatura ainda (projeto novo ou do jeito antigo, com cópia própria): calcula e grava no compartilhado
    if (!files[key]) { files[key] = await sigOf(blob); toWrite.push([key, blob]); }
    else if (!done.has(key)) toWrite.push([key, blob]);
  }
  const first = st.recipe.slots[0];
  const thumb = st.scenes.find((s) => s.id === first?.sceneId)?.thumb ?? st.clips[0]?.thumb ?? '';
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
      scenes: [],
      clips: st.clips.map(({ url: _u, ...c }) => c),
      reference: st.reference ? { name: st.reference.name, duration: st.reference.duration } : undefined,
      audio: st.audio.kind === 'file' ? { kind: 'file', name: st.audio.name } : st.audio,
      brief: st.brief,
      people: [],
      files,
      split: true,
    },
  };
  // cenas e elenco só quando mudam (antes iam junto em toda mudança do edit)
  const ss = savedScenes.get(id);
  if (!ss || ss.scenes !== st.scenes || ss.people !== st.people) {
    await tx('files', 'readwrite', (s) => s.put({ scenes: st.scenes, people: st.people }, scenesKey(id)));
    savedScenes.set(id, { scenes: st.scenes, people: st.people });
  }
  // o projeto entra na lista na hora (antes só depois de copiar o vídeo inteiro: saiu antes disso, sumia)
  await tx('projects', 'readwrite', (s) => s.put(rec));
  savedMeta.set(id, { createdAt: rec.createdAt, name: rec.name, files });
  cloudSoon({ ...rec, data: { ...rec.data, scenes: st.scenes, people: st.people, split: false } });
  for (const [key, blob] of toWrite) {
    try {
      await writeShared(files[key], blob);
      done.add(key);
      // a cópia antiga só deste projeto (jeito anterior) não precisa mais
      await removeOwn(id, key);
    } catch (e) {
      console.warn('Edyx: vídeo não guardado', e);
      const name = key === 'reference' ? 'o edit de referência' : st.clips.find((c) => c.id === key)?.name ?? 'um vídeo';
      st.setNotice([...st.notice.filter((n) => !n.startsWith('Sem espaço')), `Sem espaço no aparelho pra guardar ${name}. O edit ficou salvo; ao abrir de novo, adicione esse vídeo outra vez (ou apague projetos antigos).`]);
      break;
    }
  }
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

/** Manda o projeto pra conta alguns segundos depois da última mudança (o edit pode ter alguns MB). */
let cloudTimer = 0;
function cloudSoon(rec: ProjectRecord) {
  if (!currentAccount()) return;
  clearTimeout(cloudTimer);
  cloudTimer = window.setTimeout(() => { void cloudSave(rec).catch((e) => console.warn('[edyx] conta: projeto não subiu', e)); }, 4000);
}

export async function openProject(id: string): Promise<string[]> {
  let rec = await tx<ProjectRecord | undefined>('projects', 'readonly', (s) => s.get(id));
  // só na conta (outro aparelho, ou o navegador apagou): traz o edit; os vídeos a pessoa adiciona de novo
  if (!rec && currentAccount()) {
    const row = await cloudGet(id);
    if (row) {
      rec = { id: row.id, name: row.name, thumb: row.thumb ?? '', duration: row.duration, cuts: row.cuts, createdAt: Date.parse(row.created_at), updatedAt: Date.parse(row.updated_at), data: row.data };
      await tx('projects', 'readwrite', (s) => s.put(rec));
    }
  }
  if (!rec) throw new Error('Projeto não encontrado.');
  if (rec.data.split) { const sp = await readScenes(id); rec.data.scenes = sp?.scenes ?? []; rec.data.people = sp?.people ?? []; }
  const missing: string[] = [];
  const missingKeys: { key: string; name: string; sig?: string }[] = [];
  const urlOf = async (key: string, name: string) => {
    const sig = rec.data.files?.[key];
    const b = (sig ? await readShared(sig) : undefined) ?? await readFile(id, key);
    if (!b) { missing.push(name); missingKeys.push({ key, name, sig }); return ''; }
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
  // sobreposições: cada uma com o próprio arquivo (a que faltar sai do edit e entra no aviso)
  const layers: Layer[] = [];
  for (const L of rec.data.recipe.layers ?? []) { const u = await urlOf(`layer:${L.id}`, L.name); if (u) layers.push({ ...L, url: u }); }
  if (rec.data.recipe.layers) rec.data.recipe = { ...rec.data.recipe, layers };
  savedFiles.set(id, new Set([...clips.map((c) => c.id), ...(refUrl ? ['reference'] : []), ...(audio.kind === 'file' ? ['audio'] : []), ...layers.map((L) => `layer:${L.id}`)]));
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
    missingVideos: missingKeys,
    notice: missing.length ? [`Faltam neste aparelho: ${missing.join(', ')}. Toque em "Reconectar vídeos" e escolha os mesmos arquivos.`] : [],
  });
  st.setRecipe(rec.data.recipe);
  st.setTime(0);
  { const now = useStore.getState(); if (rec.data.split) savedScenes.set(id, { scenes: now.scenes, people: now.people }); savedMeta.set(id, { createdAt: rec.createdAt, name: rec.name, files: rec.data.files ?? {} }); if (!rec.data.split) void saveSoon(0); }
  st.setScreen('editor'); // como o CapCut: o projeto abre no editor
  return missing;
}

export async function renameProject(id: string, name: string) {
  const rec = await tx<ProjectRecord | undefined>('projects', 'readonly', (s) => s.get(id));
  if (!rec) return;
  await tx('projects', 'readwrite', (s) => s.put({ ...rec, name }));
  if (currentAccount()) void cloudSave({ ...rec, name, updatedAt: Date.now() }).catch(() => {});
  if (useStore.getState().projectId === id) useStore.setState({ projectName: name });
}

export async function deleteProject(id: string) {
  await tx('projects', 'readwrite', (s) => s.delete(id));
  await cloudDelete(id).catch(() => {});
  savedFiles.delete(id); savedMeta.delete(id); savedScenes.delete(id);
  await removeFiles(id);
  await sweepShared();
}

export async function duplicateProject(id: string) {
  const rec = await tx<ProjectRecord | undefined>('projects', 'readonly', (s) => s.get(id));
  if (!rec) return;
  const nid = uid();
  // projeto novo já aponta pros arquivos compartilhados; o antigo (cópia por projeto) é copiado como antes
  if (!rec.data.files) {
    const keys = [...rec.data.clips.map((c) => c.id), 'reference', 'audio'];
    for (const k of keys) { const b = await readFile(id, k); if (b) await writeFile(nid, k, b); }
  }
  if (rec.data.split) { const sp = await readScenes(id); if (sp) await tx('files', 'readwrite', (s) => s.put(sp, scenesKey(nid))); }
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

/**
 * O navegador pode apagar os projetos? Pede pra guardar de vez (persist); se ele não deixa e o espaço é pequeno
 * (janela anônima, navegador embutido em outro app: guardam só até fechar), avisa na tela de projetos.
 */
export async function storageRisk(): Promise<boolean> {
  try {
    if (await navigator.storage?.persisted?.()) return false;
    if (await navigator.storage?.persist?.()) return false;
    const e = await navigator.storage?.estimate?.();
    return !!e?.quota && e.quota < 8e9;
  } catch { return false; }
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

/**
 * Textos do edit num projeto novo com tela preta (mesmo tempo e a mesma música): exportado, vira um vídeo só de
 * letra pra usar como overlay em outro editor (modo de mistura "tela"/screen) ou pra montar outro edit em cima.
 */
export async function textsToBlackProject(): Promise<boolean> {
  const st = useStore.getState();
  const r = st.recipe;
  if (!r.texts?.length) return false;
  await flushSave();
  const end = r.slots.length ? r.slots[r.slots.length - 1].end : Math.max(...r.texts.map((t) => t.end));
  const black = { id: uid(), start: 0, end, clipOffset: 0, effect: 'none' as const, intensity: 1, speed: 1, transitionOut: 'cut' as const, flat: '#000000', manual: true };
  useStore.setState({
    recipe: { ...r, slots: [black], overlays: [], textDrafts: [], texts: r.texts.map((t) => ({ ...t, review: undefined })) },
    clips: [], scenes: [], people: [], past: [], future: [],
    selectedSlotId: undefined, selectedOverlayId: undefined, selectedTextId: undefined, time: 0, playing: false,
  });
  await startProject(`${st.projectName || 'Edit'} · letras`);
  return true;
}

/**
 * Vídeos que faltam no aparelho (projeto que veio da conta ou que o navegador apagou): a pessoa escolhe os arquivos,
 * o Edyx reconhece cada um pelo conteúdo (mesma assinatura do salvo) e abre o projeto de novo já com eles.
 * Devolve quantos foram reconhecidos.
 */
export async function relinkVideos(files: File[]): Promise<number> {
  const st = useStore.getState();
  const id = st.projectId;
  const want = st.missingVideos ?? [];
  if (!id || !want.length) return 0;
  let n = 0;
  for (const f of files) {
    const sig = await sigOf(f);
    const hit = want.find((w) => w.sig === sig);
    if (!hit) continue;
    await writeShared(sig, f);
    n++;
  }
  if (n) await openProject(id);
  return n;
}
