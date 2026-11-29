/**
 * «Оформление → Скачанное»: persistent history of everything downloaded/installed across
 * «Оформление» (D2PFX VPK catalog, custom VPK packs, GridStudio grids/backgrounds/arts,
 * Dota 2 menu backgrounds and fonts) with live installed status and 1-click re-install / open.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Clock,
  Download,
  FileArchive,
  Image,
  LayoutGrid,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  Trash2,
  Type,
  X,
} from '../glyphs';
import { useMemo, useState } from 'react';

import { api, asset } from '../../api/client';
import { fromDota, type DotaConfig } from '../../lib/grid/doc';
import { addGrids } from '../../state/grids';
import { useUi } from '../../state/ui';
import { ExternalLink } from '../ExternalLink';
import { PREFIX } from '../grid/GridFile';
import { Ti } from '../Icons';
import { Empty, ErrorBox, Loading, plural, Segmented } from '../ui';
import { takeBackgroundFile } from './BackgroundBuilder';
import { blocker, useModsStatus } from './ModsGate';

export interface DownloadEntry {
  id: string;
  kind: 'd2pfx' | 'pack' | 'background' | 'font' | 'grid' | 'workshop_bg' | 'art';
  ref_id: string;
  name: string;
  subtitle: string;
  author: string;
  size: number;
  preview: string;
  url: string;
  pack_ids: string[];
  active_pack_ids: string[];
  installed: boolean;
  ts: number;
  count: number;
}

type Filter = 'all' | 'vpk' | 'workshop' | 'look';

const KIND_META: Record<DownloadEntry['kind'], { label: string; group: Filter }> = {
  d2pfx: { label: 'Каталог VPK', group: 'vpk' },
  pack: { label: 'Свой VPK', group: 'vpk' },
  grid: { label: 'Сетка (GridStudio)', group: 'workshop' },
  workshop_bg: { label: 'Фон (GridStudio)', group: 'workshop' },
  art: { label: 'Арт (GridStudio)', group: 'workshop' },
  background: { label: 'Фон меню', group: 'look' },
  font: { label: 'Шрифт', group: 'look' },
};

const fmtSize = (n: number) =>
  n <= 0 ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} МБ` : `${Math.max(1, Math.round(n / 1e3))} КБ`;

const fmtTime = (ts: number) =>
  ts
    ? new Date(ts * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '';

function KindIcon({ kind }: { kind: DownloadEntry['kind'] }) {
  if (kind === 'd2pfx') return <Ti icon={Download} />;
  if (kind === 'pack') return <Ti icon={FileArchive} />;
  if (kind === 'grid') return <Ti icon={LayoutGrid} />;
  if (kind === 'art') return <Ti icon={Sparkles} />;
  if (kind === 'font') return <Ti icon={Type} />;
  if (kind === 'workshop_bg') return <Ti icon={Store} />;
  return <Ti icon={Image} />;
}

export function DownloadsTab() {
  const qc = useQueryClient();
  const setUi = useUi((s) => s.set);
  const enabled = useUi((s) => s.gameMods);
  const status = useModsStatus();
  const s = status.data;
  const block =
    blocker(s, enabled) ??
    (s && !s.usable ? 'В Доте стоит английская озвучка — смени язык озвучки для установки VPK.' : null);

  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const q = useQuery({
    queryKey: ['look-downloads'],
    queryFn: () => api<{ items: DownloadEntry[] }>('/look-downloads'),
    staleTime: 10_000,
  });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['look-downloads'] });
    void qc.invalidateQueries({ queryKey: ['game-mods'] });
  };

  const delMut = useMutation({
    mutationFn: (id: string) => api(`/look-downloads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => invalidate(),
  });

  const clearMut = useMutation({
    mutationFn: () => api('/look-downloads', { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      setNotice({ kind: 'ok', text: 'История скачиваний очищена (установленные в Доте моды не тронуты).' });
    },
  });

  const reinstallD2pfx = async (item: DownloadEntry) => {
    if (!item.ref_id) return;
    setBusyId(item.id);
    setNotice(null);
    try {
      await api(`/d2pfx/install/${encodeURIComponent(item.ref_id)}?accept=true`, { method: 'POST' });
      invalidate();
      setNotice({ kind: 'ok', text: `«${item.name}» снова установлен в Dota 2.` });
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyId(null);
    }
  };

  const uninstallItem = async (item: DownloadEntry) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      if (item.kind === 'background') {
        await api('/game-mods/remove', { body: { what: 'background' } });
      } else if (item.kind === 'font') {
        await api('/game-mods/remove', { body: { what: 'fonts' } });
      } else {
        for (const pid of item.active_pack_ids) {
          await api('/game-mods/remove', { body: { what: 'pack', id: pid } });
        }
      }
      invalidate();
      setNotice({ kind: 'ok', text: `«${item.name}» убран из Dota 2 (остался в «Скачанном»).` });
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyId(null);
    }
  };

  const reopenGrid = async (item: DownloadEntry) => {
    if (!item.ref_id) return;
    setBusyId(item.id);
    setNotice(null);
    try {
      const file = await api<{ configs: DotaConfig[] }>(`/workshop/grids/${encodeURIComponent(item.ref_id)}`);
      const grids = file.configs.map((c) => ({ ...fromDota(c, PREFIX), name: item.name }));
      addGrids(grids);
      setUi({ lookTab: 'grids' });
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyId(null);
    }
  };

  const reopenWorkshopBg = async (item: DownloadEntry) => {
    if (!item.ref_id) return;
    setBusyId(item.id);
    setNotice(null);
    try {
      const res = await fetch(asset(`/workshop-media/bg/${encodeURIComponent(item.ref_id)}/video.webm`));
      if (!res.ok) throw new Error('Не удалось скачать видео фона.');
      const blob = await res.blob();
      await takeBackgroundFile(new File([blob], `${item.name}.webm`, { type: 'video/webm' }));
      setUi({ lookTab: 'background' });
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyId(null);
    }
  };

  const items = q.data?.items ?? [];
  const filtered = useMemo(() => {
    const t = search.trim().toLowerCase();
    return items.filter((it) => {
      const meta = KIND_META[it.kind] ?? { label: it.kind, group: 'vpk' as Filter };
      if (filter !== 'all' && meta.group !== filter) return false;
      if (!t) return true;
      return (
        it.name.toLowerCase().includes(t) ||
        it.subtitle.toLowerCase().includes(t) ||
        it.author.toLowerCase().includes(t) ||
        meta.label.toLowerCase().includes(t)
      );
    });
  }, [items, filter, search]);

  const installedCount = items.filter((x) => x.installed).length;

  return (
    <div className="dl">
      <div className="panel__head">
        <div>
          <h2>
            <Ti icon={Clock} />
            Скачанное ({items.length})
          </h2>
          <p className="muted small" style={{ margin: '4px 0 0' }}>
            Всё, что ты скачивал и устанавливал в «Оформлении» (VPK-моды, фоны меню, шрифты, сетки GridStudio).
            {installedCount > 0 && ` Сейчас в Доте активно: ${installedCount}.`}
          </p>
        </div>
        <div className="row">
          <button className="btn btn--sm btn--ghost" onClick={() => void q.refetch()} title="Обновить список">
            <Ti icon={RefreshCw} />
            Обновить
          </button>
          {items.length > 0 && (
            <button
              className="btn btn--sm btn--ghost"
              onClick={() => clearMut.mutate()}
              disabled={clearMut.isPending}
              title="Очистить список истории (файлы в Доте не удаляются)"
            >
              <Ti icon={Trash2} />
              Очистить
            </button>
          )}
        </div>
      </div>

      <div className="dl__bar">
        <Segmented
          small
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `Всё · ${items.length}` },
            { value: 'vpk', label: 'VPK моды' },
            { value: 'workshop', label: 'GridStudio' },
            { value: 'look', label: 'Фон и шрифт' },
          ]}
        />
        <div className="dl__search glass glass--inset">
          <Ti icon={Search} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Найти в скачанном…"
            spellCheck={false}
          />
          {search && (
            <button type="button" className="dl__search-x" onClick={() => setSearch('')} aria-label="Очистить">
              <Ti icon={X} />
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className={`cfg__banner ${notice.kind === 'err' ? 'cfg__banner--err' : 'cfg__banner--ok'}`}>
          <Ti icon={notice.kind === 'err' ? X : Check} />
          <span>{notice.text}</span>
          <button className="cfg__banner-x" onClick={() => setNotice(null)} aria-label="Скрыть">
            ×
          </button>
        </div>
      )}

      {q.isPending ? (
        <Loading>Загружаю историю скачиваний…</Loading>
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : !filtered.length ? (
        <Empty>
          {items.length
            ? 'По этому фильтру ничего не нашлось.'
            : 'Пока пусто — всё, что ты скачаешь в «Каталоге VPK», «GridStudio», «Фоне меню», «Шрифте» или «Своих VPK», автоматически сохранится здесь.'}
        </Empty>
      ) : (
        <div className="dl__grid">
          {filtered.map((item) => {
            const meta = KIND_META[item.kind] ?? { label: item.kind, group: 'vpk' as Filter };
            const isBusy = busyId === item.id;
            return (
              <article key={item.id} className={`dl-card glass glass--inset ${item.installed ? 'is-installed' : ''}`}>
                <div className="dl-card__thumb">
                  {item.preview ? (
                    <img src={asset(item.preview)} alt="" loading="lazy" />
                  ) : (
                    <span className="dl-card__ico">
                      <KindIcon kind={item.kind} />
                    </span>
                  )}
                  <span className="dl-card__badge">{meta.label}</span>
                  {item.installed && (
                    <span className="dl-card__live">
                      <Ti icon={Check} />В Доте
                    </span>
                  )}
                </div>

                <div className="dl-card__body">
                  <b className="dl-card__title" title={item.name}>
                    {item.name}
                  </b>
                  <span className="small muted dl-card__meta">
                    {[
                      item.author,
                      item.subtitle,
                      fmtSize(item.size),
                      fmtTime(item.ts),
                      item.count > 1 ? `${item.count} ${plural(item.count, 'раз', 'раза', 'раз')}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>

                  <div className="dl-card__actions">
                    {item.kind === 'd2pfx' && !item.installed && item.ref_id && (
                      <button
                        className="btn btn--sm btn--accent"
                        disabled={!!block || isBusy}
                        title={block ?? 'Скачать и установить этот мод снова'}
                        onClick={() => void reinstallD2pfx(item)}
                      >
                        <Ti icon={Download} />
                        {isBusy ? 'Ставлю…' : 'Установить снова'}
                      </button>
                    )}

                    {item.installed && (
                      <button
                        className="btn btn--sm"
                        disabled={isBusy}
                        onClick={() => void uninstallItem(item)}
                        title="Убрать этот мод из папки Dota 2"
                      >
                        {isBusy ? 'Убираю…' : 'Убрать из Доты'}
                      </button>
                    )}

                    {item.kind === 'grid' && item.ref_id && (
                      <button className="btn btn--sm btn--accent" disabled={isBusy} onClick={() => void reopenGrid(item)}>
                        <Ti icon={LayoutGrid} />
                        {isBusy ? 'Открываю…' : 'В редактор'}
                      </button>
                    )}

                    {item.kind === 'workshop_bg' && item.ref_id && (
                      <button className="btn btn--sm btn--accent" disabled={isBusy} onClick={() => void reopenWorkshopBg(item)}>
                        <Ti icon={Image} />
                        {isBusy ? 'Загружаю…' : 'В Фон меню'}
                      </button>
                    )}

                    {item.kind === 'background' && !item.installed && (
                      <button className="btn btn--sm" onClick={() => setUi({ lookTab: 'background' })}>
                        Открыть Фон меню
                      </button>
                    )}

                    {item.kind === 'font' && !item.installed && (
                      <button className="btn btn--sm" onClick={() => setUi({ lookTab: 'font' })}>
                        Открыть Шрифт
                      </button>
                    )}

                    {item.url && (
                      <ExternalLink className="btn btn--sm btn--ghost" href={item.url}>
                        На сайте
                      </ExternalLink>
                    )}

                    <button
                      className="btn btn--sm btn--ghost dl-card__del"
                      title="Убрать из истории скачанного"
                      onClick={() => delMut.mutate(item.id)}
                    >
                      <Ti icon={Trash2} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
