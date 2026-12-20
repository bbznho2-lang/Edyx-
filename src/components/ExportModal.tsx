import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { exportFast, NoWebCodecs } from '../render/exportFast';
import { exportVideo, QUALITY_SHORT, type Quality } from '../render/engine';
import { perfMark } from '../perf';
import { frameSize } from '../types';

export function ExportModal({ onClose }: { onClose: () => void }) {
  const [quality, setQuality] = useState<Quality>('1080p');
  const aspect = useStore((s) => s.recipe.aspect);
  const [state, setState] = useState<'idle' | 'running' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{ url: string; ext: string; blob: Blob; info: { codec: string; width: number; height: number; duration: number; warn: string; mode: string } }>();
  const [saver, setSaver] = useState<any>(null);
  const [saveMsg, setSaveMsg] = useState('');
  // Dentro do Claude o download passa pela capacidade "downloads"; fora dele, link normal.
  useEffect(() => {
    const c = (window as any).claude;
    if (c?.use) c.use('downloads').then((d: any) => setSaver(d)).catch(() => {});
  }, []);
  async function save() {
    if (!saver || !result) return;
    try { await saver.save({ filename: `edyx-edit.${result.ext}`, data: result.blob }); setSaveMsg('Vídeo salvo.'); }
    catch (e: any) { setSaveMsg(e?.code === 'declined' ? 'Download cancelado.' : 'Não deu pra salvar aqui. Abra o Edyx no navegador do computador.'); }
  }
  const [msg, setMsg] = useState('');
  const signal = useRef({ cancelled: false });
  const empty = useStore((s) => s.recipe.slots.filter((x) => !x.clipId).length);

  async function run() {
    const st = useStore.getState();
    st.setPlaying(false);
    signal.current = { cancelled: false };
    setState('running');
    setProgress(0);
    try {
      const snap = { recipe: st.recipe, clips: st.clips, audio: st.audio, referenceUrl: st.reference?.url };
      let out;
      const began = performance.now();
      try {
        // quadro a quadro (liso, nunca perde quadro); sem WebCodecs, volta pro export em tempo real
        out = await exportFast(snap, quality, setProgress, signal.current);
      } catch (e) {
        if (!(e instanceof NoWebCodecs)) throw e;
        const r = await exportVideo(snap, quality, setProgress, signal.current);
        out = { ...r, info: { ...r.info, mode: 'em tempo real (este navegador não monta quadro a quadro)' } };
      }
      const { blob, ext, info } = out;
      perfMark('exportMs', performance.now() - began);
      setResult({ url: URL.createObjectURL(blob), ext, blob, info });
      setState('done');
    } catch (e: any) {
      if (signal.current.cancelled) { setState('idle'); return; }
      setMsg(e?.message ?? 'Não deu pra exportar neste navegador.');
      setState('error');
    }
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="exp-title" onClick={(e) => e.target === e.currentTarget && state !== 'running' && onClose()}>
      <div className="modal">
        <h2 id="exp-title">Exportar edit</h2>
        {state === 'idle' && (
          <>
            <div className="field">
              <span className="lbl">Qualidade · formato {aspect === 'ref' ? 'igual à referência' : aspect}</span>
              <div className="seg">
                {(Object.keys(QUALITY_SHORT) as Quality[]).map((q) => {
                  const sz = frameSize(aspect, QUALITY_SHORT[q]);
                  return <button key={q} aria-pressed={quality === q} onClick={() => setQuality(q)}>{q} · {sz.w}×{sz.h}</button>;
                })}
              </div>
              {(quality === '2K' || quality === '4K') && <p className="hint">2K e 4K pedem um computador forte. Se o vídeo sair travado, use 1080p.</p>}
            </div>
            {empty > 0 && <div className="callout">{empty} corte(s) estão sem clipe e vão sair vazios.</div>}
            <p className="hint">O vídeo é montado no seu aparelho, quadro a quadro, no ritmo da referência: não perde quadro e o slowed sai liso. Deixe esta aba aberta até terminar.</p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn ghost" onClick={onClose}>Cancelar</button>
              <button className="btn primary" onClick={run}>Exportar</button>
            </div>
          </>
        )}
        {state === 'running' && (
          <>
            <div className="progress" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${progress * 100}%` }} /></div>
            <p className="hint">Montando… {Math.round(progress * 100)}%</p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => (signal.current.cancelled = true)}>Cancelar</button>
            </div>
          </>
        )}
        {state === 'done' && result && (
          <>
            {saveMsg && <p className="hint" role="status">{saveMsg}</p>}
            <p className="hint">{result.info.codec} · {result.info.width}×{result.info.height}{result.info.duration ? ` · ${result.info.duration.toFixed(1)} s` : ''} · {(result.blob.size / 1e6).toFixed(1)} MB · montado {result.info.mode}</p>
            {result.info.warn && <p className="hint" role="alert">{result.info.warn}</p>}
            <video src={result.url} controls playsInline style={{ width: '100%', maxHeight: '50vh', borderRadius: 12, background: '#000' }} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn ghost" onClick={onClose}>Fechar</button>
              {saver
                ? <button className="btn primary" onClick={save}>Baixar .{result.ext}</button>
                : <a className="btn primary" href={result.url} download={`edyx-edit.${result.ext}`} style={{ textDecoration: 'none' }}>Baixar .{result.ext}</a>}
            </div>
          </>
        )}
        {state === 'error' && (
          <>
            <p role="alert">{msg}</p>
            <p className="hint">Use o Chrome ou o Edge no computador ou no Android.</p>
            <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={() => setState('idle')}>Tentar de novo</button></div>
          </>
        )}
      </div>
    </div>
  );
}
