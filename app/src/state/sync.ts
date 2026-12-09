/**
 * Keeps the draft identical in every window (main, overlay) through the backend's /session:
 * local edits are PUT (debounced), changes from other windows / GSI arrive as "session" events.
 */
import { api, subscribe, waitForBackend } from '../api/client';
import { MAX_BANS, useDraft } from './draft';

import { rebaseEdits, type SessionDto } from './sessionEdits';

const CLIENT = `${location.hash.includes('overlay') ? 'overlay' : 'main'}-${Math.random().toString(36).slice(2, 8)}`;
const shared = ['allies', 'enemies', 'bans', 'side', 'pos', 'comfort'] as const;

export function startSync(onReady: () => void, onError: (e: unknown) => void) {
  let stopped = false;
  let applying = false;
  let sending = false;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout>;
  let unsubscribe: (() => void) | undefined;
  let disconnect: (() => void) | undefined;
  let last: SessionDto;
  let newest: SessionDto;

  function apply(s: SessionDto) {
    last = s;
    applying = true;
    try {
      useDraft.setState({ allies: s.allies, enemies: s.enemies, bans: s.bans, side: s.side,
        pos: s.pos, comfort: s.comfort, phase: s.phase, myHero: s.my_hero });
    } finally {
      applying = false;
    }
  }

  function offer(s: SessionDto) {
    if (stopped || s.rev < newest.rev) return;
    newest = s;
    if (!sending && !dirty && s.rev > last.rev) apply(s);
  }

  function schedule(delay: number) {
    clearTimeout(timer);
    timer = setTimeout(() => void send(), delay);
  }

  async function send() {
    if (stopped || sending || !dirty) return;
    dirty = false;
    sending = true;
    const sent = useDraft.getState();
    const body = Object.fromEntries(shared.map(k => [k, sent[k]]));
    try {
      const ack = await api<SessionDto>('/session', { method: 'PUT', body: { ...body, base_rev: last.rev, source: CLIENT } });
      if (stopped) return;
      offer(ack);
      if (dirty) {
        // Replay only edits made since this PUT. In particular undoing the sent pick is an edit.
        const local = useDraft.getState();
        apply(rebaseEdits(sent, local, newest, MAX_BANS));
      } else {
        apply(newest);
      }
      if (dirty) schedule(0);
    } catch (e) {
      if (!stopped) {
        dirty = true;
        console.warn('session sync failed', e);
        schedule(1000);
      }
    } finally {
      sending = false;
    }
  }

  async function connect() {
    await waitForBackend();
    if (stopped) return;
    const snapshot = await api<SessionDto>('/session');
    if (stopped) return;
    newest = snapshot;
    apply(snapshot);
    unsubscribe = useDraft.subscribe((s, prev) => {
      if (!applying && shared.some(k => s[k] !== prev[k])) {
        dirty = true;
        if (!sending) schedule(80);
      }
    });
    disconnect = subscribe(e => {
      if (e.type === 'hello') void api<SessionDto>('/session').then(offer).catch(() => {});
      if (e.type === 'session') offer(e.state as SessionDto);
    });
    onReady();
  }
  void connect().catch(e => { if (!stopped) onError(e); });
  return () => {
    stopped = true;
    clearTimeout(timer);
    unsubscribe?.();
    disconnect?.();
  };
}
