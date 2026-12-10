/**
 * Redis в памяти для юнит-тестов входа в админку: только команды, которые
 * зовут admin-*.service.ts, с теми же ответами, что у ioredis. Срок ключей
 * считается по Date.now(), поэтому его двигают поддельные таймеры Vitest.
 */
interface Entry {
  value: string;
  expiresAt: number | null;
}

type SetOption = 'EX' | 'NX' | 'XX' | 'KEEPTTL';

export interface FakeRedis {
  store: Map<string, Entry>;
  get(key: string): Promise<string | null>;
  getdel(key: string): Promise<string | null>;
  getex(key: string, mode: 'EX', seconds: number): Promise<string | null>;
  set(key: string, value: string, ...options: (SetOption | number)[]): Promise<'OK' | null>;
  del(...keys: string[]): Promise<number>;
  exists(key: string): Promise<number>;
  ttl(key: string): Promise<number>;
}

export function createFakeRedis(): FakeRedis {
  const store = new Map<string, Entry>();

  function live(key: string): Entry | null {
    const entry = store.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      store.delete(key);
      return null;
    }
    return entry;
  }

  return {
    store,
    get: (key) => Promise.resolve(live(key)?.value ?? null),
    getdel: (key) => {
      const value = live(key)?.value ?? null;
      store.delete(key);
      return Promise.resolve(value);
    },
    getex: (key, _mode, seconds) => {
      const entry = live(key);
      if (entry) entry.expiresAt = Date.now() + seconds * 1000;
      return Promise.resolve(entry?.value ?? null);
    },
    set: (key, value, ...options) => {
      const existing = live(key);
      if (options.includes('NX') && existing) return Promise.resolve(null);
      if (options.includes('XX') && !existing) return Promise.resolve(null);
      const exIndex = options.indexOf('EX');
      const seconds = exIndex >= 0 ? Number(options[exIndex + 1]) : null;
      const expiresAt =
        seconds !== null
          ? Date.now() + seconds * 1000
          : options.includes('KEEPTTL')
            ? (existing?.expiresAt ?? null)
            : null;
      store.set(key, { value, expiresAt });
      return Promise.resolve('OK');
    },
    del: (...keys) => {
      let removed = 0;
      for (const key of keys) {
        if (live(key)) removed += 1;
        store.delete(key);
      }
      return Promise.resolve(removed);
    },
    exists: (key) => Promise.resolve(live(key) ? 1 : 0),
    ttl: (key) => {
      const entry = live(key);
      if (!entry) return Promise.resolve(-2);
      if (entry.expiresAt === null) return Promise.resolve(-1);
      return Promise.resolve(Math.ceil((entry.expiresAt - Date.now()) / 1000));
    },
  };
}
