import { useRef, useState } from 'react';
import { useStore } from '../store';
import { buildRecipe, detectBeats, detectCuts, recipeFromBpm } from '../analysis/analyze';
import { Logo } from './Logo';
import { IconMoon, IconSun, IconUpload } from './Icons';

export function ThemeToggle() {
  const theme = useStore((s) => s.theme);
  const toggle = useStore((s) => s.toggleTheme);
  return (
    <button className="icon-btn" onClick={toggle} aria-label={theme === 'dark' ? 'Mudar para fundo branco' : 'Mudar para fundo preto'} title="Tema">
      {theme === 'dark' ? <IconSun /> : <IconMoon />}
    </button>
  );
}

export function StartScreen() {
  const s = useStore();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState('');
  const [bpm, setBpm] = useState(120);

  async function analyze(file: File) {
    setError('');
    if (!file.type.startsWith('video/')) { setError('Escolha um arquivo de vídeo (MP4, MOV ou WEBM).'); return; }
    const url = URL.createObjectURL(file);
    s.setScreen('analyzing');
    try {
      s.setProgress('Procurando os cortes…', 0);
      const { cuts, duration } = await detectCuts(url, (p) => s.setProgress('Procurando os cortes…', p * 0.85));
      if (duration > 120) throw new Error('A referência pode ter até 2 minutos.');
      s.setProgress('Ouvindo as batidas…', 0.9);
      const { beats, bpm } = await detectBeats(file);
      s.setReference({ name: file.name, url, duration });
      s.setRecipe(buildRecipe(cuts, duration, beats, bpm));
      s.setAudio(beats.length ? { kind: 'reference' } : { kind: 'none' });
      s.setProgress('Pronto', 1);
      s.setLeftTab('media');
      s.setScreen('editor');
    } catch (e: any) {
      setError(e?.message ?? 'Não consegui analisar esse vídeo.');
      s.setScreen('start');
    }
  }

  function blank() {
    s.setReference(undefined);
    s.setRecipe(recipeFromBpm(bpm, 15));
    s.setAudio({ kind: 'none' });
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
          <p className="hint">Tudo acontece no seu aparelho. O vídeo não é enviado pra nenhum servidor.</p>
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
      <main className="start-main">
        <Logo size={96} animate />
        <h1>Copie qualquer edit com as suas cenas.</h1>
        <p className="lead">Mande um vídeo de referência. O Edyx encontra os cortes e as batidas, monta o edit com os seus clipes e deixa você lapidar cada detalhe.</p>
        <div
          className={`drop${over ? ' over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) analyze(f); }}
        >
          <IconUpload size={28} />
          <strong>Arraste o vídeo de referência aqui</strong>
          <small>MP4, MOV ou WEBM · até 2 minutos · fica só no seu aparelho</small>
          <button className="btn primary" onClick={() => input.current?.click()}>Escolher vídeo de referência</button>
          <input ref={input} type="file" accept="video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) analyze(f); e.target.value = ''; }} />
        </div>
        {error && <p role="alert" style={{ color: 'var(--danger)', margin: 0 }}>{error}</p>}
        <div className="start-alt">
          <span>Sem referência?</span>
          <label className="row" style={{ gap: 6 }}>
            <span>Ritmo</span>
            <select value={bpm} onChange={(e) => setBpm(+e.target.value)} style={{ width: 110 }} aria-label="Batidas por minuto">
              {[90, 100, 110, 120, 128, 140, 150].map((b) => <option key={b} value={b}>{b} BPM</option>)}
            </select>
          </label>
          <button className="btn" onClick={blank}>Começar edit em branco</button>
        </div>
        <div className="steps">
          <span><b>1.</b> Referência</span><span><b>2.</b> Seus clipes</span><span><b>3.</b> Lapidar</span><span><b>4.</b> Exportar</span>
        </div>
      </main>
    </div>
  );
}
