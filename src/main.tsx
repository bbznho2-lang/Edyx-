import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from './store';
import { StartScreen } from './components/StartScreen';
import { Editor } from './components/Editor';
import { Projects } from './components/Projects';
import { Result } from './components/Result';
import { Admin } from './components/Admin';
import { startAccount } from './account';
import { startAutosave } from './projects';
import { startPerf } from './perf';
import { onAIReady } from './ai';
import { installBack, onBack } from './back';
import { goHome } from './components/Editor';
import './styles.css';
// ligações da página pro motor de desenho (cópia leve no player, div dos vídeos)
import './proxy';
import './analysis/analyze';

function App() {
  const screen = useStore((s) => s.screen);
  const theme = useStore((s) => s.theme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#000000' : '#FFFFFF');
  }, [theme]);
  // voltar do celular/navegador: uma etapa pra trás (editor → projetos, resultado → editor, novo projeto → projetos)
  useEffect(() => onBack(() => {
    const st = useStore.getState();
    if (st.screen === 'editor') { void goHome(); return true; }
    if (st.screen === 'review') { st.setScreen('editor'); return true; }
    if (st.screen === 'start' || st.screen === 'admin') { st.setScreen('home'); return true; }
    if (st.screen === 'analyzing') return true; // lendo: fica (Cancelar na tela)
    return false;
  }), []);
  return screen === 'editor' ? <Editor /> : screen === 'review' ? <Result /> : screen === 'home' ? <Projects /> : screen === 'admin' ? <Admin /> : <StartScreen />;
}

startAccount();
startAutosave();
startPerf();
installBack();
// IA pela conta do Claude fica pronta um pouco depois de abrir: avisa a tela pra mostrar "IA ligada"
onAIReady(() => useStore.setState({ aiReady: true } as any));

createRoot(document.getElementById('root')!).render(<App />);

// para testes automáticos (não muda nada no app)
import * as analysis from './analysis/analyze';
if (typeof window !== 'undefined') (window as any).__edyxAnalysis = analysis;
