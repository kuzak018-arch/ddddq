/**
 * «Конфиги аккаунтов» (вкладка в «Оформление»):
 * Сохранение конфига с основного аккаунта Steam (бинды, настройки игры, графика, autoexec, сетка),
 * быстрая переброска на любой другой аккаунт с автоматическим бэкапом и откатом,
 * и автопереключение нужного конфига при смене аккаунта Steam.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

import { api, apiUpload, subscribe } from '../../api/client';
import { Ti } from '../Icons';
import {
  ArrowRight, ChevronsUp, X, Check, Clock, Download, FolderOpen, KeyRound, Layers, RefreshCw, RotateCcw,
  Settings, Sparkles, Trash2, TriangleAlert, Upload, User, Users, Zap,
} from '../glyphs';
import { useCalmMotion } from '../../lib/useCalmMotion';
import { Sheet } from '../Sheet';
import { Empty, ErrorBox, Loading, plural, Segmented, Toggle } from '../ui';

interface ConfigCategory {
  id: string;
  label: string;
  hint: string;
}

interface ConfigFileItem {
  key: string;
  category: string;
  label: string;
  size: number;
  mtime: number;
}

interface SteamAccountCfg {
  account_id: number;
  name: string;
  recent: boolean;
  active: boolean;
  dota: boolean;
  categories: Record<string, number>;
  files: ConfigFileItem[];
  updated: number | null;
  bound_profile: string | null;
  launch_options?: string;
  last_applied: {
    profile_id: string;
    profile_name?: string;
    ts: number;
    auto: boolean;
    files: number;
  } | null;
}

interface ConfigProfile {
  id: string;
  name: string;
  note: string;
  source_account: number | null;
  source_name: string | null;
  created: number | null;
  updated: number | null;
  categories: string[];
  files: ConfigFileItem[];
  size: number;
  fingerprint: string;
  has_autoexec: boolean;
  autoexec_text: string | null;
}

interface ConfigBackup {
  id: string;
  account_id: number;
  time: number;
  reason: string;
  files: string[];
}

interface ConfigHistoryItem {
  ts: number;
  account_id: number;
  profile_id: string;
  profile_name: string;
  auto: boolean;
  files: number;
  changed: number;
  backup_id: string | null;
}

interface DailySnapshot {
  id: string;
  day: string;
  account_id: number;
  account_name: string;
  time: number;
  files: { key: string; category: string; label: string; size: number }[];
  categories: string[];
  size: number;
}

interface ConfigsStatus {
  dota_found: boolean;
  steam_found: boolean;
  dota_running: boolean;
  steam_running?: boolean;
  active_account: number | null;
  autoexec: { path: string; size: number; mtime: number } | null;
  categories: ConfigCategory[];
  accounts: SteamAccountCfg[];
  profiles: ConfigProfile[];
  auto_switch: boolean;
  auto_backup_enabled?: boolean;
  auto_backup_days?: number;
  daily_snapshots?: DailySnapshot[];
  default_profile: string | null;
  history: ConfigHistoryItem[];
  backups: ConfigBackup[];
  pending_auto: { account_id: number; profile_id: string; profile_name: string } | null;
}

const DEFAULT_CATS = ['keys', 'game', 'video', 'autoexec'];
const CAT_SHORT: Record<string, string> = {
  keys: 'Бинды',
  game: 'Игра',
  video: 'Графика',
  autoexec: 'Autoexec',
  grid: 'Сетка',
};

const AUTOEXEC_SNIPPETS = [
  { label: 'Большие иконки на миникарте', line: 'dota_minimap_hero_size 800' },
  { label: 'Ускорение камеры', line: 'dota_camera_accelerate 50' },
  { label: 'Откл. тряски экрана', line: 'dota_screen_shake 0' },
  { label: 'Показать FPS / пинг', line: 'dota_hud_netgraph 1' },
  { label: 'Быстрый радиус скиллов', line: 'dota_disable_range_finder 0' },
];

const fmtSize = (b: number) => (b < 1024 ? `${b} Б` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} КБ` : `${(b / 1024 / 1024).toFixed(2)} МБ`);
const fmtTime = (ts: number | null | undefined) =>
  ts
    ? new Date(ts * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '—';

export function ConfigsManager() {
  const calm = useCalmMotion();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['dota-configs'],
    queryFn: () => api<ConfigsStatus>('/dota-configs/status'),
    staleTime: 10_000,
    refetchInterval: 15_000,
  });

  useEffect(() => {
    return subscribe((e) => {
      if (e.type === 'configs') void qc.invalidateQueries({ queryKey: ['dota-configs'] });
    });
  }, [qc]);

  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [subTab, setSubTab] = useState<'my' | 'daily'>('my');
  const [dailyAccFilter, setDailyAccFilter] = useState<number | 'all'>('all');
  const [captureAcc, setCaptureAcc] = useState<SteamAccountCfg | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<ConfigProfile | null>(null);
  const [applyModal, setApplyModal] = useState<{ profile: ConfigProfile; targetAccountId?: number } | null>(null);
  const [showBackups, setShowBackups] = useState(false);
  const [showLaunch, setShowLaunch] = useState(false);

  const flash = (kind: 'ok' | 'err', text: string) => {
    setNotice({ kind, text });
  };

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['dota-configs'] });

  const autoMut = useMutation({
    mutationFn: (body: { auto_switch?: boolean; default_profile?: string | null }) =>
      api('/dota-configs/auto', { method: 'PUT', body }),
    onSuccess: () => {
      invalidate();
      flash('ok', 'Настройки автопереключения сохранены.');
    },
    onError: (e) => flash('err', e instanceof Error ? e.message : String(e)),
  });

  const bindMut = useMutation({
    mutationFn: (body: { account_id: number; profile_id: string | null }) =>
      api('/dota-configs/binding', { method: 'PUT', body }),
    onSuccess: () => {
      invalidate();
    },
    onError: (e) => flash('err', e instanceof Error ? e.message : String(e)),
  });

  const syncMut = useMutation({
    mutationFn: () => api<{ applied: { profile_name: string; account_id: number; written: string[] } | null }>('/dota-configs/sync-now', { method: 'POST' }),
    onSuccess: (res) => {
      invalidate();
      if (res.applied) {
        flash('ok', `Применён «${res.applied.profile_name}» (${res.applied.written.length} ${plural(res.applied.written.length, 'файл', 'файла', 'файлов')}).`);
      } else {
        flash('ok', 'Активный аккаунт уже синхронизирован (или конфиг не привязан).');
      }
    },
    onError: (e) => flash('err', e instanceof Error ? e.message : String(e)),
  });

  const applyAllMut = useMutation({
    mutationFn: (body: { profile_id: string; categories: string[] }) =>
      api<{ count: number }>('/dota-configs/apply-all', { method: 'POST', body }),
    onSuccess: (res) => {
      invalidate();
      flash('ok', `Конфиг применён на ${res.count} ${plural(res.count, 'аккаунт', 'аккаунта', 'аккаунтов')} (резервные копии сохранены).`);
    },
    onError: (e) => flash('err', e instanceof Error ? e.message : String(e)),
  });

  const delMut = useMutation({
    mutationFn: (id: string) => api(`/dota-configs/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      flash('ok', 'Профиль удалён.');
    },
    onError: (e) => flash('err', e instanceof Error ? e.message : String(e)),
  });

  const restoreMut = useMutation({
    mutationFn: (body: { account_id: number; backup_id: string }) =>
      api<{ restored: string[] }>('/dota-configs/restore', { method: 'POST', body }),
    onSuccess: (res) => {
      invalidate();
      flash('ok', `Резервная копия восстановлена (${res.restored.length} ${plural(res.restored.length, 'файл', 'файла', 'файлов')}).`);
    },
    onError: (e) => flash('err', e instanceof Error ? e.message : String(e)),
  });

  const dailySettingsMut = useMutation({
    mutationFn: (body: { enabled?: boolean; keep_days?: number }) =>
      api<{ auto_backup_enabled: boolean; auto_backup_days: number; pruned: number }>('/dota-configs/daily-settings', { method: 'PUT', body }),
    onSuccess: (res) => {
      invalidate();
      flash(
        'ok',
        res.pruned > 0
          ? `Настройки автоконфигов сохранены (удалено старых снимков: ${res.pruned}).`
          : 'Настройки автоконфигов сохранены.',
      );
    },
    onError: (e) => flash('err', e instanceof Error ? e.message : String(e)),
  });

  const dailyCaptureMut = useMutation({
    mutationFn: (account_id?: number) =>
      api<{ created: { day: string; account_id: number; files: number }[] }>('/dota-configs/daily-capture', {
        method: 'POST',
        body: account_id ? { account_id } : {},
      }),
    onSuccess: (res) => {
      invalidate();
      flash(
        'ok',
        res.created.length
          ? `Сохранено автоконфигов: ${res.created.length} (за сегодня).`
          : 'Нет файлов конфигов для сохранения.',
      );
    },
    onError: (e) => flash('err', e instanceof Error ? e.message : String(e)),
  });

  const dailyRestoreMut = useMutation({
    mutationFn: (body: { account_id: number; day: string }) =>
      api<{ day: string; restored: string[] }>('/dota-configs/daily-restore', { method: 'POST', body }),
    onSuccess: (res) => {
      invalidate();
      flash('ok', `Конфиг откатан на ${res.day} (${res.restored.length} ${plural(res.restored.length, 'файл', 'файла', 'файлов')}; текущий сохранён в бэкап).`);
    },
    onError: (e) => flash('err', e instanceof Error ? e.message : String(e)),
  });

  const dailyDelMut = useMutation({
    mutationFn: (body: { account_id: number; day: string }) =>
      api(`/dota-configs/daily/${body.account_id}/${encodeURIComponent(body.day)}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      flash('ok', 'Автоконфиг удалён.');
    },
    onError: (e) => flash('err', e instanceof Error ? e.message : String(e)),
  });

  if (q.isPending) return <Loading>Сканирую аккаунты Steam и конфиги Dota 2…</Loading>;
  if (q.error) return <ErrorBox error={q.error} />;
  const data = q.data;
  if (!data) return null;

  const dotaAccounts = data.accounts.filter((a) => a.dota);
  const accName = (id: number) => data.accounts.find((a) => a.account_id === id)?.name ?? `ID ${id}`;
  const activeAcc = data.accounts.find((a) => a.active);
  const dailyList = data.daily_snapshots ?? [];
  const filteredDaily = dailyAccFilter === 'all' ? dailyList : dailyList.filter((s) => s.account_id === dailyAccFilter);
  const todayStr = new Date().toISOString().slice(0, 10);
  const fmtDay = (day: string) => {
    if (day === todayStr) return 'Сегодня';
    const d = new Date(`${day}T12:00:00`);
    return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  };

  return (
    <div className="cfg">
      {/* Top Hero & Auto-Switch Control Bar */}
      <div className="cfg__hero">
        <div className="cfg__hero-info">
          <div className="cfg__hero-title">
            <Ti icon={Settings} />
            <div>
              <h2>Конфиги аккаунтов Dota 2</h2>
              <p className="muted small">
                Сохрани конфиг с основного аккаунта (бинды, настройки игры, графика, autoexec) и переноси на любые аккаунты Steam — вручную или автоматически при смене аккаунта.
              </p>
            </div>
          </div>
          <div className="cfg__pills">
            <span className={`cfg__pill ${activeAcc ? 'is-ok' : ''}`}>
              <Ti icon={User} />
              {activeAcc ? `В Steam: ${activeAcc.name} (${activeAcc.account_id})` : 'Активный аккаунт Steam не определён'}
            </span>
            <span className={`cfg__pill ${data.dota_running ? 'is-warn' : 'is-ok'}`}>
              <span className="cfg__dot" />
              {data.dota_running ? 'Dota 2 запущена — закрой перед записью' : 'Dota 2 закрыта — можно записывать'}
            </span>
            <button className="btn btn--sm btn--ghost" onClick={() => void q.refetch()} title="Пересканировать папки Steam">
              <Ti icon={RefreshCw} />
              Обновить
            </button>
          </div>
        </div>

        <div className="cfg__auto-card glass glass--inset">
          <div className="cfg__auto-row">
            <Toggle
              on={data.auto_switch}
              onChange={(auto_switch) => autoMut.mutate({ auto_switch })}
              label={
                <span className="cfg__auto-label">
                  <b>Авто-конфиг при смене аккаунта</b>
                  <small className="muted">Следит за активным аккаунтом Steam и включает его конфиг, пока Дота закрыта</small>
                </span>
              }
            />
          </div>
          <div className="cfg__auto-row">
            <Toggle
              on={showLaunch}
              onChange={setShowLaunch}
              label={
                <span className="cfg__auto-label">
                  <b>Параметры запуска Steam</b>
                  <small className="muted">Флаги запуска Доты (-novid, -high, +fps_max, -language russian…)</small>
                </span>
              }
            />
          </div>
          <div className="cfg__auto-controls">
            <label className="cfg__select-wrap">
              <span className="small muted">По умолчанию (если не привязан свой):</span>
              <select
                className="input cfg__select"
                value={data.default_profile ?? ''}
                onChange={(e) => autoMut.mutate({ default_profile: e.target.value || null })}
              >
                <option value="">Не применять автоматически</option>
                {data.profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="btn btn--sm"
              onClick={() => syncMut.mutate()}
              disabled={syncMut.isPending || data.dota_running || !data.profiles.length}
              title="Проверить активный аккаунт и применить его конфиг прямо сейчас"
            >
              <Ti icon={Sparkles} />
              {syncMut.isPending ? 'Применяю…' : 'Синхронизировать'}
            </button>
          </div>
        </div>
      </div>

      {/* Status notices */}
      <AnimatePresence initial={false}>
        {data.pending_auto && (
          <motion.div
            key="pending"
            className="cfg__banner cfg__banner--warn"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
          >
            <Ti icon={TriangleAlert} />
            <span>
              Аккаунт <b>{accName(data.pending_auto.account_id)}</b> ждёт конфиг <b>«{data.pending_auto.profile_name}»</b> — применится автоматически, как только закроешь Dota 2.
            </span>
          </motion.div>
        )}
        {notice && (
          <motion.div
            key="notice"
            className={`cfg__banner ${notice.kind === 'err' ? 'cfg__banner--err' : 'cfg__banner--ok'}`}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
          >
            <Ti icon={notice.kind === 'err' ? TriangleAlert : Check} />
            <span>{notice.text}</span>
            <button className="cfg__banner-x" onClick={() => setNotice(null)} aria-label="Скрыть">
              <X size={14} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Optional Steam Launch Options Manager (toggled in manager settings above) */}
      <AnimatePresence initial={false}>
        {showLaunch && dotaAccounts.length > 0 && (
          <motion.div
            key="launch-opts"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: calm ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
            style={{ overflow: 'hidden' }}
          >
            <LaunchOptionsPanel
              accounts={dotaAccounts}
              defaultAccountId={activeAcc?.account_id ?? dotaAccounts[0]!.account_id}
              steamRunning={!!data.steam_running}
              dotaRunning={data.dota_running}
              onSaved={(msg) => {
                invalidate();
                flash('ok', msg);
              }}
              onError={(msg) => flash('err', msg)}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Sub-tabs: «Мои конфиги» vs «Автоконфиги» (daily automatic snapshots) */}
      <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 4 }}>
        <Segmented
          value={subTab}
          onChange={(v) => setSubTab(v as 'my' | 'daily')}
          options={[
            { value: 'my', label: <><Ti icon={Layers} />Мои конфиги ({data.profiles.length})</> },
            { value: 'daily', label: <><Ti icon={Clock} />Автоконфиги ({dailyList.length})</> },
          ]}
        />
      </div>

      {subTab === 'daily' ? (
        <section className="cfg__daily">
          <div className="cfg__auto-card glass glass--inset" style={{ marginBottom: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <Toggle
                on={data.auto_backup_enabled !== false}
                onChange={(enabled) => dailySettingsMut.mutate({ enabled })}
                label={
                  <span className="cfg__auto-label">
                    <b>Ежедневные автоконфиги</b>
                    <small className="muted">
                      Раз в день сохраняет настройки твоих аккаунтов (пока Дота закрыта), чтобы всегда можно было откатиться. Свои профили во вкладке «Мои конфиги» никогда не удаляются.
                    </small>
                  </span>
                }
              />
              <button
                className="btn btn--sm btn--accent"
                disabled={data.dota_running || dailyCaptureMut.isPending || !dotaAccounts.length}
                onClick={() => dailyCaptureMut.mutate(dailyAccFilter === 'all' ? undefined : dailyAccFilter)}
              >
                <Ti icon={Download} />
                {dailyCaptureMut.isPending ? 'Сохраняю…' : 'Сделать снимок сейчас'}
              </button>
            </div>
            <div className="row" style={{ gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 10 }}>
              <span className="small muted">Хранить автоконфиги (старые удаляются сами):</span>
              <Segmented
                small
                value={String(data.auto_backup_days ?? 14)}
                onChange={(v) => dailySettingsMut.mutate({ keep_days: Number(v) })}
                options={[
                  { value: '7', label: '7 дней' },
                  { value: '14', label: '14 дней' },
                  { value: '30', label: '30 дней' },
                ]}
              />
              {dotaAccounts.length > 1 && (
                <select
                  className="input cfg__select"
                  style={{ maxWidth: 220, marginLeft: 'auto' }}
                  value={dailyAccFilter === 'all' ? 'all' : String(dailyAccFilter)}
                  onChange={(e) => setDailyAccFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
                >
                  <option value="all">Все аккаунты ({dotaAccounts.length})</option>
                  {dotaAccounts.map((a) => (
                    <option key={a.account_id} value={a.account_id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {!filteredDaily.length ? (
            <Empty>
              <b>Автоконфигов пока нет.</b> Нажми «Сделать снимок сейчас» — дальше программа будет автоматически сохранять копию настроек раз в день и сама чистить старые снимки.
            </Empty>
          ) : (
            <div className="cfg__cards">
              {filteredDaily.map((snap) => (
                <div key={snap.id} className="cfg-card glass glass--inset">
                  <div className="cfg-card__head">
                    <div className="cfg-card__title">
                      <b>{fmtDay(snap.day)}</b>
                      <span className="cfg-badge cfg-badge--ok">{snap.day}</span>
                      <span className="cfg-badge">{accName(snap.account_id)}</span>
                    </div>
                    <button
                      className="btn btn--sm btn--ghost"
                      title="Удалить этот автоконфиг"
                      disabled={dailyDelMut.isPending}
                      onClick={() => dailyDelMut.mutate({ account_id: snap.account_id, day: snap.day })}
                    >
                      <Ti icon={Trash2} />
                    </button>
                  </div>
                  <div className="cfg-card__meta small muted">
                    Сохранено: {fmtTime(snap.time)} · {snap.files.length} {plural(snap.files.length, 'файл', 'файла', 'файлов')} · {fmtSize(snap.size)}
                  </div>
                  <div className="cfg-card__cats">
                    {snap.categories.map((c) => (
                      <span key={c} className="cfg-chip">
                        {CAT_SHORT[c] ?? c}
                      </span>
                    ))}
                  </div>
                  <div className="cfg-card__actions">
                    <button
                      className="btn btn--sm btn--accent"
                      disabled={data.dota_running || dailyRestoreMut.isPending}
                      onClick={() => dailyRestoreMut.mutate({ account_id: snap.account_id, day: snap.day })}
                      title="Откатить настройки аккаунта на этот день (текущий конфиг предварительно сохранится в резервную копию)"
                    >
                      <Ti icon={RotateCcw} />
                      Откатиться на {snap.day}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
        <>
          {/* Main 2-column workspace */}
          <div className="cfg__grid">
        {/* LEFT: Steam accounts on this PC */}
        <section className="cfg__col">
          <div className="cfg__col-head">
            <h3 className="section-title">
              <Ti icon={Users} />
              Аккаунты Steam ({dotaAccounts.length})
            </h3>
            <span className="hint">Назначь каждому аккаунту свой конфиг для автоприменения</span>
          </div>

          {!data.steam_found ? (
            <Empty>Папка Steam не найдена. Укажи путь к Dota 2 в Настройках.</Empty>
          ) : !dotaAccounts.length ? (
            <Empty>В Steam userdata не найдено аккаунтов с запущенной Dota 2.</Empty>
          ) : (
            <div className="cfg__cards">
              {dotaAccounts.map((acc) => {
                const cats = Object.keys(acc.categories);
                const bound = data.profiles.find((p) => p.id === acc.bound_profile);
                return (
                  <div key={acc.account_id} className={`cfg-acc glass glass--inset ${acc.active ? 'is-active' : ''}`}>
                    <div className="cfg-acc__top">
                      <div className="cfg-acc__who">
                        <span className="cfg-acc__avatar">{acc.name.slice(0, 1).toUpperCase()}</span>
                        <div>
                          <div className="cfg-acc__name">
                            <b>{acc.name}</b>
                            {acc.active && <span className="cfg-badge cfg-badge--ok">Активен</span>}
                            {!acc.active && acc.recent && <span className="cfg-badge">Последний</span>}
                          </div>
                          <span className="small muted mono">
                            ID {acc.account_id} · {acc.files.length} {plural(acc.files.length, 'файл', 'файла', 'файлов')}
                            {acc.updated ? ` · изм. ${fmtTime(acc.updated)}` : ''}
                          </span>
                        </div>
                      </div>
                      <button
                        className="btn btn--sm btn--accent"
                        onClick={() => setCaptureAcc(acc)}
                        disabled={!acc.files.length}
                        title="Сохранить конфиг этого аккаунта в библиотеку программы"
                      >
                        <Ti icon={Download} />
                        Забрать конфиг
                      </button>
                    </div>

                    <div className="cfg-chips">
                      {cats.length ? (
                        cats.map((c) => (
                          <span key={c} className="cfg-chip">
                            {CAT_SHORT[c] ?? c} · {acc.categories[c]}
                          </span>
                        ))
                      ) : (
                        <span className="small muted">Нет локальных файлов конфига</span>
                      )}
                    </div>

                    <div className="cfg-acc__bind">
                      <label className="cfg__select-wrap">
                        <span className="small muted">Авто-профиль:</span>
                        <select
                          className="input cfg__select"
                          value={acc.bound_profile ?? ''}
                          onChange={(e) =>
                            bindMut.mutate({ account_id: acc.account_id, profile_id: e.target.value || null })
                          }
                        >
                          <option value="">— Не привязан{data.default_profile ? ' (по умолчанию)' : ''} —</option>
                          {data.profiles.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {bound && (
                        <button
                          className="btn btn--sm"
                          disabled={data.dota_running}
                          onClick={() => setApplyModal({ profile: bound, targetAccountId: acc.account_id })}
                          title={`Применить «${bound.name}» на ${acc.name} сейчас`}
                        >
                          <Ti icon={Upload} />
                          Вставить
                        </button>
                      )}
                    </div>

                    {acc.last_applied && (
                      <div className="cfg-acc__foot small muted">
                        <Ti icon={Clock} />
                        Последний: <b>{acc.last_applied.profile_name ?? acc.last_applied.profile_id}</b> · {fmtTime(acc.last_applied.ts)}
                        {acc.last_applied.auto ? ' (авто)' : ''}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* RIGHT: Saved Config Library */}
        <section className="cfg__col">
          <div className="cfg__col-head cfg__col-head--row">
            <div>
              <h3 className="section-title">
                <Ti icon={Layers} />
                Мои конфиги ({data.profiles.length})
              </h3>
              <span className="hint">Хранятся в программе и готовы к переносу на любой аккаунт</span>
            </div>
            <div className="row">
              {dotaAccounts.length > 0 && (
                <button className="btn btn--sm btn--accent" onClick={() => setCaptureAcc(activeAcc ?? dotaAccounts[0]!)}>
                  <Ti icon={Download} />+ С аккаунта
                </button>
              )}
              <button className="btn btn--sm" onClick={() => setImportOpen(true)}>
                <Ti icon={FolderOpen} />+ Из файлов
              </button>
            </div>
          </div>

          {!data.profiles.length ? (
            <div className="cfg__empty glass glass--inset">
              <Ti icon={KeyRound} />
              <b>Пока нет сохранённых конфигов</b>
              <p className="muted small">
                Нажми «Забрать конфиг» на своём основном аккаунте слева — программа скопирует твои бинды, настройки камеры, графику и autoexec. Затем сможешь в один клик перекинуть их на любой другой аккаунт.
              </p>
            </div>
          ) : (
            <div className="cfg__cards">
              {data.profiles.map((prof) => {
                const boundAccounts = dotaAccounts.filter((a) => a.bound_profile === prof.id);
                return (
                  <div key={prof.id} className="cfg-prof glass glass--inset">
                    <div className="cfg-prof__top">
                      <div>
                        <div className="cfg-prof__name">
                          <b>{prof.name}</b>
                          {data.default_profile === prof.id && <span className="cfg-badge cfg-badge--accent">По умолчанию</span>}
                        </div>
                        <span className="small muted">
                          {prof.source_name ? `Из: ${prof.source_name} · ` : ''}
                          {prof.files.length} {plural(prof.files.length, 'файл', 'файла', 'файлов')} · {fmtSize(prof.size)} · {fmtTime(prof.updated)}
                        </span>
                        {prof.note && <p className="cfg-prof__note small">{prof.note}</p>}
                      </div>
                      <button
                        className="btn btn--sm btn--ghost"
                        title="Удалить профиль"
                        onClick={() => delMut.mutate(prof.id)}
                      >
                        <Ti icon={Trash2} />
                      </button>
                    </div>

                    <div className="cfg-chips">
                      {prof.categories.map((c) => (
                        <span key={c} className="cfg-chip cfg-chip--accent">
                          {CAT_SHORT[c] ?? c}
                        </span>
                      ))}
                      {boundAccounts.length > 0 && (
                        <span className="cfg-chip cfg-chip--ok" title={boundAccounts.map((a) => a.name).join(', ')}>
                          Авто: {boundAccounts.map((a) => a.name).join(', ')}
                        </span>
                      )}
                    </div>

                    <div className="cfg-prof__actions">
                      <button
                        className="btn btn--sm btn--accent"
                        disabled={data.dota_running || !dotaAccounts.length}
                        onClick={() => setApplyModal({ profile: prof })}
                      >
                        <Ti icon={Upload} />
                        Вставить на аккаунт…
                      </button>
                      {dotaAccounts.length > 1 && (
                        <button
                          className="btn btn--sm"
                          disabled={data.dota_running || applyAllMut.isPending}
                          onClick={() =>
                            applyAllMut.mutate({
                              profile_id: prof.id,
                              categories: prof.categories.filter((c) => c !== 'grid'),
                            })
                          }
                          title="Применить этот конфиг сразу на все аккаунты Steam на этом ПК (кроме сетки героев)"
                        >
                          На все ({dotaAccounts.length})
                        </button>
                      )}
                      <button className="btn btn--sm btn--ghost" onClick={() => setEditing(prof)}>
                        Autoexec / файлы
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Backups & History collapsible */}
      {(data.backups.length > 0 || data.history.length > 0) && (
        <div className="cfg__footer glass glass--inset">
          <button className="cfg__footer-toggle" onClick={() => setShowBackups((v) => !v)}>
            <span>
              <Ti icon={RotateCcw} />
              <b>Резервные копии ({data.backups.length}) и история ({data.history.length})</b>
            </span>
            <span className="small muted">{showBackups ? 'Скрыть' : 'Показать'} <ChevronsUp size={11} style={{ rotate: showBackups ? '0deg' : '180deg' }} /></span>
          </button>
          <AnimatePresence initial={false}>
            {showBackups && (
              <motion.div
                className="cfg__footer-body"
                initial={{ y: -4, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: -4, opacity: 0 }}
                transition={{ duration: calm ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
              >
                {data.backups.length > 0 && (
                  <div className="cfg__list-block">
                    <span className="label">Резервные копии (делаются перед каждой заменой)</span>
                    <ul className="cfg__list">
                      {data.backups.slice(0, 10).map((b) => (
                        <li key={`${b.account_id}-${b.id}`}>
                          <span className="cfg__list-main">
                            <b>{accName(b.account_id)}</b>
                            <span className="muted small">
                              {fmtTime(b.time)} {b.reason ? `· ${b.reason}` : ''} · {b.files.length} {plural(b.files.length, 'файл', 'файла', 'файлов')}
                            </span>
                          </span>
                          <button
                            className="btn btn--sm"
                            disabled={data.dota_running || restoreMut.isPending}
                            onClick={() => restoreMut.mutate({ account_id: b.account_id, backup_id: b.id })}
                          >
                            <Ti icon={RotateCcw} />
                            Откатить
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {data.history.length > 0 && (
                  <div className="cfg__list-block">
                    <span className="label">История применений</span>
                    <ul className="cfg__list">
                      {data.history.slice(0, 8).map((h, idx) => (
                        <li key={`${h.ts}-${idx}`}>
                          <span className="cfg__list-main">
                            <b>{h.profile_name}</b> <ArrowRight size={12} /> <b>{accName(h.account_id)}</b>
                            {h.auto && <span className="cfg-badge cfg-badge--ok">авто</span>}
                          </span>
                          <span className="small muted">
                            {fmtTime(h.ts)} · {h.files} {plural(h.files, 'файл', 'файла', 'файлов')}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
        </>
      )}

      {/* Modals */}
      <CaptureSheet
        account={captureAcc}
        categories={data.categories}
        onClose={() => setCaptureAcc(null)}
        onDone={(msg) => {
          setCaptureAcc(null);
          invalidate();
          flash('ok', msg);
        }}
      />

      <ImportSheet
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onDone={(msg) => {
          setImportOpen(false);
          invalidate();
          flash('ok', msg);
        }}
      />

      <ApplySheet
        target={applyModal}
        accounts={dotaAccounts}
        categories={data.categories}
        dotaRunning={data.dota_running}
        onClose={() => setApplyModal(null)}
        onDone={(msg) => {
          setApplyModal(null);
          invalidate();
          flash('ok', msg);
        }}
      />

      <EditProfileSheet
        profile={editing}
        accounts={dotaAccounts}
        onClose={() => setEditing(null)}
        onDone={(msg) => {
          setEditing(null);
          invalidate();
          flash('ok', msg);
        }}
      />
    </div>
  );
}

function CaptureSheet({
  account,
  categories,
  onClose,
  onDone,
}: {
  account: SteamAccountCfg | null;
  categories: ConfigCategory[];
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [cats, setCats] = useState<string[]>(DEFAULT_CATS);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (account) {
      setName(`Конфиг ${account.name}`);
      setNote('');
      setCats(DEFAULT_CATS);
      setErr(null);
    }
  }, [account]);

  const mut = useMutation({
    mutationFn: () =>
      api<ConfigProfile>('/dota-configs/capture', {
        method: 'POST',
        body: { account_id: account!.account_id, name, note, categories: cats },
      }),
    onSuccess: (p) => onDone(`Конфиг «${p.name}» сохранён (${p.files.length} ${plural(p.files.length, 'файл', 'файла', 'файлов')}).`),
    onError: (e) => setErr(e instanceof Error ? e.message : String(e)),
  });

  const toggleCat = (id: string) =>
    setCats((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  return (
    <Sheet open={!!account} onClose={onClose} title={`Забрать конфиг с ${account?.name ?? ''}`}>
      <div className="cfg-modal">
        {err && <ErrorBox error={err} />}
        <label className="field">
          <span className="label">Название профиля</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например: Основной (Carry)" maxLength={80} />
        </label>
        <label className="field">
          <span className="label">Заметка (необязательно)</span>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Быстрые касты, 1440p без рамки…" maxLength={240} />
        </label>
        <div className="field">
          <span className="label">Какие разделы сохранить</span>
          <div className="cfg-cat-list">
            {categories.map((c) => (
              <label key={c.id} className={`cfg-cat ${cats.includes(c.id) ? 'is-on' : ''}`}>
                <input type="checkbox" checked={cats.includes(c.id)} onChange={() => toggleCat(c.id)} />
                <span>
                  <b>{c.label}</b>
                  <small className="muted">{c.hint}</small>
                </span>
              </label>
            ))}
          </div>
        </div>
        <div className="row cfg-modal__foot">
          <button className="btn btn--ghost" onClick={onClose}>Отмена</button>
          <button className="btn btn--accent" disabled={!name.trim() || !cats.length || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending ? 'Сохраняю…' : 'Сохранить в программу'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function ImportSheet({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (msg: string) => void }) {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setNote('');
      setFiles([]);
      setErr(null);
    }
  }, [open]);

  const mut = useMutation({
    mutationFn: async () => {
      const bufs = await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer())));
      return apiUpload<ConfigProfile & { skipped?: string[] }>(
        '/dota-configs/import',
        { name, note, filenames: files.map((f) => f.name) },
        bufs,
      );
    },
    onSuccess: (p) => {
      const sk = p.skipped?.length ? ` (пропущено: ${p.skipped.join(', ')})` : '';
      onDone(`Импортирован «${p.name}» (${p.files.length} ${plural(p.files.length, 'файл', 'файла', 'файлов')})${sk}.`);
    },
    onError: (e) => setErr(e instanceof Error ? e.message : String(e)),
  });

  return (
    <Sheet open={open} onClose={onClose} title="Импорт файлов конфига">
      <div className="cfg-modal">
        {err && <ErrorBox error={err} />}
        <p className="hint">
          Подходят файлы Dota 2: <code>dotakeys_personal.lst</code>, <code>user_convars_0_slot0.vcfg</code>, <code>machine_convars.vcfg</code>, <code>video.txt</code>, <code>autoexec.cfg</code> (или любой свой <code>*.cfg</code>) и <code>hero_grid_config.json</code>.
        </p>
        <label className="field">
          <span className="label">Название профиля</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например: Конфиг друга / Про-игрока" maxLength={80} />
        </label>
        <label className="field">
          <span className="label">Заметка</span>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Откуда конфиг…" maxLength={240} />
        </label>
        <div className="field">
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".cfg,.vcfg,.lst,.txt,.json"
            hidden
            onChange={(e) => {
              const list = Array.from(e.target.files ?? []);
              if (list.length) {
                setFiles(list);
                if (!name) setName(list[0]!.name.replace(/\.[^.]+$/, ''));
              }
              e.target.value = '';
            }}
          />
          <button className="btn" onClick={() => inputRef.current?.click()}>
            <Ti icon={FolderOpen} />
            {files.length ? `Выбрано файлов: ${files.length}` : 'Выбрать файлы конфига…'}
          </button>
          {files.length > 0 && (
            <div className="cfg-chips">
              {files.map((f) => (
                <span key={f.name} className="cfg-chip">{f.name}</span>
              ))}
            </div>
          )}
        </div>
        <div className="row cfg-modal__foot">
          <button className="btn btn--ghost" onClick={onClose}>Отмена</button>
          <button className="btn btn--accent" disabled={!name.trim() || !files.length || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending ? 'Импортирую…' : 'Импортировать'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function ApplySheet({
  target,
  accounts,
  categories,
  dotaRunning,
  onClose,
  onDone,
}: {
  target: { profile: ConfigProfile; targetAccountId?: number } | null;
  accounts: SteamAccountCfg[];
  categories: ConfigCategory[];
  dotaRunning: boolean;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [accId, setAccId] = useState<number>(0);
  const [cats, setCats] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (target) {
      setAccId(target.targetAccountId ?? accounts[0]?.account_id ?? 0);
      setCats(target.profile.categories.filter((c) => c !== 'grid'));
      setErr(null);
    }
  }, [target, accounts]);

  const mut = useMutation({
    mutationFn: () =>
      api<{ written: string[]; backup_id: string | null }>('/dota-configs/apply', {
        method: 'POST',
        body: { profile_id: target!.profile.id, account_id: accId, categories: cats },
      }),
    onSuccess: (res) => {
      const acc = accounts.find((a) => a.account_id === accId)?.name ?? accId;
      onDone(`«${target!.profile.name}» применён на ${acc} (${res.written.length} ${plural(res.written.length, 'файл', 'файла', 'файлов')}${res.backup_id ? ', бэкап сохранён' : ''}).`);
    },
    onError: (e) => setErr(e instanceof Error ? e.message : String(e)),
  });

  const avail = categories.filter((c) => target?.profile.categories.includes(c.id));
  const toggleCat = (id: string) =>
    setCats((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  return (
    <Sheet open={!!target} onClose={onClose} title={`Применить «${target?.profile.name ?? ''}»`}>
      <div className="cfg-modal">
        {err && <ErrorBox error={err} />}
        {dotaRunning && (
          <div className="cfg__banner cfg__banner--warn">
            <Ti icon={TriangleAlert} />
            <span>Закрой Dota 2 перед записью конфига.</span>
          </div>
        )}
        <label className="field">
          <span className="label">На какой аккаунт Steam вставить</span>
          <select className="input cfg__select" value={accId} onChange={(e) => setAccId(Number(e.target.value))}>
            {accounts.map((a) => (
              <option key={a.account_id} value={a.account_id}>
                {a.name} (ID {a.account_id}){a.active ? ' — активен' : ''}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span className="label">Что перенести</span>
          <div className="cfg-cat-list">
            {avail.map((c) => (
              <label key={c.id} className={`cfg-cat ${cats.includes(c.id) ? 'is-on' : ''}`}>
                <input type="checkbox" checked={cats.includes(c.id)} onChange={() => toggleCat(c.id)} />
                <span>
                  <b>{c.label}</b>
                  <small className="muted">{c.hint}</small>
                </span>
              </label>
            ))}
          </div>
        </div>
        <p className="hint">Текущие файлы выбранного аккаунта автоматически сохранятся в резервную копию — их всегда можно откатить в один клик.</p>
        <div className="row cfg-modal__foot">
          <button className="btn btn--ghost" onClick={onClose}>Отмена</button>
          <button className="btn btn--accent" disabled={dotaRunning || !accId || !cats.length || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending ? 'Записываю…' : 'Применить конфиг'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function EditProfileSheet({
  profile,
  accounts,
  onClose,
  onDone,
}: {
  profile: ConfigProfile | null;
  accounts: SteamAccountCfg[];
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [autoexec, setAutoexec] = useState('');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (profile) {
      setName(profile.name);
      setNote(profile.note);
      setAutoexec(profile.autoexec_text ?? '');
      setErr(null);
    }
  }, [profile]);

  const saveMut = useMutation({
    mutationFn: () =>
      api(`/dota-configs/profiles/${encodeURIComponent(profile!.id)}`, {
        method: 'PATCH',
        body: { name, note, autoexec_text: autoexec },
      }),
    onSuccess: () => onDone(`Профиль «${name}» обновлён.`),
    onError: (e) => setErr(e instanceof Error ? e.message : String(e)),
  });

  const refreshMut = useMutation({
    mutationFn: () =>
      api('/dota-configs/capture', {
        method: 'POST',
        body: {
          account_id: profile!.source_account!,
          name: name || profile!.name,
          note,
          categories: profile!.categories,
          profile_id: profile!.id,
        },
      }),
    onSuccess: () => onDone(`Профиль «${name}» переснят с аккаунта ${profile!.source_name}.`),
    onError: (e) => setErr(e instanceof Error ? e.message : String(e)),
  });

  const canRefresh = !!profile?.source_account && accounts.some((a) => a.account_id === profile.source_account);

  return (
    <Sheet open={!!profile} onClose={onClose} title={`Профиль «${profile?.name ?? ''}»`} wide>
      <div className="cfg-modal">
        {err && <ErrorBox error={err} />}
        <div className="cfg-modal__two">
          <label className="field">
            <span className="label">Название</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </label>
          <label className="field">
            <span className="label">Заметка</span>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={240} />
          </label>
        </div>

        <div className="field">
          <span className="label">Файлы внутри профиля ({profile?.files.length ?? 0})</span>
          <div className="cfg-chips">
            {profile?.files.map((f) => (
              <span key={f.key} className="cfg-chip" title={f.label}>
                {f.key} · {fmtSize(f.size)}
              </span>
            ))}
          </div>
        </div>

        <div className="field">
          <div className="cfg-modal__ae-head">
            <span className="label">Autoexec.cfg (применяется в game/dota/cfg/autoexec.cfg)</span>
            <div className="cfg-snippets">
              {AUTOEXEC_SNIPPETS.map((s) => (
                <button
                  key={s.line}
                  type="button"
                  className="chip-btn"
                  onClick={() => setAutoexec((t) => (t.includes(s.line) ? t : `${t.trimEnd()}${t.trim() ? '\n' : ''}${s.line}\n`))}
                >
                  + {s.label}
                </button>
              ))}
            </div>
          </div>
          <textarea
            className="input cfg-editor mono"
            rows={8}
            value={autoexec}
            onChange={(e) => setAutoexec(e.target.value)}
            placeholder="// Консольные команды Dota 2 (например: dota_minimap_hero_size 800)"
            spellCheck={false}
          />
        </div>

        <div className="row cfg-modal__foot">
          {canRefresh && (
            <button className="btn btn--sm" onClick={() => refreshMut.mutate()} disabled={refreshMut.isPending}>
              <Ti icon={RefreshCw} />
              Обновить с {profile?.source_name}
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button className="btn btn--ghost" onClick={onClose}>Отмена</button>
          <button className="btn btn--accent" disabled={!name.trim() || saveMut.isPending} onClick={() => saveMut.mutate()}>
            {saveMut.isPending ? 'Сохраняю…' : 'Сохранить'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

const LAUNCH_FLAGS: { flag: string; label: string; hint: string; exclusive?: string[] }[] = [
  { flag: '-novid', label: '-novid', hint: 'Убирает заставку при запуске Доты' },
  { flag: '-high', label: '-high', hint: 'Высокий приоритет процесса в Windows' },
  { flag: '-map dota', label: '-map dota', hint: 'Загружает карту заранее при старте игры' },
  { flag: '-console', label: '-console', hint: 'Включает консоль разработчика' },
  { flag: '-language russian', label: '-language russian', hint: 'Русский язык интерфейса в Доте' },
  { flag: '-dx11', label: '-dx11', hint: 'Рендер DirectX 11', exclusive: ['-vulkan'] },
  { flag: '-vulkan', label: '-vulkan', hint: 'Рендер Vulkan (иногда плавнее на AMD/Linux)', exclusive: ['-dx11'] },
  { flag: '+fps_max 240', label: '+fps_max 240', hint: 'Ограничение FPS до 240 (меньше нагрев в меню)' },
];

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasFlag(opts: string, flag: string): boolean {
  const re = new RegExp(`(^|\\s)${escapeRe(flag)}(\\s|$)`, 'i');
  return re.test(opts);
}

function removeFlag(opts: string, flag: string): string {
  const re = new RegExp(`(^|\\s)${escapeRe(flag)}(?=\\s|$)`, 'ig');
  return opts.replace(re, ' ').replace(/\s+/g, ' ').trim();
}

function toggleLaunchFlag(opts: string, flag: string, exclusive?: string[]): string {
  if (hasFlag(opts, flag)) return removeFlag(opts, flag);
  let next = opts;
  for (const ex of exclusive ?? []) next = removeFlag(next, ex);
  return `${next} ${flag}`.replace(/\s+/g, ' ').trim();
}

function LaunchOptionsPanel({
  accounts,
  defaultAccountId,
  steamRunning,
  dotaRunning,
  onSaved,
  onError,
}: {
  accounts: SteamAccountCfg[];
  defaultAccountId: number;
  steamRunning: boolean;
  dotaRunning: boolean;
  onSaved: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [accId, setAccId] = useState<number>(defaultAccountId);
  const acc = accounts.find((a) => a.account_id === accId) ?? accounts[0]!;
  const [value, setValue] = useState<string>(acc?.launch_options ?? '');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const found = accounts.find((a) => a.account_id === accId) ?? accounts[0];
    if (found) setValue(found.launch_options ?? '');
  }, [accId, accounts]);

  const saveMut = useMutation({
    mutationFn: () =>
      api<{ ok: boolean; launch_options: string; backup?: string }>('/dota-configs/launch-options', {
        method: 'PUT',
        body: { account_id: acc.account_id, options: value.trim() },
      }),
    onSuccess: () => onSaved(`Параметры запуска для ${acc.name} записаны в Steam (бэкап localconfig.vdf сохранён).`),
    onError: (e) => onError(e instanceof Error ? e.message : String(e)),
  });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value.trim());
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onError('Не получилось скопировать в буфер обмена.');
    }
  };

  const blocked = steamRunning || dotaRunning;
  const dirty = value.trim() !== (acc?.launch_options ?? '').trim();

  return (
    <section className="cfg-launch glass glass--inset">
      <div className="cfg-launch__head">
        <div>
          <h3 className="section-title">
            <Ti icon={Zap} />
            Параметры запуска Dota 2 в Steam
          </h3>
          <p className="small muted">
            Быстро собери нужные флаги запуска для аккаунта — можно скопировать в свойства Доты в Steam или записать прямо в <code>localconfig.vdf</code> (когда Steam закрыт).
          </p>
        </div>
        <label className="cfg__select-wrap">
          <span className="small muted">Аккаунт:</span>
          <select className="input cfg__select" value={acc.account_id} onChange={(e) => setAccId(Number(e.target.value))}>
            {accounts.map((a) => (
              <option key={a.account_id} value={a.account_id}>
                {a.name}{a.active ? ' (активен)' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="cfg-flags">
        {LAUNCH_FLAGS.map((f) => {
          const on = hasFlag(value, f.flag);
          return (
            <button
              key={f.flag}
              type="button"
              className={`cfg-flag ${on ? 'is-on' : ''}`}
              title={f.hint}
              onClick={() => setValue((cur) => toggleLaunchFlag(cur, f.flag, f.exclusive))}
            >
              <span className="mono">{f.label}</span>
              <small>{f.hint}</small>
            </button>
          );
        })}
      </div>

      <div className="cfg-launch__bar">
        <input
          className="input mono cfg-launch__input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="-novid -high -map dota -console"
          spellCheck={false}
        />
        <button type="button" className="btn btn--sm" onClick={() => void copy()} disabled={!value.trim()}>
          <Ti icon={copied ? Check : Sparkles} />
          {copied ? 'Скопировано' : 'Скопировать'}
        </button>
        <button
          type="button"
          className="btn btn--sm btn--accent"
          onClick={() => saveMut.mutate()}
          disabled={blocked || !dirty || saveMut.isPending}
          title={blocked ? 'Закрой Steam и Dota 2 перед записью (Steam перезаписывает localconfig.vdf при выходе)' : 'Записать в Steam localconfig.vdf'}
        >
          <Ti icon={Upload} />
          {saveMut.isPending ? 'Записываю…' : 'Записать в Steam'}
        </button>
      </div>

      {blocked && (
        <p className="cfg-launch__warn small">
          <Ti icon={TriangleAlert} />
          <span>
            {dotaRunning ? 'Dota 2 и Steam запущены' : 'Steam сейчас запущен'} — для прямой записи в <code>localconfig.vdf</code> нужно закрыть Steam (иначе он перезапишет файл при выходе), либо нажми «Скопировать» и вставь в Steam → ПКМ по Dota 2 → Свойства → Параметры запуска.
          </span>
        </p>
      )}
    </section>
  );
}
