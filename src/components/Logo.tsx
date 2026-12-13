/** Logo Edyx (A2 · Corte suave). `animate` roda a animação final uma vez: letras se juntam e o corte acontece. */
export function Logo({ size = 28, animate = false }: { size?: number; animate?: boolean }) {
  const letters = 'edyx'.split('').map((ch, i) => (
    <span key={i} className={`l l${i + 1}`}>{ch}</span>
  ));
  return (
    <span className={`logo${animate ? ' animate' : ''}`} style={{ fontSize: size, letterSpacing: `${-0.045 * size}px` }} role="img" aria-label="Edyx">
      <span className="half top" aria-hidden="true">{letters}</span>
      <span className="half bot" aria-hidden="true">{letters}</span>
      <span className="cut" aria-hidden="true" />
    </span>
  );
}
