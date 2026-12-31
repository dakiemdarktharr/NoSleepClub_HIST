import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon';
import { useLocale } from '../i18n';
export default function Modal({ title, children, onClose, drawer = false, locked = false }: { title: string; children: ReactNode; onClose: () => void; drawer?: boolean; locked?: boolean }) {
  const { t } = useLocale();
  const ref = useRef<HTMLElement>(null), close = useRef(onClose); close.current = onClose;
  const held = useRef(locked); held.current = locked;
  // Read before a field in the dialog takes the focus.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const shell = document.querySelector<HTMLElement>('.app-shell'); if (shell) shell.inert = true;
    const modal = ref.current; modal?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !held.current) close.current();
      if (event.key !== 'Tab') return;
      const items = [...(modal?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], summary') || [])].filter(item => item.offsetParent !== null);
      const first = items[0], last = items.at(-1);
      if (!items.length) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === modal)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === modal)) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { if (shell) shell.inert = false; document.removeEventListener('keydown', key);
      // The opener may be gone by now, hidden or switched off. The menu button is always there.
      for (const item of [opener, document.querySelector<HTMLElement>('.menu-button')]) { item?.focus({ preventScroll: true }); if (item && item !== document.body && document.activeElement === item) break; } };
  }, []);
  // A button that is switched off while the dialog works drops the focus.
  useEffect(() => { const focused = document.activeElement; if (!ref.current?.contains(focused) || focused?.matches(':disabled')) ref.current?.focus(); }, [locked]);
  return createPortal(<div className={`modal-backdrop ${drawer ? 'is-drawer' : ''}`} onClick={event => { if (event.target === event.currentTarget && !locked) onClose(); }}><section ref={ref} tabIndex={-1} className={`modal ${drawer ? 'drawer' : ''}`} role="dialog" aria-modal="true" aria-label={title}><div className="modal-heading"><h2>{title}</h2><button className="icon-button" aria-label={t('closeTitle', {title})} disabled={locked} onClick={onClose}><Icon name="close"/></button></div>{children}</section></div>, document.body);
}
