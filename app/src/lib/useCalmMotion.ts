import { useEffect, useState } from 'react';
import { useDraft } from '../state/draft';
import { useUi } from '../state/ui';

export function useCalmMotion() {
  const performance = useUi((s) => s.performance);
  const inGame = useDraft((s) => s.phase === 'game');
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(mq.matches);
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return performance || inGame || reduced;
}
