/**
 * «Оформление игры»: the warning, the switch that unlocks installing (off by default), where things
 * go (voice language folder, read from Dota and never changed), what is installed, «Убрать всё».
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '../../api/client';
import { useUi } from '../../state/ui';
import { Ti } from '../Icons';
import { Check, KeyRound, RotateCcw, Shield, TriangleAlert } from '../glyphs';
import { ErrorBox, plural, Toggle } from '../ui';

export interface ModsStatus {
  dota: string | null;
  running: boolean | null;
  language: string | null;
  language_source: string | null;
  folder: string | null;
  usable: boolean;
  launch_language_warning?: string | null;
  other_packs: string[];
  all_other_packs?: { folder: string; name: string; path: string }[];
  background: { path: string; bytes: number; language: string; time: number; clean: boolean; hero: string; grid: string; menu: boolean; label: string } | null;
  fonts: string[];
  packs?: { id: string; name: string; path: string; bytes: number; files: number; top: string[]; intact: boolean; kind?: string; is_terrain?: boolean; map_stale?: boolean }[];
  cursor?: { id: string; name: string; path: string; count: number; bytes: number; time: number } | null;
  cursor_intact?: boolean | null;
  fonts_intact: boolean | null;
  background_intact: boolean | null;
  menu_client: string | null;
  safe_mode?: boolean;
  safe_mode_since?: number | null;
  stashed?: { background: boolean; fonts: number; packs: number; cursor?: boolean };
  dota_clean?: boolean;
  error: string | null;
}

export function useModsStatus() {
  return useQuery({ queryKey: ['game-mods'], queryFn: () => api<ModsStatus>('/game-mods/status'), refetchInterval: 4000, retry: false });
}

const LANGS: Record<string, string> = { russian: 'русский', english: 'английский', ukrainian: 'украинский', schinese: 'китайский', koreana: 'корейский', spanish: 'испанский', portuguese: 'португальский', brazilian: 'бразильский' };

/** Why installing is not possible right now, or null. */
export function blocker(s: ModsStatus | undefined, enabled: boolean): string | null {
  if (s?.safe_mode) return 'Включён СЕЙВ-режим: фон меню, кастомные шрифты и VPK заблокированы. Выключи СЕЙВ-режим сверху, если хочешь вернуть моды.';
  if (!enabled) return 'Сначала включи «Оформление игры» выше и прочитай предупреждение.';
  if (!s) return 'Проверяю Доту…';
  if (!s.dota) return s.error ?? 'Не нашёл Dota 2.';
  if (s.running) return 'Дота запущена: закрой её полностью, в том числе из трея Steam.';
  if (s.running === null) return s.error ?? 'Не удалось проверить, запущена ли Дота.';
  return null;
}

export function SafeModeBar() {
  const status = useModsStatus();
  const qc = useQueryClient();
  const s = status.data;
  const mut = useMutation({
    mutationFn: (body: { enabled: boolean; restore?: boolean }) =>
      api<{
        safe_mode: boolean;
        removed?: { background: boolean; fonts: boolean; packs: number };
        restored?: { background: boolean; fonts: boolean; packs: number };
        errors?: string[];
      }>('/game-mods/safe-mode', { method: 'POST', body }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['game-mods'] });
      void qc.invalidateQueries({ queryKey: ['look-downloads'] });
    },
  });

  const safeOn = !!s?.safe_mode;
  const activeCount = (s?.background ? 1 : 0) + (s?.fonts?.length ? 1 : 0) + (s?.packs?.length ?? 0) + (s?.cursor ? 1 : 0);
  const stashedCount = (s?.stashed?.background ? 1 : 0) + (s?.stashed?.fonts ? 1 : 0) + (s?.stashed?.packs ?? 0) + (s?.stashed?.cursor ? 1 : 0);
  const stray = s?.all_other_packs ?? [];

  return (
    <div className={`safe-bar glass ${safeOn ? 'is-on' : ''}`}>
      <div className="safe-bar__main">
        <div className="safe-bar__title">
          <span className={`safe-bar__icon ${safeOn ? 'is-on' : ''}`}>
            <Ti icon={safeOn ? KeyRound : Shield} />
          </span>
          <div>
            <div className="safe-bar__head">
              <b>СЕЙВ-режим {safeOn ? 'ВКЛЮЧЁН' : ''}</b>
              {safeOn ? (
                stray.length === 0 ? (
                  <span className="safe-bar__pill is-ok">
                    <Ti icon={Check} />
                    Файлы Доты чистые (0 модов)
                  </span>
                ) : (
                  <span className="safe-bar__pill is-warn">
                    <Ti icon={TriangleAlert} />
                    Найдено сторонних VPK: {stray.length}
                  </span>
                )
              ) : activeCount > 0 ? (
                <span className="safe-bar__pill">
                  Активно модов: {activeCount}
                </span>
              ) : (
                <span className="safe-bar__pill is-ok">
                  <Ti icon={Check} />
                  Моды не стоят
                </span>
              )}
            </div>
            <p className="muted small" style={{ margin: '2px 0 0' }}>
              {safeOn
                ? 'Фон меню, кастомные шрифты и VPK полностью убраны из папок Dota 2 и заблокированы до выключения. Сетки героев и конфиги клавиш работают как обычно.'
                : 'Убирает из папок Dota 2 все VPK, кастомный фон и шрифты (возвращает оригиналы Valve) и блокирует их включение, пока сам не выключишь.'}
            </p>
            {safeOn && stray.length > 0 && (
              <p className="warn small" style={{ margin: '6px 0 0' }}>
                Внимание: в папках Доты найдены VPK, поставленные не через эту программу:{' '}
                {stray.map((p) => `${p.folder}/${p.name}`).join(', ')}. Удали их вручную или через «Проверить целостность» в Steam.
              </p>
            )}
            {s?.running && (
              <p className="warn small" style={{ margin: '6px 0 0' }}>
                Dota 2 сейчас запущена — закрой игру, чтобы переключить СЕЙВ-режим.
              </p>
            )}
            {mut.error && <ErrorBox error={mut.error} />}
            {mut.data?.errors?.length ? (
              <p className="warn small" style={{ margin: '6px 0 0' }}>
                Не всё удалось вернуть: {mut.data.errors.join('; ')}
              </p>
            ) : null}
          </div>
        </div>

        <div className="safe-bar__actions">
          {safeOn ? (
            <>
              {stashedCount > 0 && (
                <button
                  className="btn btn--sm"
                  disabled={!!s?.running || mut.isPending}
                  onClick={() => mut.mutate({ enabled: false, restore: true })}
                  title="Выключить СЕЙВ-режим и вернуть сохранённые ранее фон, шрифт и VPK"
                >
                  <Ti icon={RotateCcw} />
                  {mut.isPending ? 'Возвращаю…' : `Вернуть моды (${stashedCount})`}
                </button>
              )}
              <button
                className="btn btn--sm btn--ghost"
                disabled={mut.isPending}
                onClick={() => mut.mutate({ enabled: false, restore: false })}
                title="Выключить СЕЙВ-режим, оставив Dota 2 чистой"
              >
                Выключить СЕЙВ
              </button>
            </>
          ) : (
            <button
              className="btn btn--sm btn--accent"
              disabled={!!s?.running || mut.isPending}
              onClick={() => mut.mutate({ enabled: true })}
              title="Убрать все VPK, фон и шрифты из Dota 2 и заблокировать их до выключения"
            >
              <Ti icon={Shield} />
              {mut.isPending
                ? 'Очищаю Доту…'
                : activeCount > 0
                  ? `Включить СЕЙВ (убрать ${activeCount} ${plural(activeCount, 'мод', 'мода', 'модов')})`
                  : 'Включить СЕЙВ'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function ModsGate() {
  const enabled = useUi((s) => s.gameMods);
  const set = useUi((s) => s.set);
  const status = useModsStatus();
  const qc = useQueryClient();
  const s = status.data;
  const remove = useMutation({
    mutationFn: () => api<{ removed: { background: boolean; fonts: boolean; packs: boolean; cursor?: boolean } }>('/game-mods/remove', { body: { what: 'all' } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['game-mods'] }),
  });
  const installed = !!s?.background || !!s?.fonts.length || !!s?.packs?.length || !!s?.cursor;
  return (
    <div className={`mods-gate ${enabled ? 'is-on' : ''}`}>
      <details className="mods-gate__warn" open={!enabled}>
        <summary>
          <b>{enabled ? 'Оформление игры включено — изменение файлов игры на свой риск' : 'Это изменение файлов игры — на свой риск.'}</b>
        </summary>
        <ul>
          <li>Правила Steam формально запрещают менять файлы игры. Банов за фон меню и шрифты не известно.</li>
          <li>В 2022 году Valve на время отключала вход в онлайн с изменёнными файлами. Если такое повторится — нажми «Убрать всё».</li>
          <li>После патча Доты мод может перестать работать или спрятать новые элементы меню — тогда убери его и собери заново после обновления программы.</li>
          <li>Ставится только при закрытой Доте. Фон — отдельным файлом в папке языка озвучки, файлы Доты не меняются. Свои VPK — тоже отдельными файлами там же. Шрифт заменяет файлы Доты, но оригиналы сначала копируются к нам, и «Убрать всё» их возвращает (или «Проверить целостность» в Steam).</li>
        </ul>
      </details>
      <div className="mods-gate__toggle">
        <Toggle
          on={enabled && !s?.safe_mode}
          onChange={(gameMods) => {
            if (!s?.safe_mode) set({ gameMods });
          }}
          label={<b>{s?.safe_mode ? 'Оформление игры заблокировано СЕЙВ-режимом' : 'Включить «Оформление игры»'}</b>}
        />
      </div>
      {s && (
        <div className="mods-gate__state">
          {!s.dota ? (
            <p className="warn small">{s.error ?? 'Не нашёл Dota 2 в библиотеках Steam.'}</p>
          ) : (
            <>
              <p className="small">
                Язык озвучки: <b>{LANGS[s.language ?? ''] ?? s.language}</b> <span className="muted">({s.language_source})</span>
                {s.usable ? (
                  <>
                    {' '}
                    — фон ляжет в <code>…\game\dota_{s.language}</code>.
                  </>
                ) : null}
              </p>
              {s.launch_language_warning && (
                <p className="warn small">{s.launch_language_warning}</p>
              )}
              {!s.usable && (
                <p className="warn small">
                  Дота не читает папку английского языка, поэтому фон меню с английской озвучкой не заработает. Поставь в Доте другую озвучку:
                  «Настройки → Звук → Язык озвучки» (например, русский; Steam докачает пакет, текст интерфейса не изменится). Если в параметрах
                  запуска Доты есть <code>-language</code> — убери его. Программа сама настройки Доты не меняет. Шрифт от языка не зависит.
                </p>
              )}
              {!!s.other_packs.length && (
                <p className="hint">
                  В папке языка уже есть чужие моды: {s.other_packs.join(', ')}. Если они тоже меняют меню, в игре победит один из них.
                </p>
              )}
              {s.running && <p className="warn small">Дота запущена — ставить и убирать можно только при закрытой.</p>}
              {s.background && (
                <p className="small">
                  Фон меню стоит{s.background_intact === false ? ', но файл изменён или удалён (обновление Steam?)' : ''} · {Math.round(s.background.bytes / 1e6)} МБ ·{' '}
                  {new Date(s.background.time * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                </p>
              )}
              {!!s.packs?.length && <p className="small">Своих VPK стоит: {s.packs.length}.</p>}
              {s.cursor && (
                <p className="small">
                  Курсор стоит: <b>{s.cursor.name}</b> ({s.cursor.count} файлов{s.cursor_intact === false ? ' — часть изменена или возвращена Steam' : ''}).
                </p>
              )}
              {!!s.fonts.length && (
                <p className="small">
                  Шрифт стоит: {s.fonts.length} файлов Доты заменено{s.fonts_intact === false ? ' — но Steam вернул часть оригиналов (проверка целостности?)' : ''}.
                </p>
              )}
              {s.menu_client && <p className="hint">Меню Доты в программе — {s.menu_client}. После крупного обновления Доты пересобери фон.</p>}
            </>
          )}
          {installed && (
            <button className="btn btn--sm" disabled={!!s.running || remove.isPending} onClick={() => remove.mutate()}>
              {remove.isPending ? 'Убираю…' : 'Убрать всё'}
            </button>
          )}
          {remove.data && <p className="small c-good">Убрано: {[remove.data.removed.background && 'фон', remove.data.removed.fonts && 'шрифт', remove.data.removed.packs && 'свои VPK', remove.data.removed.cursor && 'курсор'].filter(Boolean).join(', ') || 'ничего не стояло'}. Оригиналы Доты на месте.</p>}
          {remove.error && <ErrorBox error={remove.error} />}
        </div>
      )}
      {status.error && <ErrorBox error={status.error} />}
    </div>
  );
}
