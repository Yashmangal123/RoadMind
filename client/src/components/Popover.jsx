import { useEffect, useRef } from 'react';

/** Dismiss on outside press / Escape; Escape returns focus to the opener. Arrow keys move between menu items. */
export function useDismiss(open, onClose, anchorRef) {
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e) => { if (box.current && !box.current.contains(e.target) && !anchorRef.current?.contains(e.target)) onClose(); };
    const key = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); anchorRef.current?.focus(); }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && box.current) {
        const items = [...box.current.querySelectorAll('[role="menuitem"]')]; if (!items.length) return;
        e.preventDefault(); const i = items.indexOf(document.activeElement);
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      }
    };
    document.addEventListener('pointerdown', down); document.addEventListener('keydown', key, true);
    const t = setTimeout(() => box.current?.querySelector('[role="menuitem"]')?.focus(), 0);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key, true); clearTimeout(t); };
  }, [open, onClose, anchorRef]);
  return box;
}
