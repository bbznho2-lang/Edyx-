import { useState } from 'react';
import { useStore, uid } from '../store';
import { assignScenes } from '../analysis/analyze';
import { facesOf, indexScenes, scenesWith, closeness, type Person } from '../analysis/faces';
import { IconClose } from './Icons';

/**
 * Escolher personagem pelo rosto (de graça, sem IA paga):
 * 1. "Escolher personagem" → clique numa cena → clique no rosto dele.
 * 2. "Achar as cenas dele" → o Edyx marca só as cenas em que esse rosto aparece e redistribui.
 */
export function CharacterBox() {
  const people = useStore((s) => s.people);
  const pickScene = useStore((s) => s.pickSceneId);
  const picking = useStore((s) => s.picking);
  const scenes = useStore((s) => s.scenes);
  const [busy, setBusy] = useState('');
  const faceBusy = useStore((s) => s.faceBusy);
  const [msg, setMsg] = useState('');
  const [rigor, setRigor] = useState(0.5);
  const [mode, setMode] = useState<'any' | 'all'>('any');
  const scene = scenes.find((s) => s.id === pickScene);
  const faces = scene ? facesOf(scene.id) : [];

  function addFace(i: number) {
    const f = faces[i];
    const st = useStore.getState();
    const d = Array.from(f.descriptor);
    // se o rosto parece com um personagem já escolhido, vira mais um exemplo dele
    const same = st.people.find((p) => closeness(p, d) < 0.45);
    const people: Person[] = same
      ? st.people.map((p) => (p.id === same.id ? { ...p, samples: [...p.samples, d] } : p))
      : [...st.people, { id: uid(), crop: f.crop, samples: [d] }];
    useStore.setState({ people, pickSceneId: undefined, picking: false });
    setMsg(same ? 'Mais um exemplo do mesmo personagem: a busca fica mais certeira.' : 'Personagem escolhido. Agora clique em "Achar as cenas dele".');
  }

  async function find() {
    setMsg('');
    try {
      const st = useStore.getState();
      setBusy('Carregando o reconhecimento de rosto…');
      await indexScenes(st.scenes, (p) => setBusy(`Procurando rostos nas cenas… ${Math.round(p * 100)}%`));
      const hit = scenesWith(st.people, st.scenes, rigor, mode);
      if (!hit.size) { setMsg('Não achei esse rosto em nenhuma cena. Diminua o rigor ou escolha outro exemplo dele, de frente.'); setBusy(''); return; }
      const next = st.scenes.map((s) => ({ ...s, enabled: hit.has(s.id) }));
      useStore.setState({ scenes: next });
      st.commit((r) => ({ ...r, slots: assignScenes(r.slots.map((x) => ({ ...x, sceneId: undefined })), next) }));
      setMsg(`${hit.size} de ${st.scenes.length} cenas têm ${st.people.length > 1 ? (mode === 'all' ? 'os personagens juntos' : 'algum dos personagens') : 'esse personagem'}. O edit foi montado só com elas.`);
    } catch {
      setMsg('Não consegui carregar o reconhecimento de rosto neste navegador. Tente no Chrome ou no Edge.');
    }
    setBusy('');
  }

  return (
    <div className="field char-box">
      <span className="lbl">Personagem · reconhece pelo rosto, de graça</span>
      {people.length > 0 && (
        <div className="people">
          {people.map((p) => (
            <div key={p.id} className="person">
              <img src={p.crop} alt="Personagem escolhido" />
              <span className="hint">{p.samples.length} foto{p.samples.length > 1 ? 's' : ''}</span>
              <button className="x" aria-label="Tirar personagem" onClick={() => useStore.setState({ people: people.filter((x) => x.id !== p.id) })}><IconClose size={12} /></button>
            </div>
          ))}
        </div>
      )}

      {picking && !scene && <div className="callout">Clique numa cena abaixo em que o personagem aparece de frente.</div>}
      {scene && (
        <div className="callout">
          {faceBusy || busy ? faceBusy || busy : faces.length ? <>Qual é o personagem? Clique no rosto:</> : <>Não achei rosto nessa cena. Escolha outra em que ele apareça de frente.</>}
          {!faceBusy && faces.length > 0 && (
            <div className="people" style={{ marginTop: 8 }}>
              {faces.map((f, i) => <button key={i} className="face" onClick={() => addFace(i)} aria-label={`Rosto ${i + 1}`}><img src={f.crop} alt="" /></button>)}
            </div>
          )}
        </div>
      )}

      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button className="btn small" onClick={() => { useStore.setState({ picking: !picking, pickSceneId: undefined }); setMsg(''); }}>
          {picking ? 'Cancelar' : people.length ? '+ Outro exemplo ou personagem' : 'Escolher personagem'}
        </button>
        {people.length > 0 && <button className="btn small primary" onClick={find} disabled={!!busy}>{busy && !scene ? busy : 'Achar as cenas dele'}</button>}
      </div>

      {people.length > 0 && (
        <>
          {people.length > 1 && (
            <div className="seg">
              <button aria-pressed={mode === 'any'} onClick={() => setMode('any')}>Qualquer um deles</button>
              <button aria-pressed={mode === 'all'} onClick={() => setMode('all')}>Todos juntos na cena</button>
            </div>
          )}
          <label htmlFor="rigor">Rigor: {rigor < 0.46 ? 'alto (menos cenas, mais certeza)' : rigor > 0.55 ? 'baixo (mais cenas, pode errar)' : 'médio'}</label>
          <input id="rigor" type="range" min={0.4} max={0.62} step={0.01} value={1.02 - rigor} onChange={(e) => setRigor(1.02 - +e.target.value)} />
        </>
      )}
      {msg && <p className="hint" role="status">{msg}</p>}
    </div>
  );
}

/** Quando a pessoa está escolhendo personagem, clicar numa cena abre os rostos dela. */
export async function openSceneFaces(sceneId: string) {
  const st = useStore.getState();
  useStore.setState({ pickSceneId: sceneId, faceBusy: 'Carregando o reconhecimento de rosto…' });
  const scene = st.scenes.find((s) => s.id === sceneId);
  try {
    if (scene) await indexScenes([scene], () => {});
    useStore.setState({ faceBusy: '' });
  } catch {
    useStore.setState({ faceBusy: 'Não consegui carregar o reconhecimento de rosto. Use o Chrome ou o Edge.' });
  }
}
