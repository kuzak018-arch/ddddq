/**
 * «Оформление → Каталог VPK»: community VPK mods from Dota2PornFxWeb
 * (https://h6rd.github.io/Dota2PornFxWeb/) — browse by category/search, preview images cached
 * through our backend, and download + install single-file VPK / ZIP mods with SHA-256 verification
 * straight into Dota's voice language folder (game_mods/install.py).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, FileArchive, Flame, RefreshCw, Search, Sparkles } from '../glyphs';
import { useState, type ReactNode } from 'react';

import { api, asset } from '../../api/client';
import { useUi } from '../../state/ui';
import { ExternalLink } from '../ExternalLink';
import { Ti } from '../Icons';
import { Empty, ErrorBox, Loading, Segmented } from '../ui';
import { blocker, useModsStatus } from './ModsGate';

type Sort = 'downloads' | 'new' | 'name';

interface Category {
  id: string;
  label: string;
  count: number;
}

interface CatalogMeta {
  site: string;
  total: number;
  categories: Category[];
  fetched: number | null;
  stale: boolean;
}

interface ModItem {
  id: string;
  name: string;
  category: string;
  category_label: string;
  group: string | null;
  author: string;
  date: number;
  downloads: number;
  size: number;
  sha256: string | null;
  file: string;
  has_preview: boolean;
  tags: string[];
}

interface InstallResult {
  installed?: { id: string; name: string; path: string; files: number }[];
  errors?: string[];
  id: string;
  name: string;
  path: string;
  files: number;
  overlaps: { pack: string; files: number; example: string }[];
  mod_id: string;
  mod_name: string;
}

const SORTS: { value: Sort; label: ReactNode }[] = [
  { value: 'downloads', label: <><Ti icon={Flame} />Популярные</> },
  { value: 'new', label: <><Ti icon={Sparkles} />Новые</> },
  { value: 'name', label: 'А–Я' },
];

const fmtSize = (n: number) =>
  n <= 0 ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} МБ` : `${Math.max(1, Math.round(n / 1e3))} КБ`;
const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

export function D2PfxCatalog() {
  const enabled = useUi((s) => s.gameMods);
  const status = useModsStatus();
  const s = status.data;
  const qc = useQueryClient();

  const [category, setCategory] = useState('');
  const [searchText, setSearchText] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('downloads');
  const [pages, setPages] = useState(1);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<InstallResult | null>(null);

  const block =
    blocker(s, enabled) ??
    (s && !s.usable ? 'Дота не читает папку английской озвучки — поставь другой язык озвучки в Доте (подробно выше).' : null);

  const meta = useQuery({
    queryKey: ['d2pfx-meta'],
    queryFn: () => api<CatalogMeta>('/d2pfx/meta'),
    staleTime: 10 * 60_000,
    retry: false,
  });

  const list = useQuery({
    queryKey: ['d2pfx-mods', category, query, sort, pages],
    queryFn: async () => {
      const qs = (p: number) =>
        new URLSearchParams({
          category,
          q: query,
          sort,
          page: String(p),
          limit: '24',
        }).toString();
      const res = await Promise.all(
        Array.from({ length: pages }, (_, i) =>
          api<{ items: ModItem[]; total: number; has_more: boolean; stale: boolean }>(`/d2pfx/mods?${qs(i + 1)}`),
        ),
      );
      return {
        items: res.flatMap((x) => x.items),
        total: res[0]?.total ?? 0,
        has_more: res[res.length - 1]?.has_more ?? false,
        stale: res.some((x) => x.stale),
      };
    },
    staleTime: 5 * 60_000,
    retry: false,
  });

  const refresh = useMutation({
    mutationFn: () => api<CatalogMeta>('/d2pfx/meta?force=true'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['d2pfx-meta'] });
      qc.invalidateQueries({ queryKey: ['d2pfx-mods'] });
    },
  });

  const install = useMutation({
    mutationFn: async (mod: ModItem) => {
      setInstallingId(mod.id);
      setNotice(null);
      return api<InstallResult>(`/d2pfx/install/${mod.id}?accept=true`, { method: 'POST' });
    },
    onSuccess: (res) => {
      setNotice(res);
      qc.invalidateQueries({ queryKey: ['game-mods'] });
    },
    onSettled: () => setInstallingId(null),
  });

  const installedNames = new Set((s?.packs ?? []).map((p) => p.name.toLowerCase()));
  const isInstalled = (m: ModItem) =>
    installedNames.has(`${m.name} (${m.category_label})`.toLowerCase()) || installedNames.has(m.name.toLowerCase());

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setQuery(searchText.trim());
    setPages(1);
  };

  return (
    <div className="d2pfx">
      <div className="panel__head panel__head--wrap">
        <h2>
          <Ti icon={FileArchive} />
          Каталог VPK · Dota2PornFx
        </h2>
        <div className="row">
          {meta.data && <span className="muted small">{meta.data.total.toLocaleString('ru')} модов</span>}
          <ExternalLink href={meta.data?.site ?? 'https://h6rd.github.io/Dota2PornFxWeb/'} className="btn btn--sm btn--ghost">
            Открыть сайт
          </ExternalLink>
          <button
            className="btn btn--sm"
            title="Обновить каталог с GitHub"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            <Ti icon={RefreshCw} />
            Обновить
          </button>
        </div>
      </div>

      <p className="hint">
        Сообщество модов <ExternalLink href="https://h6rd.github.io/Dota2PornFxWeb/">Dota2PornFxWeb</ExternalLink>: скины героев,
        шейдеры, ландшафты, HUD, крипы, музыка и эффекты. Мод скачивается напрямую из их релизов GitHub с проверкой SHA-256 и
        ставится как <code>pakNN_dir.vpk</code> — файлы Доты не меняются, убрать можно в «Свои VPK» или кнопкой «Убрать всё».
      </p>

      {block && <p className="warn small">{block}</p>}

      {install.error && <ErrorBox error={install.error} />}
      {notice && (
        <div className="d2pfx__notice glass glass--inset small">
          {(notice.installed ?? [notice]).map((x) => (
            <p key={x.id} className="c-good">
              <Ti icon={Check} />
              <b>{notice.mod_name}</b> установлен как <code>{fileName(x.path)}</code> · {x.files} файлов. Запусти Доту — мод подхватится.
            </p>
          ))}
          {notice.errors?.map((e) => (
            <p key={e} className="warn">{e}</p>
          ))}
          {notice.overlaps.map((o) => (
            <p key={o.pack} className="warn">
              Пересекается с {o.pack} ({o.files} файлов, например <code>{o.example}</code>): в игре сработает один из них.
            </p>
          ))}
        </div>
      )}

      <div className="d2pfx__bar">
        <form className="d2pfx__search" onSubmit={submitSearch}>
          <Ti icon={Search} />
          <input
            className="input"
            value={searchText}
            placeholder="Поиск мода, героя или автора…"
            onChange={(e) => setSearchText(e.target.value)}
          />
          <button className="btn btn--sm" type="submit">Найти</button>
          {query && (
            <button
              className="btn btn--sm btn--ghost"
              type="button"
              onClick={() => {
                setSearchText('');
                setQuery('');
                setPages(1);
              }}
            >
              Сбросить
            </button>
          )}
        </form>
        <Segmented
          small
          value={sort}
          onChange={(v) => {
            setSort(v);
            setPages(1);
          }}
          options={SORTS}
        />
      </div>

      {meta.data && (
        <div className="d2pfx__cats">
          <button
            className={`chip ${category === '' ? 'is-on' : ''}`}
            onClick={() => {
              setCategory('');
              setPages(1);
            }}
          >
            Все <small>{meta.data.total}</small>
          </button>
          {meta.data.categories.map((c) => (
            <button
              key={c.id}
              className={`chip ${category === c.id ? 'is-on' : ''}`}
              onClick={() => {
                setCategory(c.id);
                setPages(1);
              }}
            >
              {c.label} <small>{c.count}</small>
            </button>
          ))}
        </div>
      )}

      {meta.error && <ErrorBox error={meta.error} />}
      {list.error && <ErrorBox error={list.error} />}

      {list.isPending ? (
        <Loading>Загружаю каталог Dota2PornFx…</Loading>
      ) : !list.data?.items.length ? (
        <Empty>По этому запросу модов не нашлось.</Empty>
      ) : (
        <>
          <div className="d2pfx__grid">
            {list.data.items.map((m) => {
              const done = isInstalled(m);
              const busy = installingId === m.id;
              return (
                <article key={m.id} className="d2pfx__card glass glass--inset">
                  <div className="d2pfx__thumb">
                    {m.has_preview ? (
                      <img src={asset(`/d2pfx-media/${m.id}`)} alt={m.name} loading="lazy" />
                    ) : (
                      <div className="d2pfx__thumb-empty">
                        <Ti icon={FileArchive} />
                      </div>
                    )}
                    <span className="d2pfx__cat">{m.group ? `${m.category_label} · ${m.group}` : m.category_label}</span>
                    {m.size > 0 && <span className="d2pfx__size">{fmtSize(m.size)}</span>}
                  </div>
                  <div className="d2pfx__body">
                    <b className="d2pfx__name" title={m.name}>{m.name}</b>
                    <div className="d2pfx__meta muted small">
                      <span title={`Автор: ${m.author}`}>{m.author}</span>
                      <span>⤓ {m.downloads.toLocaleString('ru')}</span>
                    </div>
                    {m.tags.length > 0 && (
                      <div className="d2pfx__tags">
                        {m.tags.includes('effects') && <span className="pill">эффекты</span>}
                        {m.tags.includes('icons') && <span className="pill">иконки</span>}
                      </div>
                    )}
                    <div className="d2pfx__actions">
                      <button
                        className={`btn btn--sm ${done ? '' : 'btn--accent'}`}
                        disabled={!!block || busy || install.isPending || done}
                        title={block ?? (done ? 'Уже установлен (можно убрать в «Свои VPK»)' : `Скачать и поставить ${m.file}`)}
                        onClick={() => install.mutate(m)}
                      >
                        <Ti icon={done ? Check : Download} />
                        {busy ? 'Скачиваю…' : done ? 'Установлен' : 'Установить'}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
          {list.data.has_more && (
            <div className="d2pfx__more">
              <button className="btn" disabled={list.isFetching} onClick={() => setPages((p) => p + 1)}>
                {list.isFetching ? 'Загружаю…' : `Показать ещё (${list.data.items.length} из ${list.data.total})`}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
