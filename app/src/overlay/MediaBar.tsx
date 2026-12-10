/**
 * Standalone overlay media player widget (`w-media`): shows real track cover art (from Windows
 * GSMTC), smooth directional cover/track swap animations, ambient rim tint matching the cover,
 * and zero-focus-loss track controls (Prev / Play-Pause / Next).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import type { CSSProperties } from 'react';
import { useRef, useState } from 'react';

import { api } from '../api/client';

interface MediaNow {
  available: boolean;
  playing: boolean;
  title: string;
  artist: string;
  source: string;
  cover?: string;
  cover_hash?: string;
  accent?: string;
}

function sourceAccent(source: string): string {
  const s = source.toLowerCase();
  if (s.includes('soundcloud')) return '#ff7328';
  if (s.includes('spotify')) return '#26d468';
  if (s.includes('яндекс') || s.includes('yandex')) return '#ffcc38';
  return '#68a4ff';
}

const artVariants = {
  enter: (d: number) => ({ opacity: 0, x: d * 18, scale: 0.86 }),
  center: { opacity: 1, x: 0, scale: 1 },
  exit: (d: number) => ({ opacity: 0, x: d * -18, scale: 0.86 }),
};

const metaVariants = {
  enter: (d: number) => ({ opacity: 0, x: d * 14 }),
  center: { opacity: 1, x: 0 },
  exit: (d: number) => ({ opacity: 0, x: d * -14 }),
};

export function MediaWidget() {
  const qc = useQueryClient();
  const [dir, setDir] = useState<1 | -1>(1);
  const [swapPulse, setSwapPulse] = useState(0);
  const lastDir = useRef<1 | -1>(1);

  const q = useQuery({
    queryKey: ['media-now'],
    queryFn: () => api<MediaNow>('/media/now'),
    refetchInterval: 2200,
    staleTime: 1400,
    retry: false,
  });

  const ctrl = useMutation({
    mutationFn: (action: 'prev' | 'toggle' | 'next') =>
      api<{ ok: boolean; playing: boolean }>('/media/control', { method: 'POST', body: { action } }),
    onMutate: (action) => {
      if (action === 'next' || action === 'prev') {
        const d: 1 | -1 = action === 'next' ? 1 : -1;
        lastDir.current = d;
        setDir(d);
        setSwapPulse((n) => n + 1);
      }
    },
    onSuccess: (res, action) => {
      if (action === 'toggle') {
        qc.setQueryData<MediaNow>(['media-now'], (old) => (old ? { ...old, playing: res.playing } : old));
      }
      // Refresh promptly twice so cover art and title arrive right after the player switches tracks
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['media-now'] }), 420);
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['media-now'] }), 1100);
    },
  });

  const m = q.data;
  const playing = !!m?.playing;
  const hasTrack = !!(m?.title?.trim() || m?.artist?.trim());
  const title = m?.title?.trim() || 'SoundCloud / Музыка';
  const artist = m?.artist?.trim() || (m?.source ? m.source : 'Включи трек в браузере');
  const source = m?.source?.trim() || '';
  const cover = m?.cover || '';
  const accent = m?.accent || sourceAccent(source);
  const trackKey = hasTrack ? `${m?.title ?? ''}|${m?.artist ?? ''}` : `idle-${swapPulse}`;
  const coverKey = cover ? (m?.cover_hash || trackKey) : `art-${trackKey}`;

  return (
    <div
      className={`wg-media ${playing ? 'is-playing' : ''} ${cover ? 'has-cover' : ''}`}
      style={{ '--media-accent': accent } as CSSProperties}
      title={`${title}${artist ? ` — ${artist}` : ''}`}
    >
      <div className="wg-media__glow" aria-hidden />

      <div className="wg-media__art">
        <AnimatePresence initial={false} custom={dir}>
          <motion.div
            key={coverKey}
            custom={dir}
            variants={artVariants}
            initial="enter"
            animate="center"
            exit="exit"
            className="wg-media__art-inner"
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
          >
            {cover ? (
              <img className="wg-media__cover" src={cover} alt="" draggable={false} />
            ) : (
              <div className="wg-media__fallback" aria-hidden>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 18V5l12-2v13" />
                  <circle cx="6" cy="18" r="3" />
                  <circle cx="18" cy="16" r="3" />
                </svg>
              </div>
            )}
          </motion.div>
        </AnimatePresence>

        {playing && (
          <span className="wg-media__eq" aria-hidden>
            <i />
            <i />
            <i />
          </span>
        )}
      </div>

      <div className="wg-media__meta">
        <AnimatePresence initial={false} custom={dir}>
          <motion.div
            key={trackKey}
            custom={dir}
            variants={metaVariants}
            initial="enter"
            animate="center"
            exit="exit"
            className="wg-media__meta-in"
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          >
            <b className="wg-media__title">{title}</b>
            <span className="wg-media__sub">
              {artist}
              {source && source !== 'Медиа' && source !== 'Браузер' && m?.artist && source !== m.artist ? ` · ${source}` : ''}
            </span>
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="wg-media__btns">
        <button
          type="button"
          className="wg-media__btn"
          title="Предыдущий трек"
          aria-label="Предыдущий трек"
          disabled={ctrl.isPending}
          onClick={() => ctrl.mutate('prev')}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <path d="M6 6h2v12H6zm3.5 6 8.5 6V6z" />
          </svg>
        </button>
        <button
          type="button"
          className={`wg-media__btn wg-media__btn--play ${playing ? 'is-on' : ''}`}
          title={playing ? 'Пауза' : 'Воспроизвести'}
          aria-label={playing ? 'Пауза' : 'Воспроизвести'}
          disabled={ctrl.isPending}
          onClick={() => ctrl.mutate('toggle')}
        >
          <AnimatePresence initial={false} mode="wait">
            {playing ? (
              <motion.svg
                key="pause"
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden
                initial={{ opacity: 0, scale: 0.65 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.65 }}
                transition={{ duration: 0.14 }}
              >
                <path d="M6 5h4v14H6zm8 0h4v14h-4z" />
              </motion.svg>
            ) : (
              <motion.svg
                key="play"
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden
                initial={{ opacity: 0, scale: 0.65 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.65 }}
                transition={{ duration: 0.14 }}
              >
                <path d="M8 5v14l11-7z" />
              </motion.svg>
            )}
          </AnimatePresence>
        </button>
        <button
          type="button"
          className="wg-media__btn"
          title="Следующий трек"
          aria-label="Следующий трек"
          disabled={ctrl.isPending}
          onClick={() => ctrl.mutate('next')}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z" />
          </svg>
        </button>
      </div>
    </div>
  );
}
