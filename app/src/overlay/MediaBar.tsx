/**
 * Compact in-game overlay media bar: shows the current track from SoundCloud (or any Windows media
 * player / browser) via GSMTC and switches tracks (Prev / Play-Pause / Next) with zero focus loss.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '../api/client';

interface MediaNow {
  available: boolean;
  playing: boolean;
  title: string;
  artist: string;
  source: string;
}

export function MediaBar() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['media-now'],
    queryFn: () => api<MediaNow>('/media/now'),
    refetchInterval: 3500,
    staleTime: 2000,
    retry: false,
  });
  const ctrl = useMutation({
    mutationFn: (action: 'prev' | 'toggle' | 'next') =>
      api<{ ok: boolean; playing: boolean }>('/media/control', { method: 'POST', body: { action } }),
    onSuccess: (res, action) => {
      if (action === 'toggle') {
        qc.setQueryData<MediaNow>(['media-now'], (old) => (old ? { ...old, playing: res.playing } : old));
      }
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['media-now'] }), 550);
    },
  });

  const m = q.data;
  const playing = !!m?.playing;
  const title = m?.title?.trim() || 'SoundCloud / Музыка';
  const artist = m?.artist?.trim() || (m?.source ? m.source : 'Управление треками');

  return (
    <div className={`ov-media ${playing ? 'is-playing' : ''}`} title={`${title}${artist ? ` — ${artist}` : ''}`}>
      <div className="ov-media__eq" aria-hidden>
        {playing ? (
          <>
            <i />
            <i />
            <i />
          </>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 18V5l12-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="16" r="3" />
          </svg>
        )}
      </div>
      <div className="ov-media__meta">
        <b className="ov-media__title">{title}</b>
        <span className="ov-media__sub">
          {artist}
          {m?.source && m.artist && m.source !== m.artist ? ` · ${m.source}` : ''}
        </span>
      </div>
      <div className="ov-media__btns">
        <button
          type="button"
          className="ov-media__btn"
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
          className="ov-media__btn ov-media__btn--play"
          title={playing ? 'Пауза' : 'Воспроизвести'}
          aria-label={playing ? 'Пауза' : 'Воспроизвести'}
          disabled={ctrl.isPending}
          onClick={() => ctrl.mutate('toggle')}
        >
          {playing ? (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M6 5h4v14H6zm8 0h4v14h-4z" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="ov-media__btn"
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
