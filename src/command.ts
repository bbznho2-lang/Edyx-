/**
 * Pedidos em linguagem natural no editor ("troque essa cena", "aumente o double flash", "refaça a animação").
 * Primeiro entende no próprio aparelho (regras em português, sem custo); o que não entender vai pra IA (Claude),
 * se estiver ligada, que só reescreve o pedido em comandos simples que as regras daqui entendem. Assim a IA nunca
 * mexe no edit direto: toda mudança passa pelas mesmas regras e pode ser desfeita (Ctrl+Z / desfazer).
 */
import { useStore } from './store';
import { FONTS, type EffectId, type FxItem, type Recipe, type Slot, type TextAnim, type TextItem, type TransitionId } from './types';
import { EFFECTS, TRANSITIONS } from './render/fx';
import { runFix } from './fix';
import { deleteSlot, duplicateSlot, moveSlot, splitAt } from './components/Inspector';
import { deleteText, duplicateText } from './components/Panels';
import { ask, hasAI, txt } from './ai';

export type Target = { kind: 'slot' | 'text' | 'overlay'; id: string } | { kind: 'all' };

export function currentTarget(): Target {
  const st = useStore.getState();
  if (st.selectedTextId) return { kind: 'text', id: st.selectedTextId };
  if (st.selectedOverlayId) return { kind: 'overlay', id: st.selectedOverlayId };
  if (st.selectedSlotId) return { kind: 'slot', id: st.selectedSlotId };
  return { kind: 'all' };
}

export function targetLabel(t: Target): string {
  const r = useStore.getState().recipe;
  if (t.kind === 'slot') return `Corte ${r.slots.findIndex((s) => s.id === t.id) + 1}`;
  if (t.kind === 'text') { const x = r.texts?.find((s) => s.id === t.id); return x ? `Texto "${x.content.slice(0, 24)}"` : 'Texto'; }
  if (t.kind === 'overlay') return 'Overlay';
  return 'Edit inteiro';
}

export function suggestions(t: Target): string[] {
  if (t.kind === 'slot') return ['Troque essa cena por outra do mesmo personagem', 'Deixe essa transição igual à referência', 'Aumente o double flash', 'Coloque slowed', 'Tire o efeito', 'Adicione glow'];
  if (t.kind === 'text') return ['Refaça essa animação de texto', 'Deixe igual à referência', 'Aumente o texto', 'Coloque em cima', 'Cor amarela', 'Fonte Anton'];
  if (t.kind === 'overlay') return ['Deixe mais forte', 'Deixe mais suave', 'Tire esse overlay'];
  return ['Aumente o double flash', 'Tire o shake de tudo', 'Deixe tudo igual à referência', 'Coloque glow em tudo'];
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const MORE = /(aument|mais forte|mais |forte|intens|exager|maior|reforc)/;
const LESS = /(diminu|menos|fraco|suave|menor|sutil|reduz)/;
const REMOVE = /(^| )(tir[ea]|tira|remov|sem |apag|delet|desligu|exclu)/;
const REF = /(igual|como|mesm[ao]|volt).*(referencia|original)|(referencia|original).*(igual)/;
const ALL = /(tudo|todos|todas|edit inteiro|o edit todo|em cada|geral)/;

const COLORS: [RegExp, string][] = [
  [/vermelh/, '#ff2d2d'], [/amarel/, '#ffe600'], [/verde/, '#3dff6e'], [/azul/, '#2f8bff'], [/rosa|pink/, '#ff4fb4'],
  [/roxo|lilas|violeta/, '#9b5cff'], [/laranja/, '#ff8a1f'], [/preto|preta/, '#000000'], [/branc/, '#ffffff'], [/dourad|ouro/, '#e8c25a'],
];

// palavras de cada efeito (ordem: o mais específico primeiro)
const FX_WORDS: [RegExp, EffectId][] = [
  [/zoom ?out|afast/, 'zoom_out'], [/zoom blur|desfoque radial/, 'radial_blur'], [/zoom de impacto|punch/, 'zoom_punch'],
  [/pulso|pulsar/, 'beat_pulse'], [/zoom|aproxim/, 'zoom_in'],
  [/tremor suave|shake suave|camera na mao/, 'shake_soft'], [/shake|trem|sacud/, 'shake'], [/balanc/, 'sway'],
  [/glow|brilho difuso|bloom|brilh/, 'glow'], [/glitch/, 'glitch'], [/rgb|aberrac|cromatic/, 'rgb_split'],
  [/desfoc|blur/, 'blur_in'], [/giro|girando|spin/, 'spin_in'], [/rastro|echo|eco/, 'echo'], [/travad|stutter/, 'stutter'],
  [/espelh|mirror/, 'mirror'], [/contraste/, 'contrast_pop'], [/strobe|pisca/, 'strobe'],
];
const TR_WORDS: [RegExp, TransitionId][] = [
  [/double flash|flash duplo|dois flash|2 flash/, 'double_flash'], [/flash preto|fade preto|escurec/, 'flash_black'],
  [/flash de luz|exposic/, 'exposure'], [/flash/, 'flash_white'], [/dissolv|crossfade|fusao/, 'dissolve'],
  [/whip|passar|chicot/, 'whip_left'], [/empurr|push/, 'push_left'], [/giro na transic|spin/, 'spin'],
  [/corte seco|sem transic/, 'cut'],
];
const fxName = (id: EffectId) => EFFECTS.find((e) => e.id === id)?.name ?? id;
const trName = (id: TransitionId) => TRANSITIONS.find((e) => e.id === id)?.name ?? id;
const clampI = (v: number) => Math.max(0.1, Math.min(2.5, +v.toFixed(2)));

const commit = (fn: (r: Recipe) => Recipe) => useStore.getState().commit(fn);
const patchSlot = (id: string, fn: (s: Slot) => Slot) => commit((r) => ({ ...r, slots: r.slots.map((s) => (s.id === id ? fn(s) : s)) }));
const patchText = (id: string, fn: (s: TextItem) => TextItem) => commit((r) => ({ ...r, texts: (r.texts ?? []).map((s) => (s.id === id ? fn(s) : s)) }));

/** Um pedido num corte. Devolve o que foi feito, ou null se não entendeu. */
async function onSlot(q: string, id: string, bulk = false): Promise<string | null> {
  const st = useStore.getState();
  const s = st.recipe.slots.find((x) => x.id === id);
  if (!s) return null;
  const more = MORE.test(q), less = LESS.test(q) && !more, remove = REMOVE.test(q);
  const factor = more ? 1.5 : less ? 0.66 : 1;

  if (!bulk && /(troc|troq|substitu|outra cena|outro clipe|outra parte|outro trecho|outra imagem)/.test(q) && !/(transic|efeito|anima|flash)/.test(q)) {
    await runFix(id);
    return useStore.getState().notice.slice(-1)[0] ?? 'Troquei a cena.';
  }

  // igual à referência (no tema pedido, ou tudo)
  if (REF.test(q)) {
    if (!s.orig) return bulk ? '' : 'Esse corte não veio da leitura da referência (foi criado no editor).';
    const o = s.orig;
    const topic = /transic|flash/.test(q) ? 'tr' : /efeito|zoom|shake|glow|blur/.test(q) ? 'fx' : /veloc|slow|lent|rapid/.test(q) ? 'speed' : /cor|luz|brilho/.test(q) ? 'look' : 'all';
    patchSlot(id, (x) => ({
      ...x,
      ...(topic === 'tr' || topic === 'all' ? { transitionOut: o.transitionOut, trStrength: undefined } : {}),
      ...(topic === 'fx' || topic === 'all' ? { effect: o.effect, intensity: o.intensity, fx: o.fx, keysOn: o.keysOn } : {}),
      ...(topic === 'speed' || topic === 'all' ? { speed: o.speed, curve: o.curve, smooth: o.smooth } : {}),
      ...(topic === 'look' || topic === 'all' ? { look: o.look } : {}),
    }));
    const what = { tr: `a transição (${trName(o.transitionOut)})`, fx: 'os efeitos', speed: 'a velocidade', look: 'a cor', all: 'transição, efeitos, velocidade e cor' }[topic];
    return `Voltei ${what} pro que foi lido na referência.`;
  }

  // transições
  const tr = TR_WORDS.find(([re]) => re.test(q));
  if (tr && (/transic|flash|dissolv|whip|passar|empurr|corte seco/.test(q))) {
    const [, tid] = tr;
    if (remove || tid === 'cut') {
      if (bulk && s.transitionOut !== tid && tid !== 'cut') return '';
      patchSlot(id, (x) => ({ ...x, transitionOut: 'cut', trStrength: undefined }));
      return 'Transição tirada (corte seco).';
    }
    if (more || less) {
      if (s.transitionOut === 'cut' || (bulk && s.transitionOut !== tid)) {
        if (bulk) return '';
        patchSlot(id, (x) => ({ ...x, transitionOut: tid, trStrength: more ? 1.5 : 0.7 }));
        return `Coloquei ${trName(tid)} ${more ? 'forte' : 'suave'} no fim do corte.`;
      }
      const v = clampI((s.trStrength ?? 1) * factor);
      patchSlot(id, (x) => ({ ...x, transitionOut: x.transitionOut === 'cut' ? tid : x.transitionOut, trStrength: v }));
      return `${trName(s.transitionOut)} ${more ? 'mais forte' : 'mais suave'} (força ${v.toFixed(1)}).`;
    }
    if (bulk && !ALL.test(q)) return '';
    patchSlot(id, (x) => ({ ...x, transitionOut: tid }));
    return `Transição trocada por ${trName(tid)}.`;
  }
  if (/transic/.test(q) && (more || less)) {
    if (s.transitionOut === 'cut') return bulk ? '' : 'Esse corte não tem transição (corte seco).';
    const v = clampI((s.trStrength ?? 1) * factor);
    patchSlot(id, (x) => ({ ...x, trStrength: v }));
    return `Transição ${more ? 'mais forte' : 'mais suave'} (força ${v.toFixed(1)}).`;
  }

  // velocidade
  if (/(slow|camera lenta|devagar|mais lent|lentinh)/.test(q)) {
    if (remove) { patchSlot(id, (x) => ({ ...x, speed: 1, curve: 'none', smooth: undefined })); return 'Velocidade normal.'; }
    const cur = typeof s.speed === 'number' ? s.speed : 1;
    const v = Math.max(0.1, +(cur * (less ? 0.8 : 0.5)).toFixed(2));
    patchSlot(id, (x) => ({ ...x, speed: v, smooth: true }));
    return `Slowed: ${v}x, com câmera lenta suave.`;
  }
  if (/(rapid|aceler|mais veloz)/.test(q)) {
    const cur = typeof s.speed === 'number' ? s.speed : 1;
    const v = Math.min(4, +(cur * 1.5).toFixed(2));
    patchSlot(id, (x) => ({ ...x, speed: v }));
    return `Mais rápido: ${v}x.`;
  }
  if (/(velocidade normal|tempo normal|tira o slow)/.test(q)) { patchSlot(id, (x) => ({ ...x, speed: 1, curve: 'none' })); return 'Velocidade normal.'; }

  // cor
  if (/(preto e branco|p ?& ?b|sem cor)/.test(q)) {
    if (remove) { patchSlot(id, (x) => ({ ...x, look: x.orig?.look })); return 'Cor de volta.'; }
    patchSlot(id, (x) => ({ ...x, look: { bright: x.look?.bright ?? 1, contrast: x.look?.contrast ?? 1.05, saturate: 0, warm: 0, exact: true } }));
    return 'Corte em preto e branco.';
  }

  // efeitos
  const fx = FX_WORDS.find(([re]) => re.test(q));
  if (fx || /efeito/.test(q)) {
    const eid = fx?.[1];
    const has = (e: EffectId) => s.effect === e || (s.fx ?? []).some((f) => f.effect === e);
    if (remove) {
      if (!eid) { patchSlot(id, (x) => ({ ...x, effect: 'none', fx: [] })); return bulk ? 'Efeitos tirados.' : 'Tirei os efeitos do corte.'; }
      if (!has(eid)) return bulk ? '' : `Esse corte não tem ${fxName(eid)}.`;
      patchSlot(id, (x) => ({ ...x, effect: x.effect === eid ? 'none' : x.effect, fx: (x.fx ?? []).filter((f) => f.effect !== eid) }));
      return `${fxName(eid)} tirado.`;
    }
    if (more || less) {
      const ids = eid ? [eid] : [s.effect, ...(s.fx ?? []).map((f) => f.effect)].filter((e) => e !== 'none');
      if (!ids.some(has)) {
        if (bulk || !eid) return bulk ? '' : 'Esse corte não tem efeito pra aumentar.';
        // pediu "mais zoom" num corte sem zoom: coloca
      } else {
        patchSlot(id, (x) => ({
          ...x,
          intensity: ids.includes(x.effect) ? clampI(x.intensity * factor) : x.intensity,
          fx: (x.fx ?? []).map((f) => (ids.includes(f.effect) ? { ...f, intensity: clampI(f.intensity * factor) } : f)),
        }));
        return `${eid ? fxName(eid) : 'Efeitos'} ${more ? 'mais forte' : 'mais suave'}.`;
      }
    }
    if (!eid) return null;
    if (bulk && !ALL.test(q)) return '';
    if (has(eid)) return bulk ? '' : `${fxName(eid)} já está nesse corte. Peça "aumente" ou "diminua".`;
    const I = more ? 1.5 : less ? 0.6 : 1;
    patchSlot(id, (x) => (x.effect === 'none'
      ? { ...x, effect: eid, intensity: I }
      : { ...x, fx: [...(x.fx ?? []), { id: Math.random().toString(36).slice(2, 9), effect: eid, start: 0, end: x.end - x.start, intensity: I } as FxItem] }));
    return `${fxName(eid)} colocado no corte.`;
  }

  if (bulk) return null;
  if (/(apag|exclu|delet|remov).*(corte|cena|clipe|isso)|^apag/.test(q)) { deleteSlot(id); return 'Corte apagado.'; }
  if (/duplic|copi/.test(q)) { duplicateSlot(id); return 'Corte duplicado.'; }
  if (/(divid|separ|cort[ea] aqui|cortar aqui)/.test(q)) { splitAt(id, st.time); return 'Corte dividido na agulha.'; }
  if (/(mov|pass|lev).*(frente|direita|depois)/.test(q)) { moveSlot(id, 1); return 'Corte movido pra frente.'; }
  if (/(mov|pass|lev).*(tras|esquerda|antes)/.test(q)) { moveSlot(id, -1); return 'Corte movido pra trás.'; }
  return null;
}

const ANIMS: TextAnim[] = ['pop', 'fade', 'type', 'rise'];
const ANIM_NAME: Record<TextAnim, string> = { none: 'sem animação', pop: 'pop', fade: 'aparecer', type: 'digitando', rise: 'subindo' };

function onText(q: string, id: string): string | null {
  const t = useStore.getState().recipe.texts?.find((x) => x.id === id);
  if (!t) return null;
  const more = MORE.test(q), less = LESS.test(q) && !more;
  if (REF.test(q)) {
    if (!t.orig) return 'Esse texto não veio da referência (foi criado no editor).';
    const o = t.orig;
    const onlyAnim = /anima/.test(q);
    patchText(id, (x) => (onlyAnim ? { ...x, anim: o.anim } : { ...x, anim: o.anim, style: o.style, start: o.start, end: o.end, content: o.content }));
    return onlyAnim ? `Animação igual à referência (${ANIM_NAME[o.anim]}).` : 'Texto igual ao lido na referência (conteúdo, estilo, tempo e animação).';
  }
  const m = q.match(/(escrev[ae]|troqu?e o texto (pra|para|por)|mud[ae] o texto (pra|para)|texto:|diga|coloque escrito)\s*[:"“']?(.+?)["”']?$/);
  if (m && m[4]) {
    // usa o pedido original (com maiúsculas e acentos)
    const raw = lastRaw.match(/(escrev[ae]|troqu?e o texto (pra|para|por)|mud[ae] o texto (pra|para)|texto:|diga|coloque escrito)\s*[:"“']?(.+?)["”']?$/i);
    const content = (raw?.[4] ?? m[4]).trim();
    patchText(id, (x) => ({ ...x, content }));
    return `Texto trocado por "${content}".`;
  }
  if (/anima/.test(q) || /(pop|digit|subind|aparec)/.test(q)) {
    let a: TextAnim | undefined;
    if (/sem anima|tir.*anima|nenhuma/.test(q)) a = 'none';
    else if (/pop|pul/.test(q)) a = 'pop';
    else if (/digit|maquina|typewriter/.test(q)) a = 'type';
    else if (/subi|rise/.test(q)) a = 'rise';
    else if (/fade|aparec|surg/.test(q)) a = 'fade';
    else a = ANIMS[(ANIMS.indexOf(t.anim) + 1) % ANIMS.length]; // "refaça/troque a animação": a próxima
    patchText(id, (x) => ({ ...x, anim: a! }));
    return `Animação: ${ANIM_NAME[a]}.`;
  }
  if (/(mais tempo|dur[ae] mais|mais long|fique mais)/.test(q)) { patchText(id, (x) => ({ ...x, end: x.end + 1 })); return 'Texto 1 s mais longo.'; }
  if (/(menos tempo|mais curt|dur[ae] menos)/.test(q)) { patchText(id, (x) => ({ ...x, end: Math.max(x.start + 0.3, x.end - 0.5) })); return 'Texto 0,5 s mais curto.'; }
  if (/(em cima|topo|no alto|pra cima|parte de cima)/.test(q)) { patchText(id, (x) => ({ ...x, style: { ...x.style, y: 0.18 } })); return 'Texto em cima.'; }
  if (/(embaixo|em baixo|rodape|pra baixo|parte de baixo)/.test(q)) { patchText(id, (x) => ({ ...x, style: { ...x.style, y: 0.8 } })); return 'Texto embaixo.'; }
  if (/(no meio|centro|centraliz)/.test(q)) { patchText(id, (x) => ({ ...x, style: { ...x.style, x: 0.5, y: 0.5 } })); return 'Texto no meio.'; }
  const font = FONTS.find((f) => q.includes(norm(f.name)) || q.includes(norm(f.id)));
  if (font) { patchText(id, (x) => ({ ...x, style: { ...x.style, font: font.id } })); return `Fonte ${font.name}.`; }
  const color = COLORS.find(([re]) => re.test(q));
  if (color && /(cor|letra|texto|deix|pint|fic)/.test(q) || (color && q.split(' ').length <= 3)) {
    patchText(id, (x) => ({ ...x, style: { ...x.style, color: color![1] } }));
    return 'Cor do texto trocada.';
  }
  if (/negrito|grosso|grossa|bold/.test(q)) { patchText(id, (x) => ({ ...x, style: { ...x.style, weight: 900 } })); return 'Letra mais grossa.'; }
  if (/(letra fina|mais fina|fino)/.test(q)) { patchText(id, (x) => ({ ...x, style: { ...x.style, weight: 400 } })); return 'Letra mais fina.'; }
  if (more || /maior|grande/.test(q)) { patchText(id, (x) => ({ ...x, style: { ...x.style, size: Math.min(0.2, x.style.size * 1.25) } })); return 'Texto maior.'; }
  if (less || /menor|pequen/.test(q)) { patchText(id, (x) => ({ ...x, style: { ...x.style, size: Math.max(0.012, x.style.size * 0.8) } })); return 'Texto menor.'; }
  if (REMOVE.test(q)) { deleteText(id); return 'Texto apagado.'; }
  if (/duplic|copi/.test(q)) { duplicateText(id); return 'Texto duplicado.'; }
  return null;
}

function onOverlay(q: string, id: string): string | null {
  const o = useStore.getState().recipe.overlays.find((x) => x.id === id);
  if (!o) return null;
  if (REMOVE.test(q)) {
    commit((r) => ({ ...r, overlays: r.overlays.filter((x) => x.id !== id) }));
    useStore.getState().selectOverlay(undefined);
    return 'Overlay tirado.';
  }
  const more = MORE.test(q), less = LESS.test(q) && !more;
  if (more || less) {
    const v = Math.max(0.05, Math.min(1, +(o.opacity * (more ? 1.4 : 0.7)).toFixed(2)));
    commit((r) => ({ ...r, overlays: r.overlays.map((x) => (x.id === id ? { ...x, opacity: v } : x)) }));
    return `Overlay ${more ? 'mais forte' : 'mais suave'} (${Math.round(v * 100)}%).`;
  }
  return null;
}

/** Um pedido no edit todo: vale pra cada corte onde fizer sentido. */
async function onAll(q: string): Promise<string | null> {
  const slots = useStore.getState().recipe.slots;
  const msgs: string[] = [];
  for (const s of slots) {
    const m = await onSlot(q, s.id, true);
    if (m === null) return null;
    if (m) msgs.push(m);
  }
  if (!msgs.length) return 'Nenhum corte tinha isso pra mudar.';
  const first = msgs[0];
  return msgs.length === 1 ? first : `${first.replace(/\.$/, '')} (em ${msgs.length} cortes).`;
}

let lastRaw = '';

/** Roda um pedido sem IA. null = não entendeu. */
async function local(raw: string, t: Target): Promise<string | null> {
  lastRaw = raw.trim();
  const q = norm(raw);
  if (!q) return null;
  if (t.kind === 'slot') return ALL.test(q) && !/essa|esse|desse|dessa/.test(q) ? onAll(q) : onSlot(q, t.id);
  if (t.kind === 'text') return onText(q, t.id);
  if (t.kind === 'overlay') return onOverlay(q, t.id);
  return onAll(q);
}

/** Pedido em linguagem natural: regras no aparelho; se não entender e a IA estiver ligada, a IA reescreve. */
export async function runCommand(raw: string, t: Target = currentTarget()): Promise<string> {
  const direct = await local(raw, t);
  if (direct !== null) return direct;
  if (!hasAI()) {
    return `Não entendi esse pedido. Tente algo como: ${suggestions(t).slice(0, 3).map((s) => `"${s}"`).join(', ')}.`;
  }
  const out = await ask(
    'Você traduz pedidos de edição de vídeo (português do Brasil) em comandos simples que um editor entende. ' +
    'Comandos válidos (um ou mais): "troque a cena", "igual à referência" (pode dizer o tema: transição, efeitos, velocidade, cor), ' +
    '"coloque <efeito>", "aumente <efeito>", "diminua <efeito>", "tire <efeito>" com efeitos: zoom, zoom out, shake, tremor suave, glow, glitch, ' +
    'rgb, desfoque, giro, rastro, pulso; "coloque <transição>", "aumente <transição>", "tire a transição" com transições: double flash, flash branco, ' +
    'flash preto, dissolver, whip, empurrar, corte seco; "slowed", "mais rápido", "velocidade normal", "preto e branco"; para texto: ' +
    '"escreva <texto>", "animação pop|digitando|subindo|aparecer|sem animação", "maior", "menor", "em cima", "embaixo", "no meio", "cor <cor>", "fonte <nome>", ' +
    '"mais tempo", "menos tempo"; para overlay: "mais forte", "mais suave", "tire". Responda só JSON: {"comandos":["..."]}. ' +
    'Se o pedido não puder ser feito com esses comandos, responda {"comandos":[],"motivo":"..."} em português.',
    [txt(`Selecionado: ${targetLabel(t)}.\nPedido: "${raw}"`)], 300,
  );
  const cmds: string[] = Array.isArray(out?.comandos) ? out.comandos.slice(0, 5) : [];
  if (!cmds.length) return out?.motivo ? `Não dá pra fazer isso aqui: ${out.motivo}` : 'Não entendi esse pedido.';
  const done: string[] = [];
  for (const c of cmds) { const m = await local(String(c), t); if (m) done.push(m); }
  return done.length ? done.join(' ') : 'A IA entendeu o pedido, mas nada mudou nesse item.';
}
