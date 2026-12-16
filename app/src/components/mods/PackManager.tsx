/**
 * «Свои VPK»: the user's own VPK mods put into Dota the same way as our menu background — each into
 * a free pakNN_dir.vpk of the voice language folder (backend/drafter/game_mods/install.py), never
 * over another file, removed one by one or with «Убрать всё».
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, FileArchive, Layers, Trash2, Upload } from '../glyphs';
import { useRef, useState } from 'react';

import { api, apiBytes } from '../../api/client';
import { useUi } from '../../state/ui';
import { ExternalLink } from '../ExternalLink';
import { Ti } from '../Icons';
import { ErrorBox } from '../ui';
import { blocker, useModsStatus } from './ModsGate';

interface Installed {
  installed?: Installed[];
  errors?: string[];
  id: string;
  name: string;
  path: string;
  files: number;
  bytes: number;
  overlaps: { pack: string; files: number; example: string }[];
}

const MAX = 1_500_000_000;
const size = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} МБ` : `${Math.max(1, Math.round(n / 1e3))} КБ`);
const shortRelPath = (p: string) => {
  const norm = p.replace(/\\/g, '/');
  const low = norm.toLowerCase();
  const cIdx = low.lastIndexOf('/dota/resource/cursor');
  if (cIdx >= 0) return norm.slice(cIdx + 1);
  const idx = low.lastIndexOf('/dota_');
  return idx >= 0 ? norm.slice(idx + 1) : (norm.split('/').pop() ?? p);
};

export function PackManager() {
  const enabled = useUi((s) => s.gameMods);
  const status = useModsStatus();
  const s = status.data;
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [tooBig, setTooBig] = useState<string | null>(null);
  const block = blocker(s, enabled) ?? (s && !s.usable ? 'Дота не читает папку английской озвучки — поставь другой язык озвучки (подробно выше).' : null);
  const add = useMutation({
    mutationFn: (f: File) => apiBytes<Installed>(`/game-mods/packs?accept=true&name=${encodeURIComponent(f.name)}`, f),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['game-mods'] });
      void qc.invalidateQueries({ queryKey: ['look-downloads'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api('/game-mods/remove', { body: { what: 'pack', id } }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['game-mods'] });
      void qc.invalidateQueries({ queryKey: ['look-downloads'] });
    },
  });
  const removeCursor = useMutation({
    mutationFn: () => api('/game-mods/remove', { body: { what: 'cursor' } }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['game-mods'] });
      void qc.invalidateQueries({ queryKey: ['look-downloads'] });
    },
  });
  const packs = s?.packs ?? [];
  const cursor = s?.cursor ?? null;
  return (
    <div className="packs">
      <div className="panel__head">
        <h2>
          <Ti icon={FileArchive} />
          Свои VPK
        </h2>
        <button className="btn btn--sm btn--accent" disabled={!!block || add.isPending} onClick={() => input.current?.click()}>
          <Ti icon={Upload} />
          {add.isPending ? 'Ставлю…' : 'Добавить .vpk или .zip'}
        </button>
      </div>
      <p className="hint">
        Выбери один <code>.vpk</code> или <code>.zip</code> с модами до 1,5 ГБ, например из каталога <ExternalLink href="https://h6rd.github.io/Dota2PornFxWeb/">Dota2PornFx</ExternalLink>.
        Моды устанавливаются в папку озвучки
        {s?.usable && s.language ? (
          <>
            {' '}
            <code>…\game\dota_{s.language}</code>
          </>
        ) : null}. Новый ландшафт заменяет прежний. Многотомные архивы (<code>_000.vpk</code>, <code>_001.vpk</code>…) не подходят.
      </p>
      {block && <p className="warn small">{block}</p>}
      <input
        ref={input}
        type="file"
        accept=".vpk,.zip"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (f.size > MAX) return setTooBig(`${f.name}: больше 1,5 ГБ`);
          setTooBig(null);
          add.mutate(f);
        }}
      />
      {tooBig && <p className="small c-bad">{tooBig}</p>}
      {add.error && <ErrorBox error={add.error} />}
      {add.data && (
        <div className="small">
          {(add.data.installed ?? [add.data]).map((x) => (
            <p key={x.id} className="c-good">
              {x.name} поставлен в <code>{shortRelPath(x.path)}</code> · {x.files} файлов.
            </p>
          ))}
          <p className="muted">Запусти Доту — мод подхватится.</p>
          {add.data.errors?.map((e) => (
            <p key={e} className="warn">
              {e}
            </p>
          ))}
          {add.data.overlaps.map((o) => (
            <p key={o.pack} className="warn">
              Меняет те же файлы, что и {o.pack} ({o.files}, например <code>{o.example}</code>): в игре сработает один из них.
            </p>
          ))}
        </div>
      )}
      {cursor && (
        <ul className="packs__list">
          <li className="packs__row">
            <Ti icon={FileArchive} />
            <div>
              <b>
                {cursor.name}
                <span className="pill">
                  Курсор · resource/cursor
                </span>
              </b>
              <span className="muted small">
                {shortRelPath(cursor.path)} · {cursor.count} файлов · {size(cursor.bytes)}
                {s?.cursor_intact === false ? ' · часть файлов изменена' : ''}
              </span>
            </div>
            <button
              className="btn btn--sm btn--ghost"
              disabled={!!s?.running || removeCursor.isPending}
              onClick={() => removeCursor.mutate()}
              title="Вернуть стандартный курсор Dota 2"
              aria-label={`Убрать ${cursor.name}`}
            >
              <Ti icon={Trash2} />
            </button>
          </li>
        </ul>
      )}
      {packs.length > 0 ? (
        <ul className="packs__list">
          {packs.map((p) => (
            <li key={p.id} className="packs__row">
              <Ti icon={FileArchive} />
              <div>
                <b>
                  {p.name}
                  {(p.kind === 'map' || p.kind === 'terrain' || p.is_terrain) && (
                    <span className="pill">
                      {p.kind === 'map' ? 'Ландшафт · maps/dota.vpk' : 'Ландшафт'}
                    </span>
                  )}
                </b>
                <span className="muted small">
                  {shortRelPath(p.path)} · {p.files} файлов · {size(p.bytes)}
                  {p.top.length ? ` · ${p.top.slice(0, 4).join(', ')}` : ''}
                  {p.intact ? '' : ' · файл изменён или удалён'}
                  {p.map_stale ? ' · старее карты Доты' : ''}
                </span>
              </div>
              <button
                className="btn btn--sm btn--ghost"
                disabled={!!s?.running || remove.isPending}
                onClick={() => remove.mutate(p.id)}
                title="Убрать из Доты"
                aria-label={`Убрать ${p.name}`}
              >
                <Ti icon={Trash2} />
              </button>
            </li>
          ))}
        </ul>
      ) : !cursor ? (
        <p className="muted small">Своих VPK пока нет.</p>
      ) : null}
      {remove.error && <ErrorBox error={remove.error} />}
      {removeCursor.error && <ErrorBox error={removeCursor.error} />}
      <ModProfilesSection block={block} hasAnyMod={!!(s?.packs?.length || s?.background || s?.fonts?.length || s?.cursor)} />
    </div>
  );
}

interface ModProfileDto {
  id: string;
  name: string;
  created: number;
  packs: string[];
  pack_count: number;
  has_background: boolean;
  has_fonts: boolean;
  bytes: number;
}

function ModProfilesSection({ block, hasAnyMod }: { block: string | null; hasAnyMod: boolean }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['mod-profiles'],
    queryFn: () => api<{ profiles: ModProfileDto[] }>('/mods/profiles'),
  });
  const save = useMutation({
    mutationFn: () => api<{ name: string; pack_count: number }>('/mods/profiles', { method: 'POST', body: { name } }),
    onSuccess: (res) => {
      setName('');
      setNotice(`Профиль «${res.name}» сохранён (${res.pack_count} VPK).`);
      void qc.invalidateQueries({ queryKey: ['mod-profiles'] });
    },
  });
  const apply = useMutation({
    mutationFn: (id: string) =>
      api<{ name: string; applied: { packs: number; background: boolean; fonts: boolean }; errors: string[] }>(
        `/mods/profiles/${id}/apply`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      setNotice(`Включён профиль «${res.name}»: ${res.applied.packs} VPK${res.applied.background ? ' + фон' : ''}${res.applied.fonts ? ' + шрифт' : ''}.`);
      void qc.invalidateQueries({ queryKey: ['game-mods'] });
    },
  });
  const del = useMutation({
    mutationFn: (id: string) => api(`/mods/profiles/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['mod-profiles'] }),
  });

  const profiles = q.data?.profiles ?? [];

  return (
    <section className="mod-profiles glass glass--inset">
      <div className="panel__head panel__head--wrap">
        <h3>
          <Ti icon={Layers} />
          Профили модов
        </h3>
        <span className="small muted">Сохрани VPK, фон и шрифт в один набор</span>
      </div>
      <div className="mod-profiles__save">
        <input
          className="input"
          value={name}
          maxLength={60}
          aria-label="Название профиля модов"
          placeholder="Название профиля"
          onChange={(e) => setName(e.target.value)}
        />
        <button
          type="button"
          className="btn btn--sm btn--accent"
          disabled={!name.trim() || !hasAnyMod || save.isPending}
          title={hasAnyMod ? 'Сохранить текущие установленные моды в профиль' : 'Сначала установи хотя бы один мод'}
          onClick={() => save.mutate()}
        >
          {save.isPending ? 'Сохраняю…' : 'Сохранить набор'}
        </button>
      </div>
      {notice && <p className="small c-good"><Ti icon={Check} /> {notice}</p>}
      {save.error && <ErrorBox error={save.error} />}
      {q.error && <ErrorBox error={q.error} />}
      {apply.data?.errors.map((error) => <p key={error} className="warn small">{error}</p>)}
      {apply.error && <ErrorBox error={apply.error} />}
      {del.error && <ErrorBox error={del.error} />}
      {profiles.length > 0 ? (
        <ul className="mod-profiles__list">
          {profiles.map((p) => (
            <li key={p.id} className="mod-profiles__item">
              <div className="mod-profiles__info">
                <b>{p.name}</b>
                <span className="small muted">
                  {p.pack_count} VPK
                  {p.has_background ? ' · фон' : ''}
                  {p.has_fonts ? ' · шрифт' : ''}
                  {p.bytes > 0 ? ` · ${size(p.bytes)}` : ''}
                </span>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn btn--sm btn--accent"
                  disabled={!!block || apply.isPending}
                  title={block ?? 'Применить этот набор модов'}
                  onClick={() => apply.mutate(p.id)}
                >
                  {apply.isPending ? 'Ставлю…' : 'Включить'}
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  title="Удалить профиль"
                  aria-label={`Удалить профиль «${p.name}»`}
                  disabled={del.isPending}
                  onClick={() => del.mutate(p.id)}
                >
                  <Ti icon={Trash2} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : !q.error && <p className="small muted">{q.isPending ? 'Загружаю профили…' : 'Сохранённых профилей пока нет.'}</p>}
    </section>
  );
}
