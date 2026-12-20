/**
 * AI Coach card («ИИ-разбор катки»): works immediately out of the box with the built-in local
 * tactical engine, and upgrades to live LLM advice when the user pastes a free Groq or Google
 * Gemini AI Studio key in Settings → ИИ-коуч. Every recommended item has a 1-click «+ В план»
 * button that sends it straight to the Gold widget.
 */
import { useMutation, useQuery } from '@tanstack/react-query';

import { api } from '../api/client';
import { Check, Sparkles } from './glyphs';
import { Ti } from './Icons';
import { ItemIcon } from './ui';
import { togglePinnedItem } from '../overlay/live';
import { ScanEnemies } from '../overlay/ScanEnemies';
import { useUi } from '../state/ui';

interface AiItem {
  key: string;
  name: string;
  timing?: string;
  reason?: string;
}

interface AiCoachResp {
  provider: string;
  model: string;
  summary: string;
  plan: string[];
  items: AiItem[];
  cloud_hint?: string | null;
  fallback_error?: string | null;
}

interface AiStatus {
  provider: string;
  active: string;
  model: string;
  has_cloud_key: boolean;
}

const EMPTY_PINS: { key: string; name: string }[] = [];

const PROVIDER_BADGE: Record<string, string> = {
  groq: 'Groq AI',
  gemini: 'Gemini AI',
  openrouter: 'OpenRouter',
  openai: 'OpenAI',
  local: 'Локально',
};

export function AiCoachCard({
  hero,
  pos,
  allies,
  enemies,
  mode = 'game',
  compact = false,
  laneOpp = null,
}: {
  hero: number | null;
  pos: number;
  allies: number[];
  enemies: number[];
  mode?: 'draft' | 'game';
  compact?: boolean;
  laneOpp?: number | null;
}) {
  const pinned = useUi((s) => s.overlay.pinnedItems) ?? EMPTY_PINS;
  const st = useQuery({
    queryKey: ['ai-status'],
    queryFn: () => api<AiStatus>('/ai/status'),
    staleTime: 30_000,
    retry: false,
  });

  const draftSig = `${mode}|${hero ?? 0}|${pos}|${laneOpp ?? 0}|${allies.join(',')}|${enemies.join(',')}`;
  const ask = useMutation({
    mutationKey: ['coach', draftSig],
    mutationFn: (force: boolean) =>
      api<AiCoachResp>('/ai/coach', {
        method: 'POST',
        body: { hero, pos, allies, enemies, mode, force, lane_opp: laneOpp },
      }),
  });

  const res = ask.data;
  const badge = PROVIDER_BADGE[res?.provider ?? st.data?.active ?? 'local'] ?? 'ИИ';
  const modelTip = res?.model ?? st.data?.model ?? undefined;
  const canAsk = !!hero || enemies.length > 0 || allies.length > 0;

  const isCloudActive = res ? res.provider !== 'local' : !!st.data?.has_cloud_key;

  return (
    <section className={`ov-card ai-coach ${compact ? 'ai-coach--compact' : ''}`}>
      <div className="ai-coach__head">
        <span className="kicker ai-coach__kicker">
          <Ti icon={Sparkles} />
          ИИ-коуч
          <span className={`ai-coach__badge ${isCloudActive ? 'is-cloud' : ''}`} title={modelTip}>
            <i className="ai-coach__dot" aria-hidden />
            {badge}
          </span>
        </span>
        <button
          type="button"
          className="ov-pin ai-coach__ask"
          disabled={!canAsk || ask.isPending}
          title={canAsk ? 'Разобрать текущий пик и подобрать ситуативные шмотки' : 'Добавь хотя бы одного героя в драфт'}
          onClick={() => ask.mutate(!!res)}
        >
          {ask.isPending ? 'Думаю…' : res ? 'Обновить' : 'Разобрать катку'}
        </button>
      </div>

      {mode === 'game' && !enemies.length && <ScanEnemies />}
      {ask.error && <p className="small c-bad">{(ask.error as Error).message}</p>}

      {!res && !ask.isPending && (
        <p className="small muted ai-coach__idle">
          Нажми «Разобрать катку» — получишь план по линии/дракам и точный порядок ситуативных предметов против этого пика.
        </p>
      )}

      {res && (
        <div className="ai-coach__body">
          <p className="ai-coach__summary">{res.summary}</p>
          {res.plan.length > 0 && (
            <ol className="ai-coach__plan">
              {res.plan.map((line, i) => (
                <li key={i}>
                  <span className="ai-coach__step">{i + 1}</span>
                  <span>{line}</span>
                </li>
              ))}
            </ol>
          )}
          {res.items.length > 0 && (
            <ul className="ai-coach__items">
              {res.items.map((it) => {
                const isPinned = pinned.some((x) => x.key === it.key);
                return (
                  <li key={it.key} className="ai-coach__item">
                    <ItemIcon k={it.key} title={it.name} size={compact ? 26 : 30} />
                    <div className="ai-coach__item-body">
                      <div className="ai-coach__item-head">
                        <b>{it.name}</b>
                        {it.timing && <small className="muted">{it.timing}</small>}
                      </div>
                      {it.reason && <span className="small muted">{it.reason}</span>}
                    </div>
                    <button
                      type="button"
                      className={`ov-pin ${isPinned ? 'is-on' : ''}`}
                      title={isPinned ? 'Убрать из очереди виджета «Золото»' : 'Поставить следующей целью в виджет «Золото»'}
                      onClick={() => togglePinnedItem(it.key, it.name)}
                    >
                      {isPinned ? (
                        <>
                          <Check size={11} /> В плане
                        </>
                      ) : (
                        '+ В план'
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {res.fallback_error && (
            <p className="small warn">Облачный ИИ не ответил ({res.fallback_error}) — показан локальный разбор.</p>
          )}
          {res.cloud_hint && !res.fallback_error && <p className="small muted ai-coach__hint">{res.cloud_hint}</p>}
        </div>
      )}
    </section>
  );
}
