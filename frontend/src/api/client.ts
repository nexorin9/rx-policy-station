/**
 * Thin fetch wrapper for the backend REST API.
 *  - Defaults to /v1 (proxied to backend:4010 via vite.config.ts).
 *  - Sends JSON; throws ApiError on non-2xx.
 *  - On 401, clears localStorage and dispatches a 'rxps:auth:logout' event so
 *    the AuthProvider can react (navigate to /login).
 *  - On any non-2xx, dispatches a 'rxps:toast:error' event so a global
 *    toast listener can surface the message without coupling this module
 *    to React Router.
 */

export interface ApiErrorShape {
  error: string;
  code?: string;
  message?: string;
  details?: unknown;
}

export class ApiError extends Error {
  status: number;
  payload: ApiErrorShape | null;
  constructor(status: number, message: string, payload: ApiErrorShape | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

const DEFAULT_BASE = '/v1';
const STORAGE_KEY = 'rxps.auth.user';

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** When true, suppress the rxps:toast:error event for this request. */
  silent?: boolean;
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const base = path.startsWith('/v1') || path.startsWith('http') ? path : `${DEFAULT_BASE}${path}`;
  if (!query) return base;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, String(v));
  }
  const search = qs.toString();
  return search ? `${base}?${search}` : base;
}

function extractErrorMessage(payload: ApiErrorShape | null, status: number): string {
  if (payload?.message) return payload.message;
  if (payload?.error) return payload.error;
  return `HTTP ${status}`;
}

/**
 * Dispatch a custom event. Both `detail` and `CustomEvent` are guarded so
 * SSR / Node test environments that lack `window` do not throw.
 */
function emitEvent<T>(type: string, detail: T): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent(type, { detail }));
  } catch {
    /* ignore */
  }
}

function clearAuthStorage(): void {
  const storage = resolveLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Resolve a working localStorage reference. Order of preference:
 *   1. `window.localStorage` (real browser + most jsdom configurations)
 *   2. `globalThis.localStorage` (older polyfills + some test envs)
 *
 * Returns null in non-browser environments (SSR / Node CLI).
 */
function resolveLocalStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  if (typeof globalThis !== 'undefined') {
    const g = globalThis as { localStorage?: Storage };
    return g.localStorage ?? null;
  }
  return null;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', query, body, headers = {}, signal, silent = false } = options;
  const url = buildUrl(path, query);

  const init: RequestInit = {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  };

  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    const apiErr = new ApiError(0, err instanceof Error ? err.message : '网络请求失败', null);
    if (!silent) emitEvent('rxps:toast:error', { message: apiErr.message, status: 0 });
    throw apiErr;
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  let payload: ApiErrorShape | null = null;
  if (text) {
    try {
      payload = JSON.parse(text) as ApiErrorShape;
    } catch {
      payload = null;
    }
  }

  if (!res.ok) {
    if (res.status === 401) {
      // Stub logout: the real backend will return 401 when token expires.
      clearAuthStorage();
      // Notify AuthProvider so it can navigate to /login.
      emitEvent('rxps:auth:logout', { status: 401 });
    }
    const apiErr = new ApiError(res.status, extractErrorMessage(payload, res.status), payload);
    if (!silent) emitEvent('rxps:toast:error', { message: apiErr.message, status: res.status });
    throw apiErr;
  }

  return (payload === null ? (text as unknown as T) : (payload as unknown as T));
}

/**
 * Subscribe to API error toasts. Returns an unsubscribe function.
 * Consumers (e.g. AppLayout) wire this up once at app boot.
 */
export interface ApiToastDetail {
  message: string;
  status: number;
}

export function onApiErrorToast(handler: (detail: ApiToastDetail) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (e: Event): void => {
    const ce = e as CustomEvent<ApiToastDetail>;
    if (ce.detail) handler(ce.detail);
  };
  window.addEventListener('rxps:toast:error', listener);
  return () => window.removeEventListener('rxps:toast:error', listener);
}

/**
 * Subscribe to backend-issued logout events (e.g. 401).
 */
export function onAuthForcedLogout(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (): void => handler();
  window.addEventListener('rxps:auth:logout', listener);
  return () => window.removeEventListener('rxps:auth:logout', listener);
}