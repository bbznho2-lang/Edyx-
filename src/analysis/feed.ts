// O que a tela de espera mostra enquanto o Edyx lê os vídeos: os cortes da referência (miniaturas), as cenas
// aparecendo conforme são cortadas e, depois, cada cena entrando no seu corte. Só imagens pequenas, na memória.
import { useSyncExternalStore } from 'react';

export type FeedState = {
  /** miniatura do meio de cada corte da referência (e a duração dele, pra largura na faixa) */
  refCuts: { url: string; dur: number }[];
  /** cenas achadas até agora nos vídeos da pessoa (a mais nova no fim) */
  scenes: { url: string; t: number }[];
  /** quantas cenas no total (o mostrado guarda só as últimas) */
  sceneCount: number;
  /** cena escolhida pra cada corte da referência (null = ainda não) */
  placed: (string | null)[];
  /** leitura das letras da referência (0–1; undefined = não está lendo) */
  letters?: number;
  /** vídeo sendo lido agora: onde está (s) e duração */
  reading?: { name: string; at: number; dur: number };
  /** pergunta: quem é a pessoa do edit (rosto, uma cena dela e em quantas cenas aparece) */
  ask?: { people: AskPerson[] };
};

export type AskPerson = { id: number; crop: string; thumb?: string; n: number };
let answer: ((ids: number[] | null) => void) | null = null;

let st: FeedState = { refCuts: [], scenes: [], sceneCount: 0, placed: [] };
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const set = (p: Partial<FeedState>) => { st = { ...st, ...p }; emit(); };

export const feed = {
  reset() { answer?.(null); answer = null; st = { refCuts: [], scenes: [], sceneCount: 0, placed: [] }; emit(); },
  refCuts(list: { url: string; dur: number }[]) { set({ refCuts: list, placed: list.map(() => null) }); },
  scene(url: string, t: number) {
    // guarda só as últimas 40 (a tela mostra uma grade que vai enchendo)
    set({ scenes: [...st.scenes.slice(-39), { url, t }], sceneCount: st.sceneCount + 1 });
  },
  reading(name: string, at: number, dur: number) { set({ reading: { name, at, dur } }); },
  doneReading() { set({ reading: undefined }); },
  letters(p: number) { set({ letters: p }); },
  place(thumbs: (string | null)[]) { set({ placed: thumbs }); },
  /** Mostra os rostos na tela de espera e espera a pessoa tocar num (null = deixou o Edyx escolher ou cancelou). */
  askCast(people: AskPerson[]): Promise<number[] | null> {
    answer?.(null);
    return new Promise((ok) => { answer = ok; set({ ask: { people } }); });
  },
  answerCast(ids: number[] | null) { const a = answer; answer = null; set({ ask: undefined }); a?.(ids); },
};

export function useFeed() {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => st);
}
