type StoredCookie = { name: string; value: string; options?: Record<string, unknown> };

/** Implementacao em memoria do cookie store de `next/headers`. */
export function createCookieStore() {
  const store = new Map<string, StoredCookie>();

  return {
    store,
    get: jest.fn((name: string) => store.get(name)),
    set: jest.fn((name: string, value: string, options?: Record<string, unknown>) => {
      store.set(name, { name, value, options });
    }),
    delete: jest.fn((name: string) => {
      store.delete(name);
    }),
  };
}
