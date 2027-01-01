import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { animate, stagger } from 'motion';
import { CloudDragon } from './Ornament';
const PLEATS = 5;
/** The page transition: five pleats of a paper screen unfold shut over the old view, then fold away. */
export function useFold() {
  const screen = useRef<HTMLDivElement>(null), token = useRef(0), waiting = useRef(false), [folding, setFolding] = useState(false);
  const fold = useCallback(async (change: () => void) => {
    const id = ++token.current, host = screen.current;
    if (!host || matchMedia('(prefers-reduced-motion: reduce)').matches) { change(); return; }
    const pleats = [...host.querySelectorAll<HTMLElement>('i')], art = host.querySelector('svg')!;
    host.style.visibility = 'visible'; setFolding(true); waiting.current = true;
    try {
      animate(art, { opacity: [0, 1] }, { duration: .2, delay: .16 });
      await animate(pleats, { transform: pleats.flatMap((_, i) => i ? [] : ['rotateY(-92deg)', 'rotateY(0deg)']) }, { duration: .28, delay: stagger(.035), ease: [.3, 0, .2, 1] });
      if (id !== token.current) return; // a newer choice took over
      waiting.current = false; change(); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      animate(art, { opacity: 0 }, { duration: .1 });
      await animate(pleats, { transform: ['rotateY(0deg)', 'rotateY(92deg)'] }, { duration: .3, delay: stagger(.035), ease: [.5, 0, .3, 1] });
    } finally { if (id === token.current) { host.style.visibility = 'hidden'; setFolding(false); } }
  }, []);
  // Back is the newer choice: the one still waiting is dropped and the screen goes away.
  useEffect(() => {
    const back = () => { if (!waiting.current) return; token.current++; waiting.current = false; screen.current!.style.visibility = 'hidden'; setFolding(false); };
    addEventListener('popstate', back); return () => removeEventListener('popstate', back);
  }, []);
  const screenNode: ReactNode = <div className="fold-screen" ref={screen} aria-hidden="true">{Array.from({ length: PLEATS }, (_, i) => <i key={i}/>)}<CloudDragon/></div>;
  /** waiting: a view was chosen but the screen has not closed over the old one yet. */
  return { fold, folding, waiting, screen: screenNode };
}
