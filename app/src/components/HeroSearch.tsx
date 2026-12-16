import { AnimatePresence, motion } from 'motion/react';
import { forwardRef, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { asset } from '../api/client';
import { useHeroes } from '../api/hooks';
import type { Hero } from '../api/types';
import { heroResultIndex, heroSearchPlacement } from '../lib/heroSearch';
import { searchHeroes } from '../lib/search';
import { useCalmMotion } from '../lib/useCalmMotion';
import { AttrIcon } from './DotaIcons';
import { IconSearch } from './Icons';

export interface HeroSearchHandle {
  focus: () => void;
}

interface Props {
  placeholder?: string;
  /** Heroes that can't be picked (already taken / banned): shown dimmed, skipped by Enter. */
  unavailable?: Set<number>;
  onPick: (hero: Hero, mods: { shift: boolean; alt: boolean }) => void;
  hint?: string;
  compact?: boolean;
}

export const HeroSearch = forwardRef<HeroSearchHandle, Props>(function HeroSearch(
  { placeholder = 'Герой: «ам», «пудж», «вр»…', unavailable, onPick, hint, compact },
  ref,
) {
  const { data, isPending, isError } = useHeroes();
  const calm = useCalmMotion();
  const listId = useId();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<ReturnType<typeof heroSearchPlacement> | null>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }));

  const results = useMemo(() => searchHeroes(data?.heroes ?? [], q, 10), [data?.heroes, q]);
  const pickable = (h: Hero) => !unavailable?.has(h.id);
  const selected = heroResultIndex(results, unavailable, active);
  const showList = open && q.trim().length > 0;

  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!showList || !field) return;
    const place = (event?: Event) => {
      if (event?.target === list.current) return;
      const r = field.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) {
        input.current?.blur();
        return;
      }
      setCoords(heroSearchPlacement(r, window.innerWidth, window.innerHeight));
    };
    place();
    const observer = new ResizeObserver(() => place());
    observer.observe(field);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [showList]);

  useLayoutEffect(() => {
    if (showList && selected >= 0) list.current?.children[selected]?.scrollIntoView({ block: 'nearest' });
  }, [showList, selected, q]);

  const pick = (h: Hero | undefined, mods = { shift: false, alt: false }) => {
    if (!h || !pickable(h)) return;
    onPick(h, mods);
    setQ('');
    setActive(0);
  };

  return (
    <div className={`hero-search ${compact ? 'hero-search--compact' : ''}`}>
      <div ref={fieldRef} className="hero-search__field glass glass--inset">
        <IconSearch />
        <input
          ref={input}
          aria-label={placeholder}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={showList ? listId : undefined}
          aria-activedescendant={showList && selected >= 0 ? `${listId}-${selected}` : undefined}
          autoComplete="off"
          value={q}
          placeholder={placeholder}
          spellCheck={false}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setActive(heroResultIndex(results, unavailable, selected, e.key === 'ArrowDown' ? 1 : -1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              pick(results[selected], { shift: e.shiftKey, alt: e.altKey });
            } else if (e.key === 'Escape') {
              setQ('');
              setActive(0);
              input.current?.blur();
            }
            e.stopPropagation();
          }}
        />
        {hint && !q && <kbd className="hero-search__kbd">{hint}</kbd>}
      </div>
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence initial={false}>
            {showList && coords && (
              <motion.div
                className="hero-search__list hero-search__list--portal glass glass--strong"
                initial={calm ? false : { opacity: 0, y: coords.bottom == null ? -4 : 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: calm ? 0 : 0.13, ease: 'easeOut' }}
                style={{
                  position: 'fixed',
                  top: coords.top ?? 'auto',
                  bottom: coords.bottom ?? 'auto',
                  left: coords.left,
                  width: coords.width,
                  right: 'auto',
                  zIndex: 9999,
                }}
              >
                <ul ref={list} id={listId} role="listbox" aria-label="Герои" className="hero-search__scroll" style={{ maxHeight: coords.maxHeight }}>
                  {results.length === 0 && (
                    <li className="hero-search__none" role="option" aria-disabled aria-selected={false}>
                      {isPending ? 'Загружаю героев…' : isError ? 'Не удалось загрузить героев' : 'Герой не найден'}
                    </li>
                  )}
                  {results.map((h, i) => (
                    <li
                      key={h.id}
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={i === selected}
                      aria-disabled={!pickable(h)}
                      className={`hero-search__row ${i === selected ? 'is-active' : ''} ${pickable(h) ? '' : 'is-taken'}`}
                      onMouseMove={() => { if (pickable(h) && selected !== i) setActive(i); }}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        if (e.button === 0) pick(h, { shift: e.shiftKey, alt: e.altKey });
                      }}
                    >
                      <img src={asset(h.icon)} alt="" />
                      <AttrIcon attr={h.attr} size={14} />
                      <span className="hero-search__name">{h.name}</span>
                      <span className="hero-search__ru">{h.ru[0]}</span>
                      {!pickable(h) && <span className="hero-search__tag">занят</span>}
                    </li>
                  ))}
                </ul>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </div>
  );
});
