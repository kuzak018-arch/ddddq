/**
 * «Оформление → Каталог VPK»: community VPK mods from Dota2PornFxWeb
 * (https://h6rd.github.io/Dota2PornFxWeb/), grouped into 6 logical sections (Heroes, Map/Terrain,
 * Audio/Music, UI/HUD, Effects, Packs), with contextual sub-categories, instant debounced search
 * (supports Russian hero nicknames like «пудж», «сф», «инвокер») and 1-click Hero quick-filter.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  ExternalLink as ExternalIcon,
  FileArchive,
  Flame,
  Layers,
  LayoutGrid,
  Package,
  RefreshCw,
  ScanEye,
  Search,
  Shield,
  Sparkles,
  Volume2,
  X,
  type LucideIcon,
} from '../glyphs';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { api, asset } from '../../api/client';
import { useCalmMotion } from '../../lib/useCalmMotion';
import { useUi } from '../../state/ui';
import { ExternalLink } from '../ExternalLink';
import { HeroSearch } from '../HeroSearch';
import { Ti } from '../Icons';
import { Empty, ErrorBox, Loading, Segmented } from '../ui';
import { blocker, useModsStatus } from './ModsGate';
import { catalogRows } from './appearance';

type Sort = 'downloads' | 'new' | 'name';

interface Category {
  id: string;
  label: string;
  section?: string;
  count: number;
}

interface SectionGroup {
  id: string;
  label: string;
  count: number;
  categories: Category[];
}

interface CatalogMeta {
  site: string;
  total: number;
  sections?: SectionGroup[];
  categories: Category[];
  fetched: number | null;
  stale: boolean;
}

interface ModItem {
  id: string;
  name: string;
  section?: string;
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
  has_video?: boolean;
  preview_url?: string | null;
  tags: string[];
}

interface InstallResult {
  installed?: { id: string; name: string; path: string; files: number; kind?: string; is_terrain?: boolean; replaced?: string[]; map_stale?: boolean }[];
  errors?: string[];
  id: string;
  name: string;
  path: string;
  files: number;
  kind?: string;
  is_terrain?: boolean;
  replaced?: string[];
  map_stale?: boolean;
  overlaps: { pack: string; files: number; example: string }[];
  mod_id: string;
  mod_name: string;
}

const SECTION_ICONS: Record<string, LucideIcon> = {
  heroes: Shield,
  map: Layers,
  audio: Volume2,
  ui: LayoutGrid,
  effects: Sparkles,
  other: Package,
};

const SORTS: { value: Sort; label: ReactNode }[] = [
  { value: 'downloads', label: <><Ti icon={Flame} />Популярные</> },
  { value: 'new', label: <><Ti icon={Sparkles} />Новые</> },
  { value: 'name', label: 'А–Я' },
];

const fmtSize = (n: number) =>
  n <= 0 ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} МБ` : `${Math.max(1, Math.round(n / 1e3))} КБ`;
const shortRelPath = (p: string) => {
  const norm = p.replace(/\\/g, '/');
  const low = norm.toLowerCase();
  const cIdx = low.lastIndexOf('/dota/resource/cursor');
  if (cIdx >= 0) return norm.slice(cIdx + 1);
  const idx = low.lastIndexOf('/dota_');
  return idx >= 0 ? norm.slice(idx + 1) : (norm.split('/').pop() ?? p);
};

export function D2PfxCatalog() {
  const enabled = useUi((s) => s.gameMods);
  const status = useModsStatus();
  const s = status.data;
  const qc = useQueryClient();

  const [section, setSection] = useState('heroes');
  const [category, setCategory] = useState('');
  const [searchText, setSearchText] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('downloads');
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<InstallResult | null>(null);
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);

  // Instant debounced live search
  useEffect(() => {
    const t = setTimeout(() => setQuery(searchText.trim()), 180);
    return () => clearTimeout(t);
  }, [searchText]);

  const baseBlock = blocker(s, enabled);
  const langBlock =
    s && !s.usable ? 'Дота не читает папку английской озвучки — поставь другой язык озвучки в Доте (подробно выше).' : null;
  const blockFor = (m?: ModItem) => (m?.category === 'cursors' ? baseBlock : baseBlock ?? langBlock);
  const block = baseBlock ?? langBlock;
  const sectionBlock = category === 'cursors' ? baseBlock : block;

  const meta = useQuery({
    queryKey: ['d2pfx-meta'],
    queryFn: () => api<CatalogMeta>('/d2pfx/meta'),
    staleTime: 10 * 60_000,
    retry: false,
  });

  const sections = meta.data?.sections ?? [];
  const activeSection = sections.find((x) => x.id === section);
  const subCategories = activeSection?.categories ?? [];

  const list = useInfiniteQuery({
    queryKey: ['d2pfx-mods', section, category, query, sort],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams({ section, category, q: query, sort, page: String(pageParam), limit: '24' });
      return api<{ items: ModItem[]; total: number; has_more: boolean; stale: boolean }>(`/d2pfx/mods?${qs}`);
    },
    getNextPageParam: (last, _, page) => last.has_more && last.items.length ? page + 1 : undefined,
    select: catalogRows<ModItem>,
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
      qc.invalidateQueries({ queryKey: ['look-downloads'] });
    },
    onSettled: () => setInstallingId(null),
  });

  const installedNames = new Set([
    ...(s?.packs ?? []).map((p) => p.name.toLowerCase()),
    ...(s?.cursor ? [s.cursor.name.toLowerCase()] : []),
  ]);
  const isInstalled = (m: ModItem) =>
    installedNames.has(`${m.name} (${m.category_label})`.toLowerCase()) || installedNames.has(m.name.toLowerCase());

  const selectSection = (sec: string) => {
    setSection(sec);
    setCategory('');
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
            {refresh.isPending ? 'Обновляю…' : 'Обновить'}
          </button>
        </div>
      </div>

      <p className="hint">
        Ищи по имени героя, названию или автору. Поиск понимает «пудж» и «сф».
      </p>

      {sectionBlock && <p className="warn small">{sectionBlock}</p>}
      {refresh.error && <ErrorBox error={refresh.error} />}
      {(meta.data?.stale || list.data?.stale) && <p className="warn small">Показана сохранённая копия каталога. Обнови её, чтобы увидеть последние изменения.</p>}

      {install.error && <ErrorBox error={install.error} />}
      {notice && (() => {
        const list = notice.installed ?? [notice];
        const isCursor = !!(notice.kind === 'cursor' || list.some((x) => x.kind === 'cursor'));
        const isTerrain = !!(notice.is_terrain || notice.kind === 'map' || notice.kind === 'terrain' || list.some((x) => x.is_terrain || x.kind === 'map' || x.kind === 'terrain'));
        const isMap = !!(notice.kind === 'map' || list.some((x) => x.kind === 'map'));
        const mapStale = !!(notice.map_stale || list.some((x) => x.map_stale));
        const replaced = Array.from(new Set([...(notice.replaced ?? []), ...list.flatMap((x) => x.replaced ?? [])]));
        return (
          <div className="d2pfx__notice glass glass--inset small">
            {list.map((x) => (
              <p key={x.id} className="c-good">
                <Ti icon={Check} />
                <b>{notice.mod_name}</b> установлен в <code>{shortRelPath(x.path)}</code> · {x.files} файлов.
              </p>
            ))}
            {isCursor && (
              <p className="muted">
                Оригинальные курсоры Dota 2 сохранены в резервную копию — вернуть стандартный курсор можно в 1 клик во вкладке «Свои VPK» или кнопкой «Убрать всё».
              </p>
            )}
            {replaced.length > 0 && (
              <p className="muted">
                Предыдущий {isCursor ? 'курсор' : 'ландшафт'} автоматически заменён: {replaced.join(', ')}.
              </p>
            )}
            {isTerrain && (
              <div className="terrain-checklist">
                <b>Чтобы ландшафт точно заработал в Dota 2:</b>
                <ul>
                  <li>
                    В самой Доте открой <b>Арсенал → Мир → Ландшафты</b> и выбери <b>«Стандартный»</b> (если надет сезонный ландшафт Dota+ Зима/Весна/Лето/Осень или другой — игра проигнорирует мод!).
                  </li>
                  {isMap && (
                    <>
                      <li>
                        Карты <code>maps/dota.vpk</code> отображаются <b>ТОЛЬКО в реальном матче или Своём лобби</b> («Играть → Своё лобби»). В режиме <b>«Опробовать героя» / «Опробовать ландшафт» (Демо)</b> Dota 2 игнорирует <code>maps/dota.vpk</code>!
                      </li>
                      <li>
                        В свойствах Dota 2 в Steam (Параметры запуска) пропиши <code>-language {s?.language ?? 'russian'}</code> <b>в самом начале строки</b> (раньше <code>-map dota</code>, если он у тебя указан).
                      </li>
                    </>
                  )}
                </ul>
              </div>
            )}
            {mapStale && (
              <p className="warn">
                Внимание: Valve обновляла карту <code>maps/dota.vpk</code> позже сборки этого архива — если карта не прогрузится или деревья стоят криво, дождись обновления мода в каталоге.
              </p>
            )}
            {notice.errors?.map((e) => (
              <p key={e} className="warn">{e}</p>
            ))}
            {notice.overlaps.map((o) => (
              <p key={o.pack} className="warn">
                Пересекается с {o.pack} ({o.files} файлов, например <code>{o.example}</code>): в игре сработает один из них.
              </p>
            ))}
          </div>
        );
      })()}

      {/* Top-level logical sections */}
      {sections.length > 0 && (
        <div className="d2pfx__sections" role="group" aria-label="Разделы каталога">
          <button
            aria-pressed={section === ''}
            className={`d2pfx__sec ${section === '' ? 'is-on' : ''}`}
            onClick={() => selectSection('')}
          >
            <Ti icon={FileArchive} />
            <span>Все разделы</span>
            <small>{meta.data?.total ?? 0}</small>
          </button>
          {sections.map((sec) => {
            const Icon = SECTION_ICONS[sec.id] ?? Package;
            return (
              <button
                key={sec.id}
                aria-pressed={section === sec.id}
                className={`d2pfx__sec ${section === sec.id ? 'is-on' : ''}`}
                onClick={() => selectSection(sec.id)}
              >
                <Ti icon={Icon} />
                <span>{sec.label}</span>
                <small>{sec.count}</small>
              </button>
            );
          })}
        </div>
      )}

      {/* Sub-categories strictly inside the chosen section */}
      {subCategories.length > 1 && (
        <div className="d2pfx__cats">
          <button
            className={`chip ${category === '' ? 'is-on' : ''}`}
            aria-pressed={category === ''}
            onClick={() => setCategory('')}
          >
            Все в «{activeSection?.label}» <small>{activeSection?.count}</small>
          </button>
          {subCategories.map((c) => (
            <button
              key={c.id}
              className={`chip ${category === c.id ? 'is-on' : ''}`}
              aria-pressed={category === c.id}
              onClick={() => setCategory(c.id)}
            >
              {c.label} <small>{c.count}</small>
            </button>
          ))}
        </div>
      )}

      {/* Live search + hero quick-filter + sort */}
      <div className="d2pfx__bar">
        <div className="d2pfx__search-box">
          <Ti icon={Search} />
          <input
            className="d2pfx__search-input"
            aria-label="Поиск модов"
            value={searchText}
            placeholder={
              section === 'heroes'
                ? 'Герой или скин'
                : section === 'audio'
                  ? 'Музыка, анонсер, звуки'
                  : section === 'map'
                    ? 'Ландшафт, деревья, крипы'
                    : 'Название, герой или автор'
            }
            onChange={(e) => setSearchText(e.target.value)}
          />
          {searchText && (
            <button
              className="d2pfx__clear"
              type="button"
              title="Очистить поиск"
              aria-label="Очистить поиск"
              onClick={() => {
                setSearchText('');
                setQuery('');
              }}
            >
              <Ti icon={X} />
            </button>
          )}
        </div>
        {(section === 'heroes' || section === '') && (
          <div className="d2pfx__heropick">
            <HeroSearch
              placeholder="Выбрать героя…"
              compact
              onPick={(h) => {
                setSection('heroes');
                setCategory('');
                setSearchText(h.name);
                setQuery(h.name);
              }}
            />
          </div>
        )}
        <Segmented
          small
          value={sort}
          onChange={setSort}
          options={SORTS}
        />
      </div>

      {list.data && (
        <div className="d2pfx__count muted small" role="status">
          Найдено: <b>{list.data.total.toLocaleString('ru')}</b>
          {activeSection ? ` · ${activeSection.label}` : ''}
          {category ? ` · ${subCategories.find((c) => c.id === category)?.label ?? category}` : ''}
          {query ? ` · «${query}»` : ''}
        </div>
      )}

      {meta.error && <ErrorBox error={meta.error} />}
      {list.error && <ErrorBox error={list.error} />}

      {list.isPending ? (
        <Loading>Загружаю каталог Dota2PornFx…</Loading>
      ) : list.isError && !list.data ? (
        <button className="btn btn--sm d2pfx__retry" onClick={() => void list.refetch()}>Повторить загрузку</button>
      ) : !list.data?.items.length ? (
        <Empty>
          По этому запросу в разделе модов не нашлось.
          {section && (
            <>
              {' '}
              <button className="btn btn--sm btn--ghost" onClick={() => selectSection('')}>
                Искать во всех разделах
              </button>
            </>
          )}
        </Empty>
      ) : (
        <>
          <div className="d2pfx__grid">
            {list.data.items.map((m, idx) => {
              const done = isInstalled(m);
              const busy = installingId === m.id;
              const canPreview = m.has_preview || !!m.has_video || !!m.preview_url;
              return (
                <article key={m.id} className="d2pfx__card glass glass--inset">
                  <button
                    type="button"
                    className={`d2pfx__thumb ${canPreview ? 'is-clickable' : ''}`}
                    disabled={!canPreview}
                    aria-label={canPreview ? `Предпросмотр — ${m.name}` : m.name}
                    title={canPreview ? 'Открыть предпросмотр' : m.name}
                    onClick={() => canPreview && setPreviewIdx(idx)}
                  >
                    {m.has_preview ? (
                      <img src={asset(`/d2pfx-media/${m.id}`)} alt={m.name} loading="lazy" />
                    ) : (
                      <div className="d2pfx__thumb-empty">
                        <Ti icon={FileArchive} />
                      </div>
                    )}
                    {m.has_video && <span className="d2pfx__vid-badge">Видео</span>}
                    {canPreview && (
                      <span className="d2pfx__thumb-hover" aria-hidden>
                        <Ti icon={ScanEye} />
                        Предпросмотр
                      </span>
                    )}
                    <span className="d2pfx__cat">{m.group ? `${m.category_label} · ${m.group}` : m.category_label}</span>
                    {m.size > 0 && <span className="d2pfx__size">{fmtSize(m.size)}</span>}
                  </button>
                  <div className="d2pfx__body">
                    <b className="d2pfx__name" title={m.name}>{m.name}</b>
                    <div className="d2pfx__meta muted small">
                      <span title={`Автор: ${m.author}`}>{m.author}</span>
                      <span className="d2pfx__dl"><Ti icon={Download} />{m.downloads.toLocaleString('ru')}</span>
                    </div>
                    {(m.tags.includes('effects') || m.tags.includes('icons')) && (
                      <div className="d2pfx__tags">
                        {m.tags.includes('effects') && <span className="pill">эффекты</span>}
                        {m.tags.includes('icons') && <span className="pill">иконки</span>}
                      </div>
                    )}
                    <div className="d2pfx__actions">
                      {canPreview && (
                        <button
                          type="button"
                          className="btn btn--sm btn--ghost d2pfx__preview-btn"
                          title="Открыть предпросмотр мода"
                          onClick={() => setPreviewIdx(idx)}
                        >
                          <Ti icon={ScanEye} />
                          Превью
                        </button>
                      )}
                      <button
                        type="button"
                        className={`btn btn--sm ${done ? '' : 'btn--accent'}`}
                        disabled={!!blockFor(m) || busy || install.isPending || done}
                        title={blockFor(m) ?? (done ? 'Уже установлен (можно убрать в «Свои VPK»)' : `Скачать и поставить ${m.file}`)}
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
          {list.hasNextPage && (
            <div className="d2pfx__more">
              <button className="btn" disabled={list.isFetching} onClick={() => void list.fetchNextPage()}>
                {list.isFetching ? 'Загружаю…' : `Показать ещё (${list.data.items.length} из ${list.data.total})`}
              </button>
            </div>
          )}
          <ModPreviewModal
            items={list.data.items}
            index={previewIdx}
            onIndex={setPreviewIdx}
            isInstalled={isInstalled}
            installingId={installingId}
            installPending={install.isPending}
            block={blockFor(previewIdx != null ? list.data.items[previewIdx] : undefined)}
            onInstall={(mod) => install.mutate(mod)}
          />
        </>
      )}
    </div>
  );
}

function openPreview(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  dialog.showModal();
  return () => dialog.close();
}

function ModPreviewModal({
  items,
  index,
  onIndex,
  isInstalled,
  installingId,
  installPending,
  block,
  onInstall,
}: {
  items: ModItem[];
  index: number | null;
  onIndex: (next: number | null) => void;
  isInstalled: (m: ModItem) => boolean;
  installingId: string | null;
  installPending: boolean;
  block: string | null;
  onInstall: (m: ModItem) => void;
}) {
  const mod = index != null && index >= 0 && index < items.length ? items[index]! : null;
  const calm = useCalmMotion();
  const [view, setView] = useState<'video' | 'image'>('image');
  const [zoomed, setZoomed] = useState(false);
  const [imgErr, setImgErr] = useState(false);
  const [vidErr, setVidErr] = useState(false);

  useEffect(() => {
    if (!mod) return;
    setView(mod.has_video ? 'video' : 'image');
    setZoomed(false);
    setImgErr(false);
    setVidErr(false);
  }, [mod?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (index == null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.target instanceof HTMLVideoElement || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
      else if (e.key === 'ArrowRight' && index < items.length - 1) onIndex(index + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, items.length, onIndex]);

  const done = mod ? isInstalled(mod) : false;
  const busy = mod ? installingId === mod.id : false;

  return createPortal(
    <AnimatePresence initial={false}>
      {mod && index != null && (
        <motion.dialog
          ref={openPreview}
          onCancel={(event) => {
            event.preventDefault();
            onIndex(null);
          }}
          className="d2pfx-lb"
          role="dialog"
          aria-modal="true"
          aria-label={`Предпросмотр: ${mod.name}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: calm ? 0 : 0.16 }}
          onClick={() => onIndex(null)}
        >
          <motion.div
            className="d2pfx-lb__card glass glass--strong"
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 8 }}
            transition={{ duration: calm ? 0 : 0.18, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="d2pfx-lb__head">
              <div className="d2pfx-lb__title">
                <b>{mod.name}</b>
                <span className="muted small">
                  {mod.group ? `${mod.category_label} · ${mod.group}` : mod.category_label}
                  {' · '}
                  {mod.author}
                  {mod.size > 0 ? ` · ${fmtSize(mod.size)}` : ''}
                  {' · '}<Ti icon={Download} />{mod.downloads.toLocaleString('ru')}
                </span>
              </div>
              <div className="d2pfx-lb__head-r">
                {mod.has_video && mod.has_preview && (
                  <Segmented
                    small
                    value={view}
                    onChange={setView}
                    options={[
                      { value: 'video', label: 'Видео' },
                      { value: 'image', label: 'Фото' },
                    ]}
                  />
                )}
                <span className="muted small mono">
                  {index + 1} / {items.length}
                </span>
                <button
                  type="button"
                  className="d2pfx-lb__close"
                  autoFocus
                  aria-label="Закрыть предпросмотр"
                  onClick={() => onIndex(null)}
                >
                  <Ti icon={X} />
                </button>
              </div>
            </header>

            <div className="d2pfx-lb__stage">
              {index > 0 && (
                <button
                  type="button"
                  className="d2pfx-lb__nav d2pfx-lb__nav--prev"
                  title="Предыдущий мод (←)"
                  aria-label="Предыдущий мод"
                  onClick={() => onIndex(index - 1)}
                >
                  <Ti icon={ArrowLeft} />
                </button>
              )}

              <div className={`d2pfx-lb__media ${zoomed ? 'is-zoomed' : ''}`}>
                {view === 'video' && mod.has_video && !vidErr ? (
                  <video
                    key={`v-${mod.id}`}
                    src={asset(`/d2pfx-media/${mod.id}?kind=video`)}
                    poster={mod.has_preview ? asset(`/d2pfx-media/${mod.id}`) : undefined}
                    autoPlay
                    loop
                    playsInline
                    controls
                    onError={() => {
                      setVidErr(true);
                      if (mod.has_preview) setView('image');
                    }}
                  />
                ) : mod.has_preview && !imgErr ? (
                  <img
                    key={`i-${mod.id}`}
                    src={asset(`/d2pfx-media/${mod.id}`)}
                    alt={mod.name}
                    title={zoomed ? 'Нажми, чтобы вернуть обычный размер' : 'Нажми, чтобы приблизить'}
                    onClick={() => setZoomed((z) => !z)}
                    onError={() => setImgErr(true)}
                  />
                ) : (
                  <div className="d2pfx-lb__empty muted">
                    <Ti icon={FileArchive} />
                    <span>У этого мода нет встроенного изображения превью</span>
                  </div>
                )}
              </div>

              {index < items.length - 1 && (
                <button
                  type="button"
                  className="d2pfx-lb__nav d2pfx-lb__nav--next"
                  title="Следующий мод (→)"
                  aria-label="Следующий мод"
                  onClick={() => onIndex(index + 1)}
                >
                  <Ti icon={ArrowRight} />
                </button>
              )}
            </div>

            <footer className="d2pfx-lb__foot">
              <div className="d2pfx-lb__meta">
                <code title={mod.file}>{mod.file}</code>
                {mod.tags.includes('effects') && <span className="pill">эффекты</span>}
                {mod.tags.includes('icons') && <span className="pill">иконки</span>}
                {mod.preview_url && (
                  <ExternalLink href={mod.preview_url} className="btn btn--sm btn--ghost">
                    <Ti icon={ExternalIcon} />
                    Видео на YouTube
                  </ExternalLink>
                )}
              </div>
              <button
                type="button"
                className={`btn ${done ? '' : 'btn--accent'}`}
                disabled={!!block || busy || installPending || done}
                title={block ?? (done ? 'Уже установлен' : `Скачать и поставить ${mod.file}`)}
                onClick={() => onInstall(mod)}
              >
                <Ti icon={done ? Check : Download} />
                {busy ? 'Скачиваю…' : done ? 'Уже установлен' : 'Установить мод'}
              </button>
            </footer>
          </motion.div>
        </motion.dialog>
      )}
    </AnimatePresence>,
    document.body,
  );
}
