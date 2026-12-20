// Tela de espera da análise: em vez de só uma barra, mostra o trabalho acontecendo. Em cima, os cortes do edit de
// referência (miniaturas na largura de cada corte) e, embaixo de cada um, a cena escolhida entrando no lugar. No
// meio, as cenas dos vídeos aparecendo conforme são cortadas. E o tempo desde o começo.
import { useEffect, useState } from 'react';
import { feed, useFeed } from '../analysis/feed';
import { Logo } from './Logo';

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Tempo desde o começo (sem previsão de quanto falta: as etapas não andam no mesmo passo e a conta enganava). */
function useElapsed() {
  const [now, setNow] = useState(Date.now());
  const [start] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  return (now - start) / 1000;
}

export function Analyzing({ label, value, onCancel }: { label: string; value: number; onCancel: () => void }) {
  const f = useFeed();
  const elapsed = useElapsed();
  const total = f.refCuts.reduce((a, c) => a + c.dur, 0) || 1;
  const placedN = f.placed.filter(Boolean).length;
  return (
    <div className="anz">
      <div className="anz-head">
        <Logo size={40} animate />
        <div className="anz-stage">
          <p className="anz-label">{label}</p>
          <div className="anz-bar" role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${value * 100}%` }} />
          </div>
          <p className="anz-time" aria-live="polite">
            {Math.round(value * 100)}% · {mmss(elapsed)}
          </p>
        </div>
      </div>

      {f.ask && (
        <section className="anz-sec anz-ask" aria-live="assertive">
          <h3>Quem você quer no edit?</h3>
          <p className="hint">Toque na pessoa. Só entram cenas com ela.</p>
          <div className="anz-ask-row">
            {f.ask.people.map((p) => (
              <button key={p.id} className="anz-person" onClick={() => feed.answerCast([p.id])}>
                <span className="anz-person-pics">
                  <img src={p.crop} alt="" />
                  {p.thumb && <img className="wide" src={p.thumb} alt="" />}
                </span>
                <span>em {p.n} cenas</span>
              </button>
            ))}
          </div>
          <button className="btn ghost" onClick={() => feed.answerCast(null)}>Deixar o Edyx escolher</button>
        </section>
      )}

      {f.refCuts.length > 0 && (
        <section className="anz-sec">
          <h3>Edit de referência <span>{f.refCuts.length} cortes{placedN ? ` · ${placedN} com cena` : ''}</span></h3>
          <div className="anz-strip">
            {f.refCuts.map((c, i) => (
              <div key={i} className="anz-cut" style={{ flexGrow: Math.max(0.15, c.dur / total) * 100 }}>
                <div className="anz-ref" style={{ backgroundImage: c.url ? `url(${c.url})` : undefined }}><span>{i + 1}</span></div>
                <div className={`anz-slot${f.placed[i] ? ' on' : ''}`} style={{ animationDelay: `${(i % 40) * 45}ms`, backgroundImage: f.placed[i] ? `url(${f.placed[i]})` : undefined }} />
              </div>
            ))}
          </div>
          <div className="anz-legend"><span>em cima: referência</span><span>embaixo: a sua cena em cada corte</span></div>
        </section>
      )}

      {f.letters !== undefined && (
        <section className="anz-sec">
          <h3>Letras do edit <span>{f.letters >= 1 ? 'lidas' : `lendo… ${Math.round(f.letters * 100)}%`}</span></h3>
          <div className="anz-bar thin"><div style={{ width: `${f.letters * 100}%` }} /></div>
        </section>
      )}

      <section className="anz-sec">
        <h3>Cenas dos seus vídeos <span>{f.sceneCount ? `${f.sceneCount} achadas` : 'procurando…'}</span></h3>
        {f.reading && (
          <div className="anz-read">
            <span className="anz-name">{f.reading.name}</span>
            <div className="anz-film"><div style={{ left: `${(f.reading.at / Math.max(1, f.reading.dur)) * 100}%` }} /></div>
            <span>{mmss(f.reading.at)} / {mmss(f.reading.dur)}</span>
          </div>
        )}
        <div className="anz-grid">
          {f.scenes.slice(-18).map((x) => <div key={`${x.t}`} className="anz-scene" style={{ backgroundImage: `url(${x.url})` }} />)}
          {!f.scenes.length && Array.from({ length: 8 }, (_, i) => <div key={i} className="anz-scene ghost" style={{ animationDelay: `${i * 120}ms` }} />)}
        </div>
      </section>

      <div className="anz-foot">
        <button className="btn ghost" onClick={() => { feed.answerCast(null); onCancel(); }}>Cancelar</button>
        <p className="hint">Tudo é lido no seu aparelho; os vídeos não saem dele. Pode deixar o Edyx aberto e voltar daqui a pouco.</p>
      </div>
    </div>
  );
}
