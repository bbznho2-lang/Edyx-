import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { PROMPT_SUGGESTIONS, applyBrief, readBrief } from '../brief';
import { hasAI, getKey, setKey, viaClaude , geminiOn, setGemini, serverAI } from '../ai';
import { IconMagic, IconClose } from './Icons';
import { accountsOn, useAccount } from '../account';
import { health, type Health } from '../services/aiJobs';

/** Campo do pedido com prompts recomendados. Com `withApply`, mostra o botão que aplica o pedido no edit. */
export function BriefBox({ withApply, id = 'brief' }: { withApply?: boolean; id?: string }) {
  const brief = useStore((s) => s.brief);
  useStore((s) => s.aiOpen); // atualiza quando a chave é salva
  useStore((s) => (s as any).aiReady);
  const [busy, setBusy] = useState('');
  const [report, setReport] = useState<string[]>([]);
  const r = readBrief(brief);
  const ai = hasAI();

  function add(text: string) {
    const cur = useStore.getState().brief.trim();
    useStore.getState().setBrief(cur ? `${cur}. ${text}` : text);
  }

  async function apply() {
    setReport([]);
    try {
      const out = await applyBrief({ onProgress: (label, p) => setBusy(`${label} ${Math.round(p * 100)}%`) });
      setReport(out);
    } catch (e: any) {
      setReport([e?.message ?? 'Não consegui aplicar o pedido.']);
    }
    setBusy('');
  }

  return (
    <div className="field">
      <label htmlFor={id}>Descreva o edit que você quer</label>
      <textarea id={id} rows={3} value={brief} onChange={(e) => useStore.getState().setBrief(e.target.value)}
        placeholder="Ex.: só cenas do homem de terno sem barba, slowed, igual à referência" />
      <span className="lbl">Prompts recomendados</span>
      <div className="chips">
        {PROMPT_SUGGESTIONS.map((p) => (
          <button key={p.label} className="chip" onClick={() => add(p.text)} title={p.text}>
            + {p.label}{p.needsAI && !ai ? ' · IA' : ''}
          </button>
        ))}
      </div>
      {brief && (
        <p className="hint">
          Entendi: {[r.visual && 'escolher cenas pelo que você descreveu', r.speed && (r.speed < 1 ? 'câmera lenta' : 'acelerado'), r.grade && 'cor', r.plain && 'sem efeitos a mais'].filter(Boolean).join(' · ') || 'nenhuma instrução específica ainda'}.
          {r.visual && !ai && <> Pra reconhecer personagens, <button className="linkish" onClick={() => useStore.getState().setAiOpen(true)}>ative a IA</button>.</>}
        </p>
      )}
      {withApply && (
        <button className="btn primary" onClick={apply} disabled={!!busy}><IconMagic size={18} /> {busy || 'Aplicar pedido'}</button>
      )}
      {report.length > 0 && <div className="callout">{report.map((x, i) => <div key={i}>{x}</div>)}</div>}
    </div>
  );
}

const PROVIDER_NAME: Record<string, string> = { claude: 'Claude', gemini: 'Gemini (análise do vídeo)', replicate: 'Replicate (TransVLM)', huggingface: 'Hugging Face' };

/** Estado real das IAs do servidor: pronta ou qual secret falta (nunca mostra chave). */
function IntegrationsStatus() {
  const acc = useAccount();
  const [h, setH] = useState<Health | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!acc) return;
    let live = true;
    health().then((x) => live && setH(x)).catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => { live = false; };
  }, [acc?.id]);
  if (!accountsOn()) return null;
  if (!acc) return <p className="hint">Entre na sua conta pra ver o estado das IAs do servidor.</p>;
  if (err) return <p className="hint"><span className="dot" /> Servidor de IA fora do ar: {err}</p>;
  if (!h) return <p className="hint">Conferindo as IAs do servidor…</p>;
  return (
    <div className="ai-status">
      <b>IAs do servidor</b>
      {Object.entries(h.integrations).map(([p, v]) => (
        <div key={p} className="ai-status-row">
          <span className={v.ready ? 'dot on' : 'dot'} /> {PROVIDER_NAME[p] ?? p}:{' '}
          {v.ready ? 'configurada' : <>falta configurar <code>{v.missing.join(', ')}</code></>}
        </div>
      ))}
    </div>
  );
}

/** Janela pra colar a chave da IA (fica só neste navegador). */
export function AiModal() {
  const open = useStore((s) => s.aiOpen);
  const [val, setVal] = useState(getKey());
  const [gem, setGem] = useState(geminiOn());
  if (!open) return null;
  const close = () => useStore.getState().setAiOpen(false);
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="ai-title" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="modal">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 id="ai-title">IA do Edyx</h2>
          <button className="icon-btn" onClick={close} aria-label="Fechar"><IconClose /></button>
        </div>
        <p className="hint">Com a IA, o Edyx lê o seu pedido, reconhece os personagens nas cenas e copia os efeitos e o slowed de cada corte da referência.</p>
        {viaClaude() ? (
          <p><span className="dot on" /> <b>IA ligada pela sua conta do Claude.</b> Não precisa de chave: cada pedido usa o limite do seu plano, como uma mensagem no chat. Na primeira vez o Claude pergunta se pode.</p>
        ) : <>
        <div className="field">
          <label htmlFor="aikey">Chave da API do Claude</label>
          <input id="aikey" type="password" value={val} onChange={(e) => setVal(e.target.value)} placeholder="sk-ant-..." autoComplete="off" />
          <span className="hint">Crie em <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">console.anthropic.com</a> (Settings › API Keys) e coloque um limite de gasto baixo. A chave fica salva só neste navegador. Cada edit custa poucos centavos.</span>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {getKey() && <button className="btn ghost" onClick={() => { setKey(''); setVal(''); close(); }}>Remover chave</button>}
          <button className="btn primary" disabled={!val.trim().startsWith('sk-')} onClick={() => { setKey(val); close(); }}>Salvar</button>
        </div>
        </>}
        <IntegrationsStatus />
        {serverAI() && (
          <label className="switch">
            <input type="checkbox" checked={gem} onChange={(e) => { setGemini(e.target.checked); setGem(e.target.checked); }} />
            <span>Gemini como 2ª opinião nas transições (só sugere; entra só se a medição quadro a quadro confirmar)</span>
          </label>
        )}
      </div>
    </div>
  );
}
