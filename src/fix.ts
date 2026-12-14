// "Corrigir com IA": o corte está com a cena errada → procura de novo nos vídeos da pessoa, sem voltar nos lugares
// já recusados, e troca só a imagem (o tempo do corte, os efeitos, a transição e o texto ficam).
// 1º quadro a quadro (o plano igual ao da referência, se existir nos vídeos e eles foram lidos nesta sessão);
// 2º pela semelhança (pessoas, tipo de plano, movimento, cor).
import { useStore } from './store';
import { alignSlots } from './analysis/align';
import { lookFor, matchScenesToReference } from './analysis/match';
import { videoIndex } from './analysis/analyze';
import { fileOf } from './projects';
import type { Slot } from './types';

const near = (a: { clipId: string; at: number }, clipId?: string, t?: number) => !!clipId && t !== undefined && a.clipId === clipId && Math.abs(a.at - t) < 2.5;

export async function fixWithAI(slotId: string, onStep: (msg: string) => void = () => {}): Promise<string> {
  const st = useStore.getState();
  const slot = st.recipe.slots.find((x) => x.id === slotId);
  if (!slot) return 'Corte não encontrado.';
  const avoid = [...(slot.avoid ?? []), ...(slot.clipId ? [{ clipId: slot.clipId, at: slot.clipOffset }] : [])];
  // o que fica do corte (o edit é o da referência)
  const keep = (next: Partial<Slot>): Slot => ({
    ...slot, mismatch: undefined, ...next, avoid, manual: true,
    effect: slot.effect, intensity: slot.intensity, fx: slot.fx, transitionOut: slot.transitionOut, text: slot.text,
  });

  // 1) quadro a quadro
  const ref = st.reference;
  const indexed = st.clips.some((c) => videoIndex.get(c.id)?.length);
  if (ref && indexed) {
    onStep('Procurando o mesmo plano da referência nos seus vídeos…');
    try {
      const refFile = await fileOf(ref.url);
      const probe: Slot = { ...slot, manual: false, aligned: undefined, keys: undefined, keysOn: undefined };
      const al = await alignSlots(refFile, [probe], st.scenes, st.clips, (c) => fileOf(c.url), st.recipe.aspect, () => {}, () => {},
        st.recipe.fps ?? 30, undefined, { avoid });
      const got = al.slots[0];
      if (al.found && got.aligned && got.clipId) {
        const now = useStore.getState();
        now.commit((r) => ({ ...r, slots: r.slots.map((x) => (x.id === slotId ? keep({
          clipId: got.clipId, sceneId: got.sceneId, clipOffset: got.clipOffset, clipEnd: got.clipEnd, speed: got.speed, curve: got.curve,
          smooth: got.smooth, frame: got.frame, look: got.look, aligned: got.aligned, keys: got.keys, keysOn: got.keysOn,
        }) : x)) }));
        const clip = st.clips.find((c) => c.id === got.clipId);
        return `Achei o plano igual em ${clip?.name ?? 'um dos vídeos'} e troquei (momento, velocidade, enquadramento e cor medidos).`;
      }
    } catch (e: any) {
      if (e?.message === 'cancelado') throw e;
    }
  }

  // 2) semelhança
  onStep('Procurando a cena mais parecida…');
  const pool = st.scenes.filter((sc) => sc.enabled && sc.features && !avoid.some((a) => near(a, sc.clipId, sc.start) || near(a, sc.clipId, (sc.start + sc.end) / 2)) && sc.id !== slot.sceneId);
  if (!slot.refFeat || !pool.length) {
    // sem medidas: a próxima cena ainda não usada
    const used = new Set(st.recipe.slots.map((x) => x.sceneId));
    const sc = st.scenes.find((x) => x.enabled && !used.has(x.id) && x.id !== slot.sceneId);
    if (!sc) return 'Não sobrou outra cena nos seus vídeos. Envie mais vídeos pra ter mais opções.';
    useStore.getState().commit((r) => ({ ...r, slots: r.slots.map((x) => (x.id === slotId ? keep({ clipId: sc.clipId, sceneId: sc.id, clipOffset: sc.start, clipEnd: sc.end, aligned: undefined, keys: undefined, frame: undefined, look: undefined }) : x)) }));
    return 'Troquei pela próxima cena livre.';
  }
  const [best] = matchScenesToReference([{ ...slot, sceneId: undefined, manual: false }], pool, 'none', st.recipe);
  const sc = st.scenes.find((x) => x.id === best.sceneId);
  if (!sc) return 'Não achei outra cena parecida.';
  useStore.getState().commit((r) => ({ ...r, slots: r.slots.map((x) => (x.id === slotId ? keep({
    clipId: best.clipId, sceneId: best.sceneId, clipOffset: best.clipOffset, clipEnd: best.clipEnd, aligned: undefined, keys: undefined, keysOn: undefined,
    frame: undefined, look: sc.features && slot.refFeat ? lookFor(slot.refFeat, sc.features) : undefined, mismatch: best.mismatch,
  }) : x)) }));
  return best.mismatch ? `Troquei pela mais parecida que sobrou, mas ainda não é igual (${best.mismatch}).` : 'Troquei pela cena mais parecida que sobrou.';
}

/** Roda o "Corrigir com IA" mostrando o andamento no aviso e depois o resultado. */
export async function runFix(slotId: string) {
  const st = useStore.getState();
  try {
    const msg = await fixWithAI(slotId, (m) => st.setNotice([m]));
    st.setNotice([msg]);
    const s = useStore.getState().recipe.slots.find((x) => x.id === slotId);
    if (s) { st.select(slotId); }
  } catch (e: any) {
    st.setNotice([`Não deu pra corrigir: ${e?.message ?? e}`]);
  }
}
