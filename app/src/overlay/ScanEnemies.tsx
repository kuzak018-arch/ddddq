import { useMutation } from '@tanstack/react-query';
import { api } from '../api/client';
import { useDraft } from '../state/draft';

export function ScanEnemies() {
  const phase = useDraft((s) => s.phase);
  const scan = useMutation({
    mutationFn: () => api<{ message: string }>('/vision/scan-ingame', { method: 'POST' }),
  });
  if (phase !== 'game') return null;
  return (
    <div className="ov-scan">
      <button type="button" className="ov-chip" disabled={scan.isPending} onClick={() => scan.mutate()}>
        {scan.isPending ? 'Считываю верхнюю панель…' : 'Считать врагов с экрана'}
      </button>
      <span className="small muted" role="status">
        {!scan.isPending && (scan.error?.message ?? scan.data?.message)}
      </span>
    </div>
  );
}
