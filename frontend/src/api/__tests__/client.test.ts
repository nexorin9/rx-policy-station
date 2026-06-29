import { describe, it, expect, beforeEach, vi } from 'vitest';
import { apiRequest, ApiError, onApiErrorToast, onAuthForcedLogout } from '../client';

// In jsdom, window.localStorage is set. globalThis === window in jsdom.
// Use a helper so tests stay readable.
const ls = (): Storage | null => {
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  if (typeof globalThis !== 'undefined') {
    const g = globalThis as { localStorage?: Storage };
    return g.localStorage ?? null;
  }
  return null;
};

describe('apiRequest', () => {
  beforeEach(() => {
    try {
      ls()?.clear();
    } catch {
      /* ignore */
    }
  });

  it('throws ApiError on non-2xx and emits a toast event', async () => {
    const handler = vi.fn();
    const unsubscribe = onApiErrorToast(handler);

    const fakeFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => JSON.stringify({ error: 'INTERNAL', message: '服务内部异常' }),
    });
    globalThis.fetch = fakeFetch as unknown as typeof fetch;

    await expect(apiRequest('/rules')).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0].message).toBe('服务内部异常');
    unsubscribe();
  });

  it('on 401: clears storage and emits rxps:auth:logout', async () => {
    const logoutHandler = vi.fn();
    const unsubscribe = onAuthForcedLogout(logoutHandler);

    const fakeFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: 'unauthorized' }),
    });
    globalThis.fetch = fakeFetch as unknown as typeof fetch;

    // Pre-seed localStorage to verify it gets cleared.
    ls()?.setItem('rxps.auth.user', JSON.stringify({ x: 1 }));

    await expect(apiRequest('/rules')).rejects.toBeInstanceOf(ApiError);
    expect(logoutHandler).toHaveBeenCalledTimes(1);
    expect(ls()?.getItem('rxps.auth.user')).toBeNull();
    unsubscribe();
  });

  it('respects silent flag and does not emit toast', async () => {
    const handler = vi.fn();
    const unsubscribe = onApiErrorToast(handler);

    const fakeFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => JSON.stringify({ error: 'not_found' }),
    });
    globalThis.fetch = fakeFetch as unknown as typeof fetch;

    await expect(apiRequest('/rules', { silent: true })).rejects.toBeInstanceOf(ApiError);
    expect(handler).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('returns parsed JSON on 2xx', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ rules: [{ id: 'R001' }] }),
    });
    globalThis.fetch = fakeFetch as unknown as typeof fetch;

    const data = await apiRequest<{ rules: Array<{ id: string }> }>('/rules');
    expect(data.rules[0].id).toBe('R001');
  });

  it('treats network error as ApiError(0)', async () => {
    const fakeFetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    globalThis.fetch = fakeFetch as unknown as typeof fetch;

    try {
      await apiRequest('/rules');
      throw new Error('expected throw');
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).status).toBe(0);
    }
  });

  it('returns undefined for 204 No Content', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 204,
      text: async () => '',
    });
    globalThis.fetch = fakeFetch as unknown as typeof fetch;

    const data = await apiRequest<void>('/rules/clear');
    expect(data).toBeUndefined();
  });

  it('subscribe helpers unsubscribe correctly', () => {
    const handler = vi.fn();
    const unsubToast = onApiErrorToast(handler);
    const unsubLogout = onAuthForcedLogout(handler);
    unsubToast();
    unsubLogout();
    // After unsubscribe, dispatching the events manually should not call handler.
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('rxps:toast:error', { detail: { message: 'x', status: 1 } }));
      window.dispatchEvent(new CustomEvent('rxps:auth:logout', { detail: { status: 401 } }));
    }
    expect(handler).not.toHaveBeenCalled();
  });
});