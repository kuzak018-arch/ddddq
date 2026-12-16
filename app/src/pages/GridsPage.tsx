/**
 * «Оформление»: the hero-grid editor, and Dota's menu background and fonts («Оформление игры»).
 *
 * The grid editor: an editor of Dota hero grids. The canvas is the game's grid (same size, same card fit,
 * names at the game's glyph widths), several grids in one file, art from text and pictures, import
 * of the file in Steam, export to a file and the safe write into Dota.
 */
import { useQuery } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { Clock, Download, FileArchive, Image, LayoutGrid, RotateCcw, RotateCw, Settings, Store, Trash2, Type } from '../components/glyphs';
import { useState } from 'react';

import { api } from '../api/client';
import { Panel } from '../components/Glass';
import { ArtSheet, type ArtKind } from '../components/grid/ArtSheet';
import { GridCanvas } from '../components/grid/GridCanvas';
import { GridFileBar } from '../components/grid/GridFile';
import { GridSide } from '../components/grid/GridSide';
import { Ti } from '../components/Icons';
import { Sheet } from '../components/Sheet';
import { ErrorBox, Loading, plural, Segmented, Toggle } from '../components/ui';
import { Workshop, WorkshopNote } from '../components/workshop/Workshop';
import { BackgroundBuilder } from '../components/mods/BackgroundBuilder';
import { ConfigsManager } from '../components/mods/ConfigsManager';
import { D2PfxCatalog } from '../components/mods/D2PfxCatalog';
import { DownloadsTab } from '../components/mods/DownloadsTab';
import { FontBuilder } from '../components/mods/FontBuilder';
import { ModsGate, SafeModeBar } from '../components/mods/ModsGate';
import { PackManager } from '../components/mods/PackManager';
import { useUi } from '../state/ui';
import { useCalmMotion } from '../lib/useCalmMotion';
import { CANVAS_W, SLOW_CATEGORIES } from '../lib/grid/dota';
import { categoryCount, emptyGrid, newGroup, newId, type ArtItem, type Grid, type TextItem } from '../lib/grid/doc';
import { layoutGroups } from '../lib/grid/layout';
import { activeGrid, addGrids, freeName, useGrids } from '../state/grids';

interface TemplatePreview {
  id: string;
  name: string;
  description: string;
  categories: { name: string; heroes: number[] }[];
  heroes: number;
}

function GridEditor() {
  const grid = useGrids(activeGrid);
  const grids = useGrids((s) => s.grids);
  const canUndo = useGrids((s) => s.past.length > 0);
  const canRedo = useGrids((s) => s.future.length > 0);
  const { edit, editItems, select, undo, redo } = useGrids.getState();
  const [art, setArt] = useState<{ kind: ArtKind; editing: ArtItem | null } | null>(null);
  const [adding, setAdding] = useState(false);
  const [buildingPersonal, setBuildingPersonal] = useState(false);
  const [personalError, setPersonalError] = useState<Error | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const count = categoryCount(grid);

  const buildPersonalGrid = async () => {
    setBuildingPersonal(true);
    setPersonalError(null);
    try {
      const res = await api<{ grids: TemplatePreview[] }>('/hero-grids');
      const personal = res.grids.find((t) => t.id === 'personal' && t.heroes) ?? res.grids.find((t) => t.id === 'pool' && t.heroes) ?? res.grids.find((t) => t.heroes);
      if (personal) {
        const cats = personal.categories.filter((c) => c.heroes.length);
        addGrids([{ ...emptyGrid(personal.name), items: layoutGroups(cats) }]);
      } else setPersonalError(new Error('Для готовой сетки пока нет данных. Добавь группу вручную.'));
    } catch (error) {
      setPersonalError(error instanceof Error ? error : new Error('Не удалось собрать сетку. Попробуй ещё раз.'));
    } finally {
      setBuildingPersonal(false);
    }
  };

  const addGroup = () => {
    const g = newGroup(20 + ((grid.items.length * 24) % 300), 20 + ((grid.items.length * 24) % 200));
    editItems((l) => [...l, g]);
    select(g.id);
  };
  const addText = () => {
    const t: TextItem = { id: newId(), type: 'text', text: 'Подпись', x: CANVAS_W / 2 - 40, y: 20 };
    editItems((l) => [...l, t]);
    select(t.id);
  };
  const removeGrid = (id: string) =>
    edit((d) => {
      const left = d.grids.filter((g) => g.id !== id);
      const grids = left.length ? left : [emptyGrid()];
      return { grids, active: d.active === id ? grids[0].id : d.active };
    });
  const duplicate = () => addGrids([{ ...structuredClone(grid), name: `${grid.name} (копия)` }]);

  return (
    <>
      <Panel className="geditor">
        <div className="gdocs">
        <div className="gtabs">
          {grids.map((g) =>
            renaming === g.id ? (
              <input
                key={g.id}
                className="input gtabs__rename"
                aria-label="Название сетки"
                autoFocus
                defaultValue={g.name}
                maxLength={60}
                onBlur={(e) => {
                  const name = e.target.value.replace(/[<>&\r\n\t]/g, '').trim() || g.name;
                  edit((d) => ({ ...d, grids: d.grids.map((x) => (x.id === g.id ? { ...x, name: freeName(d.grids.filter((y) => y.id !== g.id), name) } : x)) }));
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <button
                key={g.id}
                className={`gtabs__tab ${g.id === grid.id ? 'is-on' : ''} ${g.game ? '' : 'is-off'}`}
                onClick={() => (edit((d) => ({ ...d, active: g.id })), select(null))}
                onDoubleClick={() => setRenaming(g.id)}
                aria-pressed={g.id === grid.id}
                title={`${g.name} · Двойной щелчок — переименовать`}
              >
                {g.name}
              </button>
            ),
          )}
        </div>
        <button className="btn btn--sm btn--ghost" onClick={() => setAdding(true)}>+ Сетка</button>
        <div className="gdocs__actions" role="group" aria-label="Текущая сетка">
          <Toggle on={grid.game} onChange={(on) => edit((d) => ({ ...d, grids: d.grids.map((g) => (g.id === grid.id ? { ...g, game: on } : g)) }))} label="В Доту" />
          <button className="btn btn--sm btn--ghost" onClick={() => setRenaming(grid.id)}>Переименовать</button>
          <button className="btn btn--sm btn--ghost" onClick={duplicate}>Копия</button>
          <button className="btn btn--sm btn--ghost" onClick={() => removeGrid(grid.id)} aria-label="Удалить сетку" title="Удалить сетку из редактора (Ctrl+Z вернёт)">
            <Ti icon={Trash2} />
          </button>
        </div>
        </div>

        <div className="gtools">
          <button className="btn btn--sm" onClick={addGroup}>
            + Группа
          </button>
          <button className="btn btn--sm" onClick={addText}>
            + Подпись
          </button>
          <button className="btn btn--sm" onClick={() => setArt({ kind: 'text', editing: null })}>
            Арт из текста
          </button>
          <button className="btn btn--sm" onClick={() => setArt({ kind: 'image', editing: null })}>
            Арт из картинки
          </button>
          <button
            className="btn btn--sm btn--accent"
            disabled={buildingPersonal}
            onClick={() => void buildPersonalGrid()}
            title="Собрать готовую сетку по твоей статистике: сигнатурки 54%+, кем апать MMR и имбы патча на твою роль"
          >
            {buildingPersonal ? 'Собираю…' : 'Сетка под меня'}
          </button>
          <span className="gtools__grow" />
          <button className="btn btn--sm btn--ghost" onClick={undo} disabled={!canUndo} aria-label="Отменить" title="Отменить (Ctrl+Z)">
            <Ti icon={RotateCcw} />
          </button>
          <button className="btn btn--sm btn--ghost" onClick={redo} disabled={!canRedo} aria-label="Повторить" title="Повторить (Ctrl+Y)">
            <Ti icon={RotateCw} />
          </button>
        </div>
        {personalError && <ErrorBox error={personalError} />}

        <div className="geditor__main">
          <div className="geditor__canvas">
            <GridCanvas />
            <p className={`small ${count > SLOW_CATEGORIES ? 'warn' : 'muted'}`}>
              {count} {plural(count, 'категория', 'категории', 'категорий')}
              {count > SLOW_CATEGORIES ? ` — больше ${SLOW_CATEGORIES}, Дота может тормозить на экране героев` : ''} · Холст 1193 × 593
            </p>
          </div>
          <GridSide onEditArt={(id) => setArt({ kind: (grid.items.find((i) => i.id === id) as ArtItem).source.kind, editing: grid.items.find((i) => i.id === id) as ArtItem })} />
        </div>

        <GridFileBar />
      </Panel>

      <ArtSheet open={!!art} kind={art?.kind ?? 'text'} editing={art?.editing ?? null} onClose={() => setArt(null)} />
      <NewGridSheet open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

export function GridsPage() {
  const tab = useUi((s) => s.lookTab);
  const calm = useCalmMotion();
  const set = useUi((s) => s.set);
  return (
    <div className="grids-page">
      <div className="look-tabs">
        <Segmented
          value={tab}
          onChange={(lookTab) => set({ lookTab })}
          options={[
            { value: 'grids', label: <><Ti icon={LayoutGrid} />Сетки</> },
            { value: 'configs', label: <><Ti icon={Settings} />Конфиги</> },
            { value: 'background', label: <><Ti icon={Image} />Фон меню</> },
            { value: 'font', label: <><Ti icon={Type} />Шрифт</> },
            { value: 'packs', label: <><Ti icon={FileArchive} />Свои VPK</> },
            { value: 'd2pfx', label: <><Ti icon={Download} />Каталог VPK</> },
            { value: 'workshop', label: <><Ti icon={Store} />GridStudio</> },
            { value: 'downloads', label: <><Ti icon={Clock} />Скачанное</> },
          ]}
        />
      </div>
      <WorkshopNote />
      <SafeModeBar />
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={tab}
          className="look-stage"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: calm ? 0 : 0.14, ease: [0.22, 1, 0.36, 1] }}
        >
          {tab === 'grids' ? (
            <GridEditor />
          ) : tab === 'configs' ? (
            <Panel className="looks">
              <ConfigsManager />
            </Panel>
          ) : tab === 'workshop' ? (
            <Panel className="looks">
              <Workshop />
            </Panel>
          ) : tab === 'downloads' ? (
            <Panel className="looks">
              <DownloadsTab />
            </Panel>
          ) : (
            <Panel className="looks">
              <ModsGate />
              {tab === 'background' ? (
                <BackgroundBuilder />
              ) : tab === 'packs' ? (
                <PackManager />
              ) : tab === 'd2pfx' ? (
                <D2PfxCatalog />
              ) : (
                <FontBuilder />
              )}
            </Panel>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function NewGridSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const templates = useQuery({
    queryKey: ['hero-grids'],
    queryFn: () => api<{ grids: TemplatePreview[] }>('/hero-grids'),
    enabled: open,
    staleTime: 120_000,
    retry: false,
  });
  const add = (g: Grid) => {
    addGrids([g]);
    onClose();
  };
  const fromTemplate = (t: TemplatePreview) => {
    const cats = t.categories.filter((c) => c.heroes.length);
    add({ ...emptyGrid(t.name), items: layoutGroups(cats) });
  };
  return (
    <Sheet open={open} onClose={onClose} title="Новая сетка">
      <div className="gnew">
        <button className="gnew__opt glass glass--inset" onClick={() => add(emptyGrid())}>
          <b>Пустая сетка</b>
          <span className="hint">Чистый холст: группы, герои, подписи и арт — сам.</span>
        </button>
        <p className="label">Заготовки из данных приложения (на твоём ранге)</p>
        {templates.isPending && <Loading>Собираю заготовки…</Loading>}
        {templates.error && <ErrorBox error={templates.error} />}
        {templates.data?.grids.map((t) => (
          <button key={t.id} className="gnew__opt glass glass--inset" disabled={!t.heroes} onClick={() => fromTemplate(t)}>
            <b>{t.name}</b>
            <span className="hint">{t.heroes ? t.description : 'пусто — нет данных'}</span>
          </button>
        ))}
        <p className="hint">Заготовка — просто стартовая раскладка: дальше её можно менять как угодно.</p>
      </div>
    </Sheet>
  );
}
