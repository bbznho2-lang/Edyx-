// O pedido da pessoa ("brief"): sugestões de prompt e como o Edyx aplica o que foi pedido.
import { useStore } from './store';
import { distribute } from './analysis/match';
import { hasAI, matchScenes, readReference } from './ai';
import type { Sample } from './analysis/analyze';
import type { ColorGrade } from './types';

/** Prompts recomendados: frases que o Edyx entende com precisão. */
export const PROMPT_SUGGESTIONS: { label: string; text: string; needsAI?: boolean }[] = [
  { label: 'Só um personagem', text: 'Só cenas do personagem: [descreva a aparência, ex.: homem de terno, sem barba, cabelo castanho]', needsAI: true },
  { label: 'Slowed', text: 'Câmera lenta (slowed) em todos os cortes' },
  { label: 'Igual à referência', text: 'Igual à referência, sem efeitos a mais' },
  { label: 'Close no rosto', text: 'Priorizar cenas com close no rosto', needsAI: true },
  { label: 'Sem legenda', text: 'Sem cenas com legenda ou texto na tela', needsAI: true },
  { label: 'Clima triste', text: 'Cenas escuras e tristes', needsAI: true },
  { label: 'Casal', text: 'Só cenas com o casal junto: [descreva os dois]', needsAI: true },
  { label: 'Preto e branco', text: 'Preto e branco' },
];

/** O que dá pra entender do pedido sem IA. */
export function readBrief(brief: string) {
  const b = brief.toLowerCase();
  // "sem slowed" / "velocidade normal" desliga o slowed padrão das cenas de outro vídeo
  const noSlow = /sem (o )?slow|sem c[aâ]mera lenta|velocidade normal|normal speed|no slow/.test(b);
  const speed = noSlow ? 1 : /slow|c[aâ]mera lenta|\blent[oa]s?\b|lentinh|devagar|c[aâ]mera lenta/.test(b) ? 0.5 : /acelerad|r[aá]pido|speed ?up/.test(b) ? 1.5 : undefined;
  const grade: ColorGrade | undefined = /preto e branco|p&b|p\/b|black and white/.test(b) ? 'bw'
    : /vintage|antig|retr[oô]/.test(b) ? 'vintage' : /cinema|cinematogr/.test(b) ? 'teal_orange' : undefined;
  const plain = /igual [aà] refer|sem efeito/.test(b);
  const visual = /personag|homem|mulher|menin|garot|barba|cabel|loir|moren|ruiv|roupa|terno|vestido|close|rosto|plano|casal|beij|chor|sorri|sozinh|escur|triste|feliz|legenda|texto|noite|chuva|olhar|só cenas|sem cenas/.test(b);
  // uma pessoa só ("só o homem…", "apenas ele", "um personagem só"): sem IA, vale a pessoa principal dos vídeos
  const solo = /\bs[oó] (o|a|ele|ela|esse|essa)\b|\bapenas (o|a|ele|ela)\b|um personagem s[oó]|s[oó] um personagem|sozinh/.test(b);
  return { speed, grade, plain, visual, solo };
}

export type ApplyReport = string[];

/**
 * Aplica o pedido no edit: regras simples (slowed, cor) sempre; com a IA ligada, também escolhe as cenas
 * que combinam com o pedido e copia efeitos e velocidade de cada corte da referência.
 */
export async function applyBrief(opts: { refFrames?: Sample[]; onProgress?: (label: string, p: number) => void } = {}): Promise<ApplyReport> {
  const st = useStore.getState();
  const brief = st.brief.trim();
  const r = readBrief(brief);
  const report: ApplyReport = [];
  const progress = opts.onProgress ?? (() => {});

  // 1. copiar efeitos e velocidade da referência, corte a corte (IA)
  if (hasAI() && opts.refFrames?.length && !r.plain) {
    progress('A IA está lendo os efeitos do edit de referência…', 0);
    const read = await readReference(st.recipe.slots, opts.refFrames, (p) => progress('A IA está lendo os efeitos do edit de referência…', p * 0.5));
    useStore.getState().setRecipe({
      ...useStore.getState().recipe,
      slots: useStore.getState().recipe.slots.map((s, i) => ({
        ...s,
        // efeito: só o medido no vídeo (zoom, tremor, borrão, keyframes). 3 quadros soltos não mostram efeito e a IA
        // chutava glitch/RGB/desfoque que a referência não tem
        speed: s.aligned ? s.speed : read[i]?.speed ?? s.speed,
        smooth: read[i]?.speed === 0.5 ? true : s.smooth,
        // transição: já lida quadro a quadro na passagem (readTransitionsAI); 3 quadros soltos não mostram o corte
      })),
    });
    const fx = 0, slow = read.filter((x) => x.speed === 0.5).length;
    // overlays que a IA viu (só onde nada foi medido): cortes seguidos com o mesmo overlay viram um bloco
    const rec = useStore.getState().recipe;
    const measured = (a: number, b: number) => rec.overlays.some((o) => o.start < b && o.end > a);
    const blocks: { id: string; start: number; end: number }[] = [];
    rec.slots.forEach((s, i) => {
      // overlays: só os medidos (vinheta, grão, leak no corte achado); a IA via VHS/bokeh onde não tinha
      for (const id of [] as string[]) {
        if (measured(s.start, s.end)) continue;
        const open = blocks.find((b) => b.id === id && Math.abs(b.end - s.start) < 0.05);
        if (open) open.end = s.end; else blocks.push({ id, start: s.start, end: s.end });
      }
    });
    const added = blocks.filter((b) => b.end - b.start >= 0.3).map((b) => ({ id: Math.random().toString(36).slice(2, 9), overlayId: b.id, start: +b.start.toFixed(3), end: +b.end.toFixed(3), opacity: 0.7 }));
    // cor do edit: a que a IA viu na maioria dos cortes
    const votes = new Map<string, number>();
    read.forEach((x) => x.grade && x.grade !== 'none' && votes.set(x.grade, (votes.get(x.grade) ?? 0) + 1));
    const top = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    const grade = top && top[1] >= read.length * 0.4 ? top[0] : undefined;
    if (added.length || grade) {
      useStore.getState().setRecipe({ ...rec, overlays: [...rec.overlays, ...added], ...(grade && rec.colorGrade === 'none' ? { colorGrade: grade as any } : {}) });
    }
    report.push(`Referência copiada: ${fx} cortes com efeito e ${slow} com câmera lenta${added.length ? `, ${added.length} overlay(s) (${[...new Set(added.map((a) => a.overlayId))].join(', ')})` : ''}${grade ? `, cor ${grade}` : ''}.`);
  }

  // 2. escolher as cenas que combinam com o pedido (IA)
  if (brief && r.visual) {
    if (hasAI()) {
      const scenes = useStore.getState().scenes;
      const keep = await matchScenes(brief, scenes, (p) => progress('A IA está escolhendo as cenas do seu pedido…', 0.5 + p * 0.5));
      if (keep.size) {
        useStore.setState({ scenes: scenes.map((s) => ({ ...s, enabled: keep.has(s.id) })) });
        report.push(`${keep.size} de ${scenes.length} cenas combinam com o seu pedido.`);
      } else {
        report.push('Nenhuma cena combinou com o pedido. Deixei todas marcadas: descreva o personagem com mais detalhes.');
      }
    } else {
      report.push('Seu pedido fala de personagem ou de como as cenas são. Pra isso o Edyx precisa da IA: ative no botão IA, no topo.');
    }
  }

  // 3. regras que não precisam de IA
  const cur = useStore.getState();
  // velocidade antes de escolher as cenas: corte lento precisa de menos cena (e a escolha sabe disso)
  let slots = cur.recipe.slots;
  if (r.speed) { slots = slots.map((s) => (s.aligned || s.flat ? s : { ...s, speed: r.speed!, smooth: r.speed! < 1 ? true : s.smooth })); /* velocidade medida na referência fica */ report.push(r.speed < 1 ? 'Slowed suave (0,5x com quadros misturados) em todos os cortes.' : r.speed > 1 ? 'Cortes acelerados (1,5x).' : 'Velocidade normal (sem slowed).'); }
  // corte preso numa cena que o pedido tirou (ex.: achado na pessoa errada) volta pra escolha
  const off = new Set(cur.scenes.filter((x) => x.enabled === false).map((x) => x.id));
  slots = slots.map((x) => (x.sceneId && off.has(x.sceneId) ? { ...x, manual: false, aligned: undefined, keys: undefined, keysOn: undefined, speed: 'auto' as const } : x));
  slots = distribute(slots, cur.scenes, 'manual', cur.recipe);
  if (r.plain) { slots = slots.map((s) => ({ ...s, effect: 'none' })); report.push('Sem efeitos a mais: só os cortes e o ritmo da referência.'); }
  const grade = r.grade ?? cur.recipe.colorGrade;
  if (r.grade) report.push(`Cor: ${r.grade === 'bw' ? 'preto e branco' : r.grade === 'vintage' ? 'vintage' : 'cinema'}.`);
  cur.commit((rec) => ({ ...rec, slots, colorGrade: grade }));
  progress('Pronto', 1);
  
  return report;
}
