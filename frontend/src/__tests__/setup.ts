import '@testing-library/jest-dom/vitest';

/**
 * Some vitest+jsdom configurations do not expose `localStorage` on
 * `window` / `globalThis` out of the box. Stub an in-memory polyfill
 * so AuthProvider / API client tests can exercise persistence code
 * paths. The polyfill mirrors the standard `Storage` interface.
 */
function createMemoryStorage(): Storage {
  let store: Record<string, string> = {};
  return {
    get length() {
      return Object.keys(store).length;
    },
    clear() {
      store = {};
    },
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
    },
    key(index: number) {
      return Object.keys(store)[index] ?? null;
    },
    removeItem(key: string) {
      delete store[key];
    },
    setItem(key: string, value: string) {
      store[key] = String(value);
    },
  };
}

function ensureLocalStorage(): void {
  if (typeof window === 'undefined') return;
  if (!window.localStorage) {
    (window as Window & { localStorage: Storage }).localStorage = createMemoryStorage();
  }
  // Expose on globalThis so code paths that use either reference work.
  const g = globalThis as { localStorage?: Storage };
  if (!g.localStorage && typeof window !== 'undefined' && window.localStorage) {
    g.localStorage = window.localStorage;
  }
}

ensureLocalStorage();

// jsdom does not implement matchMedia / ResizeObserver. Stub them to silence
// unrelated warnings from third-party libraries.
if (typeof window !== 'undefined') {
  if (!window.matchMedia) {
    window.matchMedia = (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
  }
}