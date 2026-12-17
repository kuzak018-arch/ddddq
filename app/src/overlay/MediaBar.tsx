/**
 * Standalone overlay media player widget (`w-media`): shows real track cover art (from Windows
 * GSMTC), smooth directional cover/track swap animations, ambient rim tint matching the cover,
 * and zero-focus-loss track controls (Prev / Play-Pause / Next).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { AnimatePresence, motion } from 'motion/react';
import type { CSSProperties } from 'react';
import { useEffect, useRef, useState } from 'react';

import { api } from '../api/client';
import { adjustMusic, musicVolumeAvailable, type MusicLevel } from '../lib/hud';
import { useUi } from '../state/ui';

interface MediaNow {
  available: boolean;
  playing: boolean;
  title: string;
  artist: string;
  source: string;
  app_id?: string;
  album?: string;
  status?: number;
  cover?: string;
  cover_hash?: string;
  accent?: string;
  volume?: number;
  muted?: boolean;
  volume_scope?: 'app' | 'system' | 'none';
  volume_app?: string;
}

type Playback = { ok: boolean; playing: boolean };
type MediaVolume = Pick<MediaNow, 'volume' | 'muted' | 'volume_scope' | 'volume_app'>;

async function readMedia(previous?: MediaNow): Promise<MediaNow> {
  if (!isTauri()) return api<MediaNow>('/media/now');
  const known = previous?.cover ? previous.cover_hash : undefined;
  const track = await invoke<MediaNow>('media_now', { known: known ?? null });
  if (known && track.cover_hash === known) track.cover = previous?.cover;
  if (!track.app_id) return track;
  // A missing audio endpoint must not hide an otherwise usable player.
  const volume = await api<MediaVolume>('/media/volume?app_id=' + encodeURIComponent(track.app_id))
    .catch(() => ({ volume_scope: 'none' as const }));
  return { ...track, ...volume };
}

async function sendMedia(action: 'prev' | 'toggle' | 'next') {
  const result = isTauri()
    ? await invoke<Playback>('media_control', { action: action === 'toggle' ? 'play_pause' : action })
    : await api<Playback>('/media/control', { body: { action } });
  if (!result.ok) throw new Error('Плеер отклонил команду');
  return result;
}

function sourceAccent(source: string): string {
  const s = source.toLowerCase();
  if (s.includes('soundcloud')) return '#ff7328';
  if (s.includes('spotify')) return '#26d468';
  if (s.includes('яндекс') || s.includes('yandex')) return '#ffcc38';
  return 'var(--accent)';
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
  const compact = useUi((s) => !!s.overlay.mediaCompact);
  const [hovered, setHovered] = useState(false);
  const [dir, setDir] = useState<1 | -1>(1);
  const [optimistic, setOptimistic] = useState<MusicLevel | null>(null);
  const local = useRef<MusicLevel | null>(null);
  const volTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const q = useQuery({
    queryKey: ['media-now'],
    queryFn: () => readMedia(qc.getQueryData<MediaNow>(['media-now'])),
    refetchInterval: isTauri() ? 1200 : 2200,
    staleTime: 800,
    retry: false,
  });

  const m = q.data;
  const canAdjust = !!m?.available && !!m.volume_app && musicVolumeAvailable(m.volume_scope, m.volume) && !q.isError;
  const session = canAdjust ? m?.volume_app ?? '' : null;
  const current = optimistic ?? { percent: Math.round((m?.volume ?? 0) * 100), muted: !!m?.muted };
  const volPct = current.percent;
  const muted = current.muted || volPct === 0;
  const shownVol = muted ? 0 : volPct;

  useEffect(() => {
    local.current = null;
    setOptimistic(null);
    return () => {
      if (volTimer.current) clearTimeout(volTimer.current);
      local.current = null;
    };
  }, [session]);

  // Serialize writes. Coalesce a drag and always submit the final level together with
  // its mute state, even when the user clicks mute before the debounce expires.
  const volume = useMutation({
    scope: { id: 'media-volume' },
    mutationFn: async (level: MusicLevel) => {
      if (local.current !== level) return;
      const res = await api<MediaVolume>(
        '/media/volume', { body: { app: session, volume: level.percent / 100, muted: level.muted } },
      );
      if (!musicVolumeAvailable(res.volume_scope, res.volume)) throw new Error('Нет аудиосессии плеера');
      return res;
    },
    onSuccess: (res, level) => {
      if (!res || local.current !== level) return;
      qc.setQueryData<MediaNow>(['media-now'], (old) =>
        old && old.volume_app === session ? { ...old, volume: res.volume, muted: res.muted } : old,
      );
    },
    onSettled: (_, error, level) => {
      if (local.current !== level) return;
      local.current = null;
      setOptimistic(null);
      if (error) void qc.invalidateQueries({ queryKey: ['media-now'] });
    },
  });

  const setVolume = (action: Parameters<typeof adjustMusic>[1]) => {
    if (!canAdjust) return;
    const level = adjustMusic(local.current ?? current, action);
    local.current = level;
    setOptimistic(level);
    if (volTimer.current) clearTimeout(volTimer.current);
    if (action === 'toggle') volume.mutate(level);
    else volTimer.current = setTimeout(() => volume.mutate(level), 45);
  };

  const ctrl = useMutation({
    mutationFn: sendMedia,
    onMutate: (action) => {
      if (action === 'next' || action === 'prev') {
        const d: 1 | -1 = action === 'next' ? 1 : -1;
        setDir(d);
      }
    },
    onSuccess: (res, action) => {
      if (action === 'toggle') {
        qc.setQueryData<MediaNow>(['media-now'], (old) => (old ? { ...old, playing: res.playing } : old));
      }
    },
  });

  // GSMTC publishes metadata after the control response. Retire both delayed
  // refreshes on a second action or when the player window is closed.
  useEffect(() => {
    if (!ctrl.isSuccess) return;
    const refresh = () => void qc.invalidateQueries({ queryKey: ['media-now'] });
    const first = setTimeout(refresh, 520);
    const second = setTimeout(refresh, 1200);
    return () => { clearTimeout(first); clearTimeout(second); };
  }, [ctrl.isSuccess, ctrl.submittedAt, qc]);

  const playing = !!m?.available && !!m.playing;
  const hasTrack = !!(m?.title?.trim() || m?.artist?.trim());
  const title = q.isError ? 'Плеер недоступен' : m?.title?.trim() || 'Музыка';
  const artist = q.isError ? 'Повторяю подключение…' : m?.artist?.trim() || m?.source || 'Включи трек в браузере';
  const source = m?.source?.trim() || '';
  const cover = m?.cover || '';
  const accent = m?.accent || sourceAccent(source);
  const trackKey = hasTrack ? JSON.stringify([source, title, artist]) : 'idle';
  const coverKey = cover ? (m?.cover_hash || trackKey) : `art-${trackKey}`;
  const volHint = !canAdjust
    ? 'Громкость доступна, когда Windows обнаружит аудиосессию плеера'
    : volume.isError ? 'Не удалось изменить громкость. Попробуй ещё раз'
    : `Громкость музыки${session ? ' (' + session + ')' : ''} · колёсико мыши`;

  const onWheel = (e: React.WheelEvent) => {
    if (!e.deltaY || e.ctrlKey || !canAdjust) return;
    setVolume(e.deltaY < 0 ? 'up' : 'down');
  };

  const toggleCompact = () => {
    const ui = useUi.getState();
    ui.set({ overlay: { ...ui.overlay, mediaCompact: !ui.overlay.mediaCompact } });
  };

  const collapsedNow = compact && !hovered;

  return (
    <div
      className={`wg-media ${playing ? 'is-playing' : ''} ${cover ? 'has-cover' : ''} ${collapsedNow ? 'is-compact' : ''}`}
      style={{ '--media-accent': accent } as CSSProperties}
      title={ctrl.isError ? 'Не удалось переключить трек' : `${title} — ${artist}`}
      onWheel={onWheel}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="wg-media__glow" aria-hidden />

      <div className="wg-media__top">
        <div
          className="wg-media__art"
          onClick={collapsedNow ? toggleCompact : undefined}
          title={collapsedNow ? `${title} — наведи или кликни, чтобы раскрыть` : undefined}
        >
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

      <div className="wg-media__vol" title={volHint}>
        <button
          type="button"
          className={`wg-media__mute ${muted || volPct === 0 ? 'is-muted' : ''}`}
          title={!canAdjust ? volHint : muted ? 'Включить звук музыки' : 'Заглушить музыку'}
          aria-label={muted ? 'Включить звук музыки' : 'Заглушить музыку'}
          disabled={!canAdjust}
          onClick={() => setVolume('toggle')}
        >
          {muted || volPct === 0 ? (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M11 5 6 9H2v6h4l5 4z" />
              <path d="m22 9-6 6M16 9l6 6" />
            </svg>
          ) : volPct < 50 ? (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M11 5 6 9H2v6h4l5 4z" />
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M11 5 6 9H2v6h4l5 4z" />
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
            </svg>
          )}
        </button>
        <input
          type="range"
          className="wg-media__slider"
          min={0}
          max={100}
          step={1}
          disabled={!canAdjust}
          value={canAdjust ? shownVol : 0}
          aria-label={volHint}
          style={{ '--vol': `${canAdjust ? shownVol : 0}%` } as CSSProperties}
          onChange={(e) => setVolume(Number(e.target.value))}
        />
        <span className="wg-media__pct">{!canAdjust ? '—' : muted ? 'выкл' : `${volPct}%`}</span>
        <button
          type="button"
          className={`wg-media__compact-btn ${compact ? 'is-on' : ''}`}
          title={compact ? 'Всегда держать раскрытым' : 'Компактный режим: сворачивать в обложку до наведения'}
          aria-label={compact ? 'Всегда держать раскрытым' : 'Компактный режим'}
          aria-pressed={compact}
          onClick={toggleCompact}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            {compact ? <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /> : <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" />}
          </svg>
        </button>
      </div>
    </div>
  );
}
