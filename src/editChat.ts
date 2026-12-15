/**
 * Chat de edição (com a IA ligada): a pessoa conversa como conversaria com um editor. A cada mensagem a Claude
 * recebe a lista do edit (cortes, efeitos, transições, velocidade, textos), a conversa até ali e, pra ver, o quadro
 * da referência e o quadro do edit no mesmo instante (no corte selecionado ou na agulha). Ela responde com o que
 * vai fazer e uma lista de ações; o Edyx confere cada ação (valores dentro do permitido) e aplica num passo só,
 * que se desfaz no ↶. "Conferir" manda os quadros de novo e pede o que ainda está diferente da referência.
 */
import { useStore } from './store';
import { ask, txt, type Part } from './ai';
import { framesAt } from './analysis/analyze';
import { seekTo } from './render/engineRef';
import { runFix } from './fix';
import { runCommand } from './command';
import { EFFECTS, TRANSITIONS } from './render/fx';
import { DEFAULT_TEXT_STYLE, FONTS, type EffectId, type FxItem, type Recipe, type Slot, type TextAnim, type TextItem, type TransitionId } from './types';

export type ChatMsg = { role: 'user' | 'ai'; text: string };

const r2 = (v: number) => Math.round(v * 100) / 100;
const EFFECT_IDS = new Set(EFFECTS.map((e) => e.id));
const TR_IDS = new Set(TRANSITIONS.map((e) => e.id));
const ANIMS: TextAnim[] = ['none', 'pop', 'fade', 'type', 'rise'];

/** O edit em texto, curto, pra Claude saber o que existe. */
function describe(rec: Recipe): string {
  const clips = useStore.getState().clips;
  const lines = rec.slots.map((s, i) => {
    const clip = clips.find((c) => c.id === s.clipId);
    const fx = [s.effect !== 'none' ? `${s.effect}×${r2(s.intensity)}` : '', ...(s.fx ?? []).map((f) => `${f.effect}×${r2(f.intensity)}`)].filter(Boolean).join(',') || 'nenhum';
    const sp = typeof s.speed === 'number' ? `${s.speed}x` : 'auto';
    return `corte ${i + 1}: ${r2(s.start)}–${r2(s.end)}s | cena: ${clip ? `${clip.name} @${r2(s.clipOffset ?? 0)}s` : s.flat ? 'cor pura' : 'nenhuma'}${s.aligned ? ' (achada igual à referência)' : s.mismatch ? ` (diferente: ${s.mismatch})` : ''} | efeitos: ${fx} | velocidade: ${sp}${s.smooth ? ' suave' : ''} | transição de saída: ${s.transitionOut}${s.trStrength ? `×${r2(s.trStrength)}` : ''}`;
  });
  const texts = (rec.texts ?? []).map((t) => `texto id=${t.id}: "${t.content.replace(/\n/g, '\\n')}" ${r2(t.start)}–${r2(t.end)}s anim=${t.anim} fonte=${t.style.font} peso=${t.style.weight} tamanho=${r2(t.style.size)} cor=${t.style.color} x=${r2(t.style.x)} y=${r2(t.style.y)}`);
  const ovs = rec.overlays.map((o) => `overlay id=${o.id}: ${o.overlayId} ${r2(o.start)}–${r2(o.end)}s força=${r2(o.opacity)}`);
  return [`Formato ${rec.aspect ?? '9:16'}, ${rec.slots.length} cortes.`, ...lines, ...(texts.length ? texts : ['(sem textos)']), ...(ovs.length ? ovs : ['(sem overlays)'])].join('\n');
}

const SYSTEM = `Você é o editor de vídeo dentro do app Edyx. A pessoa quer o edit dela IGUAL ao edit de referência, com as cenas do personagem dela.
Você recebe a lista do edit, a conversa, e imagens: o quadro da REFERÊNCIA e o quadro do EDIT DELA no mesmo instante.
Compare de verdade as imagens (enquadramento, quem aparece, letras, cor, brilho, efeito) e faça o que a pessoa pede.
Responda só JSON: {"resposta":"o que você fez ou viu, em português simples, curto","acoes":[...]}
Ações possíveis (use o número do corte começando em 1):
{"tipo":"corte","corte":N,"velocidade":0.1-4,"suave":true|false,"efeito":"<id>","forca":0.1-2.5,"transicao":"<id>","forca_transicao":0.2-3,"inicio":s,"fim":s}
{"tipo":"efeito_extra","corte":N,"efeito":"<id>","forca":0.1-2.5}  (soma um efeito no corte inteiro)
{"tipo":"tirar_efeitos","corte":N}
{"tipo":"trocar_cena","corte":N}  (procura outra cena do mesmo personagem)
{"tipo":"igual_referencia","corte":N,"tema":"transicao|efeitos|velocidade|cor|tudo"}
{"tipo":"texto","id":"<id>","conteudo":"...","inicio":s,"fim":s,"animacao":"none|pop|fade|type|rise","fonte":"<fonte>","peso":300-900,"tamanho":0.012-0.2,"cor":"#rrggbb","x":0-1,"y":0-1}
{"tipo":"novo_texto","conteudo":"...","inicio":s,"fim":s,"animacao":"...","fonte":"...","peso":...,"tamanho":...,"cor":"#rrggbb","x":...,"y":...}
{"tipo":"apagar_texto","id":"<id>"}
{"tipo":"overlay","id":"<id>","forca":0-1} ou {"tipo":"apagar_overlay","id":"<id>"}
{"tipo":"comando","texto":"<pedido simples>","corte":N}  (para o que não couber acima)
Ids de efeito: ${EFFECTS.map((e) => e.id).join(', ')}.
Ids de transição: ${TRANSITIONS.map((e) => e.id).join(', ')}.
Fontes: ${FONTS.map((f) => f.id).join(', ')}.
Só inclua os campos que mudam. Não invente efeito que não está na referência. Se não der pra fazer algo no Edyx, diga na resposta.
Se a pessoa só perguntar, responda e deixe "acoes":[].`;

async function editFrame(t: number): Promise<string | null> {
  seekTo(t);
  await new Promise((r) => setTimeout(r, 900));
  const c = document.querySelector('.stage canvas') as HTMLCanvasElement | null;
  if (!c) return null;
  const s = document.createElement('canvas');
  const k = Math.min(1, 384 / c.width);
  s.width = Math.round(c.width * k); s.height = Math.round(c.height * k);
  s.getContext('2d')!.drawImage(c, 0, 0, s.width, s.height);
  return s.toDataURL('image/jpeg', 0.72);
}

async function refFrame(t: number): Promise<string | null> {
  const ref = useStore.getState().reference;
  if (!ref) return null;
  let url: string | null = null;
  try {
    await framesAt(ref.url, [t], 384, (_, c) => { url = c.toDataURL('image/jpeg', 0.72); });
  } catch { /* sem a referência no aparelho */ }
  return url;
}

const image = (u: string): Part => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: u.split(',')[1] } });

/** Instantes que a Claude vai ver: o meio do corte selecionado, senão a agulha; e um segundo ponto, se o pedido citar um corte. */
function moments(msg: string): number[] {
  const st = useStore.getState(), rec = st.recipe;
  const ts: number[] = [];
  const sel = rec.slots.find((s) => s.id === st.selectedSlotId);
  ts.push(sel ? (sel.start + sel.end) / 2 : st.time);
  const m = msg.match(/corte\s*(\d+)/i);
  if (m) { const s = rec.slots[+m[1] - 1]; if (s) ts.push((s.start + s.end) / 2); }
  return [...new Set(ts.map((t) => r2(t)))].slice(0, 2);
}

const num = (v: any, a: number, b: number) => (typeof v === 'number' && isFinite(v) ? Math.max(a, Math.min(b, v)) : undefined);
const color = (v: any) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined);

/** Aplica as ações (as que dá pra fazer direto num passo só; trocar cena e comandos vão depois). */
async function apply(acts: any[]): Promise<string[]> {
  const st = useStore.getState();
  const notes: string[] = [];
  const later: (() => Promise<void>)[] = [];
  const slotAt = (n: any) => (typeof n === 'number' ? st.recipe.slots[Math.round(n) - 1] : undefined);
  st.commit((rec) => {
    let slots = rec.slots.slice();
    let texts = (rec.texts ?? []).slice();
    let overlays = rec.overlays.slice();
    const edit = (id: string, f: (s: Slot) => Slot) => { slots = slots.map((s) => (s.id === id ? f(s) : s)); };
    for (const a of acts.slice(0, 20)) {
      const s = slotAt(a.corte);
      switch (a.tipo) {
        case 'corte': {
          if (!s) break;
          edit(s.id, (x) => {
            const y: Slot = { ...x };
            const sp = num(a.velocidade, 0.1, 4); if (sp !== undefined) { y.speed = r2(sp); y.curve = 'none'; }
            if (typeof a.suave === 'boolean') y.smooth = a.suave;
            if (a.efeito && EFFECT_IDS.has(a.efeito)) y.effect = a.efeito as EffectId;
            const f = num(a.forca, 0.1, 2.5); if (f !== undefined) y.intensity = r2(f);
            if (a.transicao && TR_IDS.has(a.transicao)) y.transitionOut = a.transicao as TransitionId;
            const ft = num(a.forca_transicao, 0.2, 3); if (ft !== undefined) y.trStrength = r2(ft);
            return y;
          });
          break;
        }
        case 'efeito_extra': {
          if (!s || !EFFECT_IDS.has(a.efeito)) break;
          const fx: FxItem = { id: Math.random().toString(36).slice(2, 9), effect: a.efeito, start: 0, end: s.end - s.start, intensity: num(a.forca, 0.1, 2.5) ?? 1 };
          edit(s.id, (x) => (x.effect === 'none' ? { ...x, effect: fx.effect, intensity: fx.intensity } : { ...x, fx: [...(x.fx ?? []), fx] }));
          break;
        }
        case 'tirar_efeitos': if (s) edit(s.id, (x) => ({ ...x, effect: 'none', fx: [] })); break;
        case 'igual_referencia': {
          if (!s?.orig) break;
          const o = s.orig, tema = String(a.tema ?? 'tudo');
          edit(s.id, (x) => ({
            ...x,
            ...(/transi|tudo/.test(tema) ? { transitionOut: o.transitionOut, trStrength: undefined } : {}),
            ...(/efeito|tudo/.test(tema) ? { effect: o.effect, intensity: o.intensity, fx: o.fx, keysOn: o.keysOn } : {}),
            ...(/veloc|tudo/.test(tema) ? { speed: o.speed, curve: o.curve, smooth: o.smooth } : {}),
            ...(/cor|tudo/.test(tema) ? { look: o.look } : {}),
          }));
          break;
        }
        case 'texto': {
          const t = texts.find((x) => x.id === a.id);
          if (!t) break;
          const font = FONTS.find((f) => f.id === a.fonte)?.id;
          texts = texts.map((x) => (x.id !== t.id ? x : {
            ...x,
            content: typeof a.conteudo === 'string' && a.conteudo.trim() ? a.conteudo : x.content,
            start: num(a.inicio, 0, 3600) ?? x.start, end: num(a.fim, 0, 3600) ?? x.end,
            anim: ANIMS.includes(a.animacao) ? a.animacao : x.anim,
            style: { ...x.style, font: font ?? x.style.font, weight: num(a.peso, 300, 900) ?? x.style.weight, size: num(a.tamanho, 0.012, 0.2) ?? x.style.size, color: color(a.cor) ?? x.style.color, x: num(a.x, 0, 1) ?? x.style.x, y: num(a.y, 0, 1) ?? x.style.y },
          }));
          break;
        }
        case 'novo_texto': {
          if (typeof a.conteudo !== 'string' || !a.conteudo.trim()) break;
          const start = num(a.inicio, 0, 3600) ?? st.time;
          const item: TextItem = {
            id: Math.random().toString(36).slice(2, 10), content: a.conteudo, start, end: Math.max(start + 0.3, num(a.fim, 0, 3600) ?? start + 1.5),
            anim: ANIMS.includes(a.animacao) ? a.animacao : 'pop',
            style: { ...DEFAULT_TEXT_STYLE, font: FONTS.find((f) => f.id === a.fonte)?.id ?? DEFAULT_TEXT_STYLE.font, weight: num(a.peso, 300, 900) ?? 800, size: num(a.tamanho, 0.012, 0.2) ?? 0.045, color: color(a.cor) ?? '#ffffff', x: num(a.x, 0, 1) ?? 0.5, y: num(a.y, 0, 1) ?? 0.72 },
          };
          texts = [...texts, item];
          break;
        }
        case 'apagar_texto': texts = texts.filter((x) => x.id !== a.id); break;
        case 'overlay': { const v = num(a.forca, 0, 1); if (v !== undefined) overlays = overlays.map((o) => (o.id === a.id ? { ...o, opacity: v } : o)); break; }
        case 'apagar_overlay': overlays = overlays.filter((o) => o.id !== a.id); break;
        case 'trocar_cena': if (s) later.push(async () => { await runFix(s.id); }); break;
        case 'comando': if (typeof a.texto === 'string') later.push(async () => { notes.push(await runCommand(a.texto, s ? { kind: 'slot', id: s.id } : { kind: 'all' })); }); break;
      }
    }
    return { ...rec, slots, texts, overlays };
  });
  for (const f of later) await f();
  return notes;
}

/** Uma rodada do chat. Devolve a resposta pra mostrar. */
export async function chatTurn(history: ChatMsg[], msg: string, check = false): Promise<string> {
  const ts = moments(msg);
  const content: Part[] = [txt(`EDIT ATUAL:\n${describe(useStore.getState().recipe)}`)];
  if (history.length) content.push(txt(`CONVERSA ATÉ AGORA:\n${history.slice(-8).map((m) => `${m.role === 'user' ? 'Pessoa' : 'Você'}: ${m.text}`).join('\n')}`));
  for (const t of ts) {
    const [r, e] = [await refFrame(t), await editFrame(t)];
    if (r) { content.push(txt(`REFERÊNCIA em ${t}s:`)); content.push(image(r)); }
    if (e) { content.push(txt(`EDIT DELA em ${t}s:`)); content.push(image(e)); }
  }
  content.push(txt(check
    ? 'Confira: compare as imagens e diga o que ainda está diferente da referência nesse ponto. Se der pra corrigir com as ações, corrija.'
    : `PEDIDO: ${msg}`));
  const out = await ask(SYSTEM, content, 1500);
  const acts = Array.isArray(out?.acoes) ? out.acoes : [];
  const notes = acts.length ? await apply(acts) : [];
  if (ts[0] !== undefined) seekTo(ts[0]);
  const reply = String(out?.resposta ?? (acts.length ? 'Feito.' : 'Não entendi.'));
  return [reply, ...notes.filter(Boolean)].join(' ');
}
