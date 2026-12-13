import { useRef, useState } from 'react';
import { useStore } from '../store';
import { assignScenes, buildRecipe, detectBeats, detectCuts, detectScenes, readClip, recipeFromBpm } from '../analysis/analyze';
import { ASPECTS, type Aspect, type Clip, type Scene } from '../types';
import { Logo } from './Logo';
import { IconCheck, IconMoon, IconSun, IconUpload } from './Icons';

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

const mb = (f: File) => `${(f.size / 1e6).toFixed(0)} MB`;

export function StartScreen() {
  const s = useStore();
  const [ref, setRef] = useState<File>();
  const [sources, setSources] = useState<File[]>([]);
  const [aspect, setAspect] = useState<Aspect>('9:16');
  const [error, setError] = useState('');
  const [bpm, setBpm] = useState(120);

  async function create() {
    if (!ref || !sources.length) return;
    setError('');
    s.reset();
    s.setScreen('analyzing');
    try {
      // 1. a referência: onde corta e onde batem as batidas
      const refUrl = URL.createObjectURL(ref);
      const { cuts, duration } = await detectCuts(refUrl, (p) => s.setProgress('Lendo os cortes do edit de referência…', p * 0.3));
      if (duration > 180) throw new Error('O edit de referência pode ter até 3 minutos.');
      s.setProgress('Ouvindo as batidas da música…', 0.32);
      const { beats, bpm: foundBpm } = await detectBeats(ref);

      // 2. as cenas da série: corta cada vídeo nos pontos de troca de plano
      const clips: Clip[] = [];
      const scenes: Scene[] = [];
      for (let i = 0; i < sources.length; i++) {
        const base = 0.35 + (0.6 * i) / sources.length, span = 0.6 / sources.length;
        s.setProgress(`Abrindo ${sources[i].name}…`, base);
        const clip = await readClip(sources[i]);
        clips.push(clip);
        const found = await detectScenes(clip, (p) => s.setProgress(`Cortando as cenas de ${sources[i].name} (${i + 1}/${sources.length})…`, base + span * p));
        scenes.push(...found);
      }
      if (!scenes.length) throw new Error('Não encontrei cenas nos vídeos enviados. Tente vídeos mais longos.');

      // 3. a receita copia o edit; só a imagem vem das suas cenas
      s.setProgress('Montando o edit com as suas cenas…', 0.97);
      const recipe = buildRecipe(cuts, duration, beats, foundBpm, aspect);
      recipe.slots = assignScenes(recipe.slots, scenes);
      s.setReference({ name: ref.name, url: refUrl, duration });
      s.addClips(clips);
      s.addScenes(scenes);
      s.setRecipe(recipe);
      s.setAudio(beats.length ? { kind: 'reference' } : { kind: 'none' });
      s.setLeftTab('scenes');
      s.setScreen('editor');
    } catch (e: any) {
      setError(e?.message ?? 'Não consegui analisar os vídeos.');
      s.setScreen('start');
    }
  }

  function blank() {
    s.reset();
    s.setRecipe(recipeFromBpm(bpm, 15, aspect));
    s.setLeftTab('scenes');
    s.setScreen('editor');
  }

  if (s.screen === 'analyzing') {
    return (
      <div className="start">
        <div className="start-main">
          <Logo size={72} animate />
          <p className="lead">{s.progress.label}</p>
          <div className="progress" role="progressbar" aria-valuenow={Math.round(s.progress.value * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${s.progress.value * 100}%` }} />
          </div>
          <p className="hint">Episódios longos levam alguns minutos. Tudo acontece no seu aparelho: nenhum vídeo é enviado.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="start">
      <div className="start-top">
        <Logo size={26} />
        <ThemeToggle />
      </div>
      <main className="setup">
        <div className="setup-intro">
          <Logo size={64} animate />
          <h1>Copie o edit. Troque as cenas.</h1>
          <p className="lead">Mande o edit que você quer copiar e as cenas da série. O Edyx repete os cortes, o ritmo, os efeitos e a câmera lenta, só que com as suas cenas.</p>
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
            <h2 id="s2">Cenas da série</h2>
            <p className="hint">Episódios inteiros ou trechos da série, filme ou personagem. O Edyx corta em cenas sozinho e não repete a mesma cena.</p>
            {sources.map((f, i) => (
              <div key={i} className="file-row"><IconCheck size={18} /><span>{f.name}</span><span className="hint">{mb(f)}</span>
                <button className="btn small ghost" onClick={() => setSources(sources.filter((_, k) => k !== i))}>Tirar</button></div>
            ))}
            <Drop multiple onFiles={(f) => setSources([...sources, ...f])}>
              <strong>{sources.length ? 'Adicionar mais vídeos' : 'Arraste os vídeos da série aqui'}</strong>
            </Drop>
          </div>
        </section>

        <section className="setup-card" aria-labelledby="s3">
          <div className="setup-num">3</div>
          <div className="setup-body">
            <h2 id="s3">Seu edit</h2>
            <div className="field">
              <label htmlFor="brief">Descreva o edit que você quer</label>
              <textarea id="brief" rows={3} value={s.brief} onChange={(e) => s.setBrief(e.target.value)}
                placeholder="Ex.: edit do Tom, só cenas dele sozinho, clima triste, sem cenas com legenda" />
              <span className="hint">Fica salvo no projeto. No editor, a aba Cenas mostra todas as cenas pra você tirar as que não quer.</span>
            </div>
            <div className="field">
              <span className="lbl">Formato do quadro</span>
              <div className="aspects">
                {ASPECTS.map((a) => (
                  <button key={a.id} className="aspect" aria-pressed={aspect === a.id} onClick={() => setAspect(a.id)}>
                    <span className="shape" style={{ aspectRatio: String(a.ratio) }} />
                    <b>{a.id}</b><span className="hint">{a.name}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {error && <p role="alert" style={{ color: 'var(--danger)', margin: 0 }}>{error}</p>}
        <button className="btn primary big" disabled={!ref || !sources.length} onClick={create}>
          {!ref ? 'Envie o edit de referência' : !sources.length ? 'Envie as cenas da série' : 'Criar edit'}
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
