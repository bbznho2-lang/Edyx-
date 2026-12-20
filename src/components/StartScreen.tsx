import { useRef, useState } from 'react';
import { useStore } from '../store';
import { assignScenes, buildRecipe, cutsWithin, detectBeats, detectScenes, readClip, recipeFromBpm, refineCuts, scanFile, scanVideo, type Sample } from '../analysis/analyze';
import { hasAI } from '../ai';
import { readReferenceLocal } from '../analysis/reference';
import { TRANSITIONS } from '../render/fx';
import { readRefOverlays } from '../analysis/refOverlays';
import { readRefCamera } from '../analysis/refCamera';
import { readRefBlur } from '../analysis/refBlur';
import { buildCast, castRule, distribute, keepMainOnly, referenceFeatures, sceneFeatures } from '../analysis/match';
import { alignSlots, overlaysFromSlots } from '../analysis/align';
import { overlayById } from '../render/overlays';
import { referenceFps } from '../analysis/fps';
import { hasAudioTrack } from '../analysis/audio';
import { fixLyricsByEar, hearWords } from '../analysis/hearLyrics';
import { lyricPhrases } from '../lyricsOverlay';
import { applyBrief, readBrief } from '../brief';
import { readTransitions } from '../analysis/transitions';
import { geminiOn } from '../ai';
import { editEnd, findRepeats, framesAt } from '../analysis/analyze';
import { applyRepeats } from '../analysis/match';
import { convertForBrowser } from '../analysis/convert';
import { opensHere } from '../analysis/analyze';
import { readTextsAI } from '../analysis/textAI';
import { readReferenceTexts, type TextRead } from '../analysis/text';
import type { TextItem } from '../types';
import { keepFile, startProject } from '../projects';
import { AiModal, BriefBox } from './Brief';
import { ASPECTS, setRefRatio, type Aspect, type Clip, type Scene, type Slot } from '../types';
import { loadVideo } from '../analysis/analyze';
import { Logo } from './Logo';
import { IconCheck, IconMoon, IconSun, IconUpload } from './Icons';
import { feed } from '../analysis/feed';
import { Analyzing } from './Analyzing';

export function ThemeToggle() {
  const theme = useStore((s) => s.theme);
  const toggle = useStore((s) => s.toggleTheme);
  return (
    <button className="icon-btn" onClick={toggle} title="Tema" aria-label={theme === 'dark' ? 'Mudar para fundo branco' : 'Mudar para fundo preto'}>
      {theme === 'dark' ? <IconSun /> : <IconMoon />}
    </button>
  );
}

function Drop({ multiple, onFiles, children }: { multiple?: boolean; onFiles: (f: File[]) => void; children: React.ReactNode }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={`drop${over ? ' over' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFiles(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('video/'))); }}>
      {children}
      <button className="btn" onClick={() => input.current?.click()}><IconUpload size={18} /> {multiple ? 'Escolher vídeos' : 'Escolher vídeo'}</button>
      <input ref={input} type="file" accept="video/*" multiple={multiple} hidden
        onChange={(e) => { onFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
    </div>
  );
}

/** Nome do projeto: o nome do edit de referência sem a extensão, ou a data. */
function projectName(file?: string) {
  const base = file?.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  if (base && base.length <= 40 && !/^[a-z0-9]{20,}$/i.test(base.replace(/\s/g, ''))) return base;
  return `Edit ${new Date().toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })} ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
}

const mb = (f: File) => `${(f.size / 1e6).toFixed(0)} MB`;

export function AiButton() {
  useStore((s) => s.aiOpen);
  useStore((s) => (s as any).aiReady);
  const on = hasAI();
  return (
    <button className={`btn small ${on ? '' : 'ghost'}`} onClick={() => useStore.getState().setAiOpen(true)} title="IA do Edyx">
      <span className={`dot${on ? ' on' : ''}`} /> IA {on ? 'ligada' : 'desligada'}
    </button>
  );
}

let runId = 0;

/** Porcentagem, tempo e um aviso se a mesma etapa demorar (celular é bem mais lento que computador). */
type TextsGot = TextRead | { error: string };
let textsProgress = 0;

/**
 * Lê os textos escritos na referência (com a IA ligada, a Claude; sem ela ou se falhar, o leitor do aparelho).
 * Começa junto com a análise; null se a descrição pede sem texto.
 */
function readTexts(refUrl: string, cuts: number[], dur: number): Promise<TextsGot> | null {
  if (/sem (texto|legenda|escrita)/i.test(useStore.getState().brief)) return null;
  textsProgress = 0;
  feed.letters(0);
  const step = (p: number) => { textsProgress = p; feed.letters(p); };
  return (async (): Promise<TextsGot> => {
    try {
      if (hasAI()) {
        const ai = await readTextsAI(refUrl, dur, cuts, step).catch(() => null);
        if (ai) return { items: ai, drafts: [], review: 0 } as TextRead;
      }
      // a 1ª passada é ~3/4 do trabalho (depois relê a faixa da letra e confere quadro a quadro)
      return await readReferenceTexts(refUrl, cuts, (d, n) => step((d / n) * 0.75));
    } catch (e: any) {
      return { error: e?.message ?? 'erro' };
    } finally { step(1); }
  })();
}

/** Espera a leitura das letras terminar, mostrando quanto falta. */
async function waitTexts(p: Promise<TextsGot>, onProgress: (p: number) => void): Promise<TextsGot> {
  let done = false;
  const id = setInterval(() => { if (!done) onProgress(textsProgress); }, 500);
  try { return await p; } finally { done = true; clearInterval(id); }
}

/** Letras lidas → textos do edit (sem marca d'água, até o fim do edit, fonte carregada, com o original guardado). */
async function textsForEdit(got: TextRead, endT: number): Promise<{ items: TextItem[]; drafts: TextItem[]; note: string }> {
  // marca d'água do TikTok lida torta ("TKTok", "J TikTok", "oJ 11- Tok") também sai
  const mark = /^\s*@|t[a-z0-9]{0,2}k\s*t[o0]k|\btok\b|tik\s*t|instagram|capcut|reels?\b|youtube|\.aep\b/i;
  const items = got.items.filter((t) => !mark.test(t.content) && t.start < endT - 0.1).map((t) => ({ ...t, end: Math.min(t.end, endT) }));
  // a fonte das letras carrega antes de desenhar (senão o 1º quadro sai na fonte padrão)
  await Promise.all([...new Set(items.map((t) => `${t.style.weight} 40px "${t.style.font}"`))].map((f) => document.fonts?.load(f).catch(() => null)));
  const withOrig = items.map((t) => ({ ...t, orig: { content: t.content, anim: t.anim, start: t.start, end: t.end, style: t.style } }));
  const drafts = got.drafts.filter((t) => !mark.test(t.content));
  const { review } = got;
  const note = items.length
    ? `${items.length} texto(s) copiados da referência, com tempo, posição, tamanho e cor${review ? `. ${review} pra conferir (com !)` : ''}${drafts.length ? `. ${drafts.length} leitura(s) que não pareciam texto do edit ficaram de fora: estão na aba Texto` : ''}.`
    : 'A referência não tem texto escrito (ou as letras são pequenas demais pra ler).';
  return { items: withOrig, drafts, note };
}

/** Mostra na tela de espera a cena (miniatura) de cada corte. */
function showPlaced(slots: Slot[], scenes: Scene[]) {
  const by = new Map(scenes.map((x) => [x.id, x.thumb]));
  feed.place(slots.map((x) => (x.sceneId ? by.get(x.sceneId) ?? null : null)));
}

export function StartScreen() {
  const s = useStore();
  const [ref, setRef] = useState<File>();
  const [sources, setSources] = useState<File[]>([]);
  const [aspect, setAspect] = useState<Aspect>('ref');
  const [error, setError] = useState('');
  const [bpm, setBpm] = useState(120);

  async function create() {
    if (!ref || !sources.length) return;
    // os arquivos das cenas (um vídeo que o navegador não abre é trocado pela cópia convertida)
    const files = [...sources];
    setError('');
    s.reset();
    feed.reset();
    s.setScreen('analyzing');
    const my = ++runId;
    const alive = () => { if (my !== runId) throw new Error('cancelado'); };
    try {
      // 1. a referência: onde corta e onde batem as batidas
      const refUrl = URL.createObjectURL(ref);
      keepFile(refUrl, ref);
      const ai = hasAI();
      // todos os quadros da referência, um por um (cortes exatos); com IA (precisa guardar quadros) ou se o
      // navegador não decodificar assim, lê tocando acelerado
      let read: { samples: Sample[]; duration: number } | null = null;
      let exactRead = false;
      try { read = await scanFile(ref, (p) => s.setProgress('Lendo cada quadro do edit de referência…', p * 0.25)); exactRead = true; } catch { read = null; }
      read ??= await scanVideo(refUrl, (p) => s.setProgress('Lendo os cortes do edit de referência…', p * 0.25), {
        step: 1 / 15,
        // com IA, guarda quadros da referência pra ela ler os efeitos de cada corte
        keep: ai ? () => ({ w: 216, h: 384 }) : undefined,
      });
      // com IA: quadros da referência (4 por segundo) pra ela ler efeitos, overlays e cor de cada corte
      let aiFrames: Sample[] = read.samples.filter((x) => x.frame);
      if (ai && !aiFrames.length) {
        const ts: number[] = [];
        for (let t = 0.12; t < read.duration; t += 0.25) ts.push(+t.toFixed(3));
        try {
          await framesAt(ref, ts, 216, (t, c) => { aiFrames.push({ t, diff: 0, layout: 0, luma: 0, frame: c.toDataURL('image/jpeg', 0.8) } as Sample); });
        } catch { aiFrames = []; }
      }
      const { samples: refSamples } = read;
      let duration = read.duration;
      let tailNote = '';
      alive();
      if (duration > 180) throw new Error('O edit de referência pode ter até 3 minutos.');
      // lida quadro a quadro: os cortes já estão no quadro exato; lida tocando: refina cada corte
      const exact = exactRead ? cutsWithin(refSamples).map((c) => +c.t.toFixed(4))
        : await refineCuts(refUrl, cutsWithin(refSamples), (p) => s.setProgress('Acertando cada corte no quadro exato…', 0.25 + p * 0.05));
      // tela final do TikTok/Reels e assinatura do editor no fim não são edit: saem
      const realEnd = editEnd(refSamples, exact, duration);
      if (realEnd < duration - 0.1) {
        tailNote = (`O fim da referência (${(duration - realEnd).toFixed(1)} s de tela final/assinatura) ficou de fora.`);
        exact.splice(0, exact.length, ...exact.filter((t) => t < realEnd - 0.05));
        duration = realEnd;
      }
      {
        const bounds = [0, ...exact, duration];
        const mids = bounds.slice(0, -1).map((a, i) => +((a + bounds[i + 1]) / 2).toFixed(3));
        const urls = new Map<number, string>();
        void framesAt(ref, mids, 120, (t, c) => { urls.set(t, c.toDataURL('image/jpeg', 0.7)); })
          .then(() => feed.refCuts(mids.map((m, i) => ({ url: urls.get(m) ?? [...urls].find(([t]) => Math.abs(t - m) < 0.02)?.[1] ?? '', dur: bounds[i + 1] - bounds[i] }))))
          .catch(() => {});
      }
      s.setProgress('Ouvindo as batidas da música…', 0.3);
      alive();
      const { beats, bpm: foundBpm } = await detectBeats(ref);
      alive();

      // 2. as cenas da série: corta cada vídeo nos pontos de troca de plano
      const clips: Clip[] = [];
      const scenes: Scene[] = [];
      for (let i = 0; i < files.length; i++) {
        const base = 0.3 + (0.5 * i) / files.length, span = 0.5 / files.length;
        s.setProgress(`Abrindo ${files[i].name}…`, base);
        let clip = await readClip(files[i]);
        // o navegador não abre esse vídeo (ex.: HEVC/H.265): converte aqui mesmo pra H.264 e segue
        if (!(await opensHere(clip))) {
          const name = files[i].name;
          const cdur = clip.duration;
          const conv = await convertForBrowser(files[i], clip.width || 1920, clip.height || 1080, (p) => (feed.reading(`${name} (convertendo)`, p * cdur, cdur),
            s.setProgress(`Preparando ${name} (esse formato não abre direto no navegador; só na 1ª vez)… ${Math.round(p * 100)}%`, base + span * 0.5 * p)));
          alive();
          files[i] = conv;
          clip = await readClip(conv);
        }
        clips.push(clip);
        const cl = clip, nm = files[i].name;
        const found = await detectScenes(clip, (p) => (feed.reading(nm, p * cl.duration, cl.duration), s.setProgress(`Cortando as cenas de ${files[i].name} (${i + 1}/${files.length})…`, base + span * p)));
        feed.doneReading();
        scenes.push(...found);
        alive();
      }
      if (!scenes.length) throw new Error('Não encontrei cenas nos vídeos enviados. Tente vídeos mais longos.');

      // 3. a receita copia o edit; só a imagem vem das suas cenas
      s.setProgress('Montando o edit com as suas cenas…', 0.82);
      const recipe = buildRecipe(refSamples, duration, beats, foundBpm, aspect, exact);
      // formato da referência (o padrão "Igual à referência" sai no mesmo quadro do edit copiado)
      try {
        const v = await loadVideo(refUrl);
        if (v.videoWidth && v.videoHeight) { recipe.refAr = v.videoWidth / v.videoHeight; setRefRatio(recipe.refAr); }
        v.removeAttribute('src');
      } catch { /* fica a proporção padrão */ }
      // trechos que repetem cenas anteriores (mostra e repete na mesma ordem): mesma cena no corte repetido
      recipe.slots = findRepeats(recipe.slots, refSamples);
      // base de tempo = quadros da referência: cada corte cai exatamente num quadro dela
      const fps = await referenceFps(ref);
      if (fps) {
        recipe.fps = fps;
        const snapF = (t: number) => Math.round(t * fps) / fps;
        recipe.slots = recipe.slots.map((sl) => ({ ...sl, start: +snapF(sl.start).toFixed(4), end: +snapF(sl.end).toFixed(4) }));
      }
      alive();
      // efeitos da referência medidos no próprio vídeo (sem IA, sem créditos): zoom, tremor, slowed, P&B
      const local = await readReferenceLocal(ref, recipe.slots, (p) => s.setProgress('Lendo zoom, tremor e slowed de cada corte…', 0.82 + p * 0.04));
      alive();
      recipe.slots = recipe.slots.map((sl, i) => ({ ...sl, ...local.perSlot[i] }));
      // transições medidas: TransNetV2 acha o trecho, cada transição da biblioteca é comparada quadro a quadro com a
      // referência; a IA (Claude/Gemini) só confirma. Nada bate = corte seco + "Pra conferir"
      let trNote = '';
      try {
        const tr = await readTransitions(ref, recipe, recipe.fps ?? 30, { claude: ai, gemini: ai && geminiOn() }, (label, p) => s.setProgress(label, 0.86 + p * 0.02));
        if (tr) {
          recipe.slots = tr.slots;
          const r = tr.report;
          trNote = `Transições medidas quadro a quadro (TransNetV2 + comparação com a biblioteca): ${r.measured} bateram`
            + (r.byAI ? `, ${r.byAI} pela IA confirmada na medição` : '') + `, ${r.hard} cortes secos`
            + (r.review ? `, ${r.review} sem transição parecida na biblioteca (em "Pra conferir")` : '') + '.';
        }
      } catch (e) { console.warn('[edyx] transições', e); }
      if (local.bw) recipe.colorGrade = 'bw';
      // movimento de câmera da referência (pan, zoom, giro quadro a quadro): a cena mexe no mesmo ritmo do edit
      let camN = 0;
      // vem DESLIGADO e lia ~2,5 min em toda análise: agora o painel do corte lê só quando a pessoa liga (CamSwitch).
      // EDYX_CAM no localStorage lê aqui de novo (teste).
      if (localStorage.getItem('EDYX_CAM')) try {
        const cams = await readRefCamera(ref, recipe.slots, recipe.fps ?? 30, (p) => s.setProgress('Copiando o movimento de câmera de cada corte…', 0.86 + p * 0.02));
        recipe.slots = recipe.slots.map((sl, i) => {
          if (!cams[i]) return sl;
          camN++;
          const c = cams[i]!, rg = (k: 'x' | 'y' | 'z' | 'r') => Math.max(...c.map((q) => q[k])) - Math.min(...c.map((q) => q[k]));
          const zs = c.map((q) => q.z);
          const strong = rg('x') >= 0.05 || rg('y') >= 0.05 || Math.max(...zs) / Math.max(0.01, Math.min(...zs)) >= 1.06 || rg('r') >= 0.035;
          void strong; // guardado; ligar é escolha da pessoa no painel do corte (sozinho parecia movimento aleatório)
          return { ...sl, cam: c };
        });
      } catch (e) { console.warn('[edyx] movimento de câmera não lido', e); }
      alive();
      // borrão de movimento de cada corte (abertura com a pessoa correndo toda borrada etc.)
      let blurN = 0;
      try {
        const blurs = await readRefBlur(ref, recipe.slots);
        recipe.slots = recipe.slots.map((sl, i) => (blurs[i] ? (blurN++, { ...sl, refBlur: blurs[i] }) : sl));
      } catch (e) { console.warn('[edyx] borrão não lido', e); }
      // overlays que ficam por cima de cenas diferentes (vinheta, grão), lidos só na referência
      let refOvNames: string[] = [];
      try {
        const ro = await readRefOverlays(ref, recipe.slots, recipe.fps ?? 30);
        if (ro.items.length) { recipe.overlays = [...recipe.overlays, ...ro.items]; refOvNames = ro.names; }
      } catch { /* sem overlays lidos: segue */ }
      alive();
      // 3b. pra cada corte, a cena mais parecida: tipo de plano (tamanho do rosto), movimento, cor e duração
      let matchNote = '';
      let alignNote = '';
      try {
        const useFaces = scenes.length <= 300; // muitas cenas: compara sem rosto pra não demorar demais
        const feats = await referenceFeatures(ref, recipe.slots, (p) => s.setProgress('Medindo cada corte da referência (plano, movimento, cor)…', 0.86 + p * 0.03), useFaces);
        alive();
        recipe.slots = recipe.slots.map((sl, i) => ({ ...sl, refFeat: feats[i] }));
        const measured = await sceneFeatures(scenes, (p) => s.setProgress('Comparando as suas cenas com a referência…', 0.89 + p * 0.04), useFaces);
        alive();
        scenes.splice(0, scenes.length, ...measured);
        // quem aparece em cada corte e em cada cena (pelo rosto): corte com a personagem recebe cena com ela
        if (useFaces) {
          const cast = buildCast(recipe.slots, scenes);
          recipe.slots = cast.slots;
          scenes.splice(0, scenes.length, ...cast.scenes);
          recipe.people = cast.people;
        }
        // slowed pedido na descrição entra antes da escolha: corte lento precisa de menos cena
        // Sem pedido, cada corte fica com a velocidade MEDIDA na referência (quadros repetidos = slowed 0,5x liso;
        // senão normal). Antes todo corte saía 0,5x: referência com ação em velocidade normal virava câmera lenta.
        const asked = readBrief(useStore.getState().brief).speed;
        if (asked !== undefined) recipe.slots = recipe.slots.map((x) => (x.flat ? x : { ...x, speed: asked, smooth: asked < 1 ? true : x.smooth }));
        // Sem a busca da mesma cena (padrão), os vídeos são tratados como de outra série no elenco: a pessoa principal é
        // quem mais aparece nos SEUS vídeos. Antes um rosto parecido com o da referência (engano entre atores) virava
        // "a mesma pessoa" e só ela podia entrar (ref2 + honey2: o de bigode no lugar do sem bigode, 30 cenas).
        if (!localStorage.getItem('EDYX_ALIGN') && recipe.people?.length) recipe.otherShow = true;
        // descrição pede uma pessoa só: só a principal entra (antes, sem IA, a moça fazia o papel da 2ª da referência)
        // Sem IA o Edyx não entende "sem bigode", "a loira"…: quem mais aparece era chute (ref2 + honey2 saiu o de bigode
        // por 32 cenas a 31). Com 2+ pessoas que aparecem bastante, a pessoa toca no rosto de quem quer.
        if (readBrief(useStore.getState().brief).solo && !recipe.cast?.length) {
          const main = castRule(recipe)?.main;
          const cands = (recipe.people ?? []).filter((p) => p.inScenes >= 3).sort((a, b) => b.inScenes - a.inScenes).slice(0, 6);
          let pick: number[] | null = null;
          if (cands.length > 1) {
            const thumbOf = (id: number) => scenes.filter((c) => c.features?.people?.length === 1 && c.features.people[0] === id)
              .sort((a, b) => (b.features?.face ?? 0) - (a.features?.face ?? 0))[0]?.thumb;
            s.setProgress('Toque em quem você quer no edit…', 0.93);
            pick = await feed.askCast(cands.map((p) => ({ id: p.id, crop: p.crop, thumb: thumbOf(p.id), n: p.inScenes })));
            alive();
          }
          if (pick?.length) recipe.cast = pick; else if (main !== undefined) recipe.cast = [main];
        }
        recipe.slots = distribute(recipe.slots, scenes, 'none', recipe);
        showPlaced(recipe.slots, scenes);
        // As cenas vêm dos SEUS vídeos, escolhidas por serem boas (rosto no meio, boca fechada, sem repetir), não
        // procuradas iguais às da referência. A busca do mesmo plano quadro a quadro só com EDYX_ALIGN (teste).
        const searchSame = (() => { try { return !!localStorage.getItem('EDYX_ALIGN'); } catch { return false; } })();
        if (!searchSame) alignNote = 'As cenas vêm dos seus vídeos, escolhidas pelo tipo de plano, rosto no meio e boca fechada, sem repetir; o estilo (tempo, slowed, transições, efeitos e letras) é o da referência.';
        else try {
          const al = await alignSlots(ref, recipe.slots, scenes, clips, async (c) => files[clips.indexOf(c)],
            recipe.aspect, (p) => s.setProgress('Achando cada corte nos seus vídeos…', 0.93 + p * 0.035), alive,
            recipe.fps ?? 30, (p) => s.setProgress('Medindo movimento, luz, desfoque e cor de cada quadro…', 0.965 + p * 0.03));
          // a busca quadro a quadro junta/ajusta cortes: a repetição é refeita com os cortes finais (antes, cortes
          // novos ficavam marcados como "repetição" de outro e copiavam a cena dele: cena repetida no edit)
          let sl = al.slots;
          const again = findRepeats(sl, refSamples);
          if (again.some((x, i) => (x.repeatOf ?? '') !== (sl[i].repeatOf ?? ''))) {
            sl = again.map((x, i) => (sl[i].repeatOf && !x.repeatOf ? { ...x, aligned: undefined, keys: undefined, keysOn: undefined, manual: false, mismatch: undefined } : x));
            sl = distribute(sl, scenes, 'manual', recipe);
          }
          recipe.slots = applyRepeats(sl);
          showPlaced(recipe.slots, scenes);
          // outra série: refaz a escolha das cenas trocando o elenco (casal da referência → casal dos vídeos)
          if (al.otherShow && recipe.people?.length) {
            recipe.otherShow = true;
            recipe.slots = distribute(recipe.slots, scenes, 'manual', recipe);
            showPlaced(recipe.slots, scenes);
          }
          if (al.refAr) recipe.refAr = al.refAr;
          const ovs = overlaysFromSlots(al.slots);
          // overlay achado no corte exato vale mais; o lido só na referência fica onde não há um igual
          if (ovs.length) recipe.overlays = [...recipe.overlays.filter((x) => !ovs.some((o) => o.overlayId === x.overlayId && x.start < o.end && o.start < x.end)), ...ovs];
          const ovNames = [...new Set(ovs.map((o) => overlayById(o.overlayId)?.name ?? o.overlayId))];
          if (al.found) {
            alignNote = `${al.found} de ${recipe.slots.length} cortes achados quadro a quadro nos seus vídeos: momento exato, velocidade`
              + `${al.slow ? ` (${al.slow} em slowed)` : ''}, enquadramento${al.zoomed ? `, ${al.zoomed} com zoom andando` : ''}`
              + `${al.flipped ? `, ${al.flipped} espelhado(s)` : ''}${al.graded ? `, cor de ${al.graded}` : ''}.`
              + (al.tracked ? ` ${al.tracked} corte(s) com keyframes medidos quadro a quadro (movimento, giro, exposição, desfoque, RGB split).` : '')
              + (ovNames.length ? ` Overlays achados por cima da imagem: ${ovNames.join(', ')}.` : '');
          } else {
            alignNote = al.otherShow
              ? 'As cenas da referência são de outra série (não estão nos seus vídeos): copiei o ritmo, os cortes, a repetição, as letras e os efeitos, e escolhi as suas cenas pelo tipo de plano (close, beijo, mãos), pessoas e movimento.'
              : 'Nenhum corte da referência foi achado igualzinho nos seus vídeos (são outros planos): as cenas foram escolhidas pela semelhança.';
          }
        } catch (e: any) {
          if (e?.message === 'cancelado') throw e;
          alignNote = 'Não deu pra comparar quadro a quadro neste navegador: as cenas foram escolhidas pela semelhança.';
        }
        // edit de um ator só: confere no vídeo se o personagem está mesmo em cada trecho escolhido
        if (recipe.people?.length) {
          try {
            recipe.slots = await keepMainOnly(recipe.slots, scenes, recipe, (id) => files[clips.findIndex((c) => c.id === id)],
              (p) => s.setProgress('Conferindo o personagem em cada corte…', 0.97 + p * 0.02));
            showPlaced(recipe.slots, scenes);
            alive();
          } catch (e: any) { if (e?.message === 'cancelado') throw e; }
        }
        const weak = recipe.slots.filter((x) => x.mismatch).length;
        const rule = castRule(recipe);
        const sameCast = !!rule && [...rule.allowed].some((id) => recipe.people!.find((p) => p.id === id)?.inRef);
        const what = !recipe.people?.length ? 'tipo de plano, movimento e cor' : sameCast ? 'mesmas pessoas, tipo de plano, movimento e cor' : 'tipo de plano, movimento e cor';
        const withLook = recipe.slots.some((x) => x.refFeat?.emb);
        matchNote = `Cada corte recebeu uma cena boa dos seus vídeos (${what}, rosto no meio, boca fechada)`
          + (recipe.people?.length && !sameCast && rule?.allowed.size ? '. Ninguém da referência aparece nos seus vídeos: usei a pessoa que mais aparece neles' : '')
          + (weak ? `. ${weak} corte(s) sem cena parecida, marcados com ! na timeline` : '') + '.';
      } catch (e: any) {
        if (e?.message === 'cancelado') throw e;
        recipe.slots = assignScenes(recipe.slots, scenes);
      }
      const trs = recipe.slots.filter((x) => x.transitionOut && x.transitionOut !== 'cut').map((x) => TRANSITIONS.find((t) => t.id === x.transitionOut)?.name ?? x.transitionOut);
      const trTxt = trs.length ? `, transições: ${[...new Set(trs)].map((n) => `${n} (${trs.filter((x) => x === n).length})`).join(', ')}` : ', só corte seco';
      const localNote = `Referência lida no seu aparelho: ${recipe.slots.length} cortes${trTxt}${local.summary.zoom ? `, ${local.summary.zoom} com zoom` : ''}${local.summary.shake ? `, ${local.summary.shake} com tremor` : ''}${refOvNames.length ? `, overlays: ${refOvNames.join(', ')}` : ''}${local.bw ? ', preto e branco' : ''}${blurN ? `, borrão de movimento em ${blurN}` : ''}.`;
      s.setReference({ name: ref.name, url: refUrl, duration });
      s.addClips(clips);
      s.addScenes(scenes);
      // guarda como cada corte saiu da referência (o botão de IA usa pra "igual à referência")
      // corte de tela preta da referência (fechamento, respiro): fica preto no edit, sem cena por cima
      recipe.slots = recipe.slots.map((x) => {
        const seg = refSamples.filter((q) => q.t >= x.start + 0.07 && q.t < x.end - 0.02);
        return seg.length >= 3 && seg.every((q) => q.luma < 0.04) ? { ...x, flat: '#000000', mismatch: undefined, transitionOut: 'cut' } : x;
      });
      recipe.slots = recipe.slots.map((x) => ({ ...x, orig: { effect: x.effect, intensity: x.intensity, transitionOut: x.transitionOut, fx: x.fx, speed: x.speed, curve: x.curve, smooth: x.smooth, keysOn: x.keysOn, look: x.look } }));
      showPlaced(recipe.slots, scenes);
      // as letras, ainda na tela de espera (o editor já abre com elas no lugar). Em sequência: lidas junto com o
      // corte das cenas, as duas disputavam o processador e as letras quase não andavam
      let textNote = '';
      const textsP = readTexts(refUrl, recipe.slots.map((x) => x.start), duration);
      if (textsP) {
        const got = await waitTexts(textsP, (p) => s.setProgress(`Lendo as letras da referência… ${Math.round(p * 100)}%`, 0.99));
        alive();
        const endT = recipe.slots[recipe.slots.length - 1]?.end ?? Infinity;
        const r = got && 'items' in got ? await textsForEdit(got, endT) : null;
        if (r) { recipe.texts = r.items; recipe.textDrafts = r.drafts; }
        // a letra lida na tela é conferida com o que é cantado (Whisper no aparelho; até 2 min, se falhar fica a lida)
        if (r && lyricPhrases(recipe.texts ?? []).length && (await hasAudioTrack(ref))) {
          try {
            const words = await Promise.race([
              hearWords(refUrl, (label, p) => s.setProgress(p != null ? `${label} ${Math.round(p * 100)}%` : label, 0.99)),
              new Promise<never>((_, no) => setTimeout(() => no(new Error('demorou')), 120_000)),
            ]);
            alive();
            const fx = fixLyricsByEar(recipe, words);
            if (fx.fixed) { recipe.texts = fx.texts; r.note += ` ${fx.fixed} frase(s) da letra corrigidas ouvindo a música.`; }
          } catch { /* fica a letra lida */ }
        }
        textNote = got && 'error' in got ? `Não consegui ler os textos da referência (${got.error}).` : r?.note ?? '';
      }
      s.setRecipe(recipe);
      // 4. o pedido: slowed, cor e, com IA, personagens e efeitos da referência
      try {
        const report = await applyBrief({ refFrames: ai ? aiFrames : undefined, onProgress: (label, p) => s.setProgress(label, 0.95 + p * 0.04) });
        s.setNotice([localNote, ...(trNote ? [trNote] : []), ...(tailNote ? [tailNote] : []), ...(alignNote ? [alignNote] : []), ...(matchNote ? [matchNote] : []), ...report, ...(textNote ? [textNote] : [])]);
      } catch (e: any) {
        s.setNotice([localNote, `A IA não funcionou agora (${e?.message ?? 'erro'}). O edit foi montado sem ela.`]);
      }
      // o som da referência vale sempre que o arquivo tiver som (mesmo sem batida achada)
      s.setAudio(beats.length || (await hasAudioTrack(ref)) ? { kind: 'reference' } : { kind: 'none' });
      s.setLeftTab('scenes');
      s.setScreen('editor'); // como o CapCut: abre direto no editor (o resumo da cópia fica no ← "Resultado")
      void startProject(projectName(ref.name));
    } catch (e: any) {
      if (my !== runId) return; // cancelado: a tela já voltou
      setError(e?.message ?? 'Não consegui analisar os vídeos.');
      s.setScreen('start');
    }
  }

  function blank() {
    s.reset();
    s.setRecipe(recipeFromBpm(bpm, 15, aspect));
    s.setLeftTab('scenes');
    s.setScreen('editor');
    void startProject(projectName());
  }

  if (s.screen === 'analyzing') {
    return <Analyzing label={s.progress.label} value={s.progress.value} onCancel={() => { runId++; s.setScreen('start'); }} />;
  }

  return (
    <div className="start">
      <div className="start-top">
        <button className="btn ghost small" onClick={() => s.setScreen('home')} aria-label="Voltar aos projetos">← Projetos</button>
        <div className="row"><AiButton /><ThemeToggle /></div>
      </div>
      <AiModal />
      <main className="setup">
        <div className="setup-intro">
          <Logo size={64} animate />
          <h1>Qualquer edit. Com o seu personagem.</h1>
          <p className="lead">Mande o edit que você quer recriar e os vídeos do seu personagem. O Edyx refaz os cortes, o ritmo, o movimento, os efeitos, os textos e a cor. Você só ajusta e exporta.</p>
        </div>

        <section className="setup-card" aria-labelledby="s1">
          <div className="setup-num">1</div>
          <div className="setup-body">
            <h2 id="s1">Edit de referência</h2>
            <p className="hint">O vídeo que você quer copiar: um edit do TikTok, Reels ou YouTube. Até 3 minutos.</p>
            {ref ? (
              <div className="file-row"><IconCheck size={18} /><span>{ref.name}</span><span className="hint">{mb(ref)}</span>
                <button className="btn small ghost" onClick={() => setRef(undefined)}>Trocar</button></div>
            ) : (
              <Drop onFiles={(f) => f[0] && setRef(f[0])}><strong>Arraste o edit aqui</strong></Drop>
            )}
          </div>
        </section>

        <section className="setup-card" aria-labelledby="s2">
          <div className="setup-num">2</div>
          <div className="setup-body">
            <h2 id="s2">Vídeos do personagem</h2>
            <p className="hint">Episódios inteiros ou trechos com o personagem. O Edyx acha em cada vídeo o momento que combina com cada corte da referência.</p>
            {sources.map((f, i) => (
              <div key={i} className="file-row"><IconCheck size={18} /><span>{f.name}</span><span className="hint">{mb(f)}</span>
                <button className="btn small ghost" onClick={() => setSources(sources.filter((_, k) => k !== i))}>Tirar</button></div>
            ))}
            <Drop multiple onFiles={(f) => setSources([...sources, ...f])}>
              <strong>{sources.length ? 'Adicionar mais vídeos' : 'Arraste os vídeos do personagem aqui'}</strong>
            </Drop>
          </div>
        </section>

        <section className="setup-card" aria-labelledby="s3">
          <div className="setup-num">3</div>
          <div className="setup-body">
            <h2 id="s3">Seu edit</h2>
            <BriefBox />
            <div className="field">
              <span className="lbl">Formato do quadro</span>
              <div className="aspects">
                {ASPECTS.map((a) => (
                  <button key={a.id} className="aspect" aria-pressed={aspect === a.id} onClick={() => setAspect(a.id)}>
                    <span className="shape" style={{ aspectRatio: String(a.ratio) }} />
                    <b>{a.id === 'ref' ? 'Igual' : a.id}</b><span className="hint">{a.id === 'ref' ? 'à referência' : a.name}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {error && <p role="alert" style={{ color: 'var(--danger)', margin: 0 }}>{error}</p>}
        <button className="btn primary big" disabled={!ref || !sources.length} onClick={create}>
          {!ref ? 'Envie o edit de referência' : !sources.length ? 'Envie os vídeos do personagem' : 'Recriar edit'}
        </button>

        <div className="start-alt">
          <span>Sem referência?</span>
          <select value={bpm} onChange={(e) => setBpm(+e.target.value)} style={{ width: 110 }} aria-label="Batidas por minuto">
            {[90, 100, 110, 120, 128, 140, 150].map((b) => <option key={b} value={b}>{b} BPM</option>)}
          </select>
          <button className="btn small" onClick={blank}>Começar em branco</button>
        </div>
      </main>
    </div>
  );
}
