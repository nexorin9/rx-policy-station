import { useCallback, useEffect, useState } from 'react';
import { listRules, ApiError } from '../api';
import { ListRulesQuery, Rule } from '../types/rule';

interface UseRulesState {
  rules: Rule[];
  total: number;
  loading: boolean;
  error: string | null;
  /** True when the backend has no /v1/rules endpoint yet (status 0 / 404). */
  degraded: boolean;
  reload: () => void;
}

/**
 * Lightweight hook over listRules — no React Query / SWR yet; sufficient for
 * a single-page list with manual reload.
 */
export function useRules(query: ListRulesQuery): UseRulesState {
  const [state, setState] = useState<Omit<UseRulesState, 'reload'>>({
    rules: [],
    total: 0,
    loading: true,
    error: null,
    degraded: false,
  });
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    listRules(query)
      .then((resp) => {
        if (cancelled) return;
        setState({
          rules: resp.items ?? [],
          total: resp.total ?? resp.items?.length ?? 0,
          loading: false,
          error: null,
          degraded: false,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        const apiErr = err instanceof ApiError ? err : null;
        const degraded = apiErr !== null && (apiErr.status === 0 || apiErr.status === 404);
        setState({
          rules: [],
          total: 0,
          loading: false,
          error: apiErr ? apiErr.message : err instanceof Error ? err.message : String(err),
          degraded,
        });
      });
    return () => {
      cancelled = true;
    };
    // We intentionally key on reloadKey + the relevant query string fields.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    reloadKey,
    query.state,
    query.category,
    query.severity,
    query.q,
    query.limit,
    query.offset,
  ]);

  return { ...state, reload };
}
