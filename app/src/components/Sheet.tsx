/** A glass sheet over the page (full lane analysis and the like). Esc or a click outside closes it. */
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { useCalmMotion } from '../lib/useCalmMotion';
import { IconClose } from './Icons';

export function Sheet({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean }) {
  const calm = useCalmMotion();
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  return createPortal(
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className="sheet"
          onPointerDown={(e) => e.target === e.currentTarget && onClose()}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: calm ? 0 : 0.16 }}
        >
          <motion.div
            className={`sheet__card glass glass--strong ${wide ? 'sheet__card--wide' : ''}`}
            role="dialog"
            aria-modal
            initial={{ y: 14, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 8, opacity: 0 }}
            transition={{ duration: calm ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="sheet__head">
              <h2>{title}</h2>
              <button className="winbtn" aria-label="Закрыть" onClick={onClose}>
                <IconClose />
              </button>
            </div>
            <div className="sheet__body">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
