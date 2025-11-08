type Options = {
  /** Prefix all keys */
  prefix?: string;
};
 
const INTERNAL = Symbol("kv-state:internal");
 
// DurableObject was taken
export function PersistedObject<T extends Record<string, unknown>>(
  kv: SyncKvStorage,
  opts: Options = {}
): T {
  const prefix = opts.prefix ?? "";
  const cache = new Map<string, unknown>();
 
  const keyOf = (prop: string) => prefix + prop;
 
  const helpers: Record<typeof INTERNAL, unknown> = {
    [INTERNAL]: { kv, cache, prefix, opts }
  };
 
  // The proxy target hosts helpers. All other props are KV-backed keys.
  const target: any = helpers;
 
  const handler: ProxyHandler<any> = {
    get(_t, prop, _r) {
      if (typeof prop !== "string") {
        // Preserve default behavior for symbols like inspect, iterator, etc.
        return Reflect.get(target, prop);
      }
      if (prop in target) return target[prop];
 
      const k = keyOf(prop);
      if (cache.has(k)) return cache.get(k);
 
      const v = kv.get(k);
      cache.set(k, v);
      return v;
    },
 
    set(_t, prop, value) {
      if (typeof prop !== "string") return false;
      if (prop in target) {
        throw new Error(`Cannot assign to helper property "${prop}"`);
      }
      const k = keyOf(prop);
 
      if (value === undefined) {
        // Treat setting to undefined as a delete, which is usually what you want.
        kv.delete(k);
        cache.delete(k);
      } else {
        kv.put(k, value);
        cache.set(k, value);
      }
      return true;
    },
 
    deleteProperty(_t, prop) {
      if (typeof prop !== "string") return false;
      if (prop in target) return false;
      const k = keyOf(prop);
      kv.delete(k);
      cache.delete(k);
      return true;
    },
 
    ownKeys() {
      if (typeof kv.list === "function") {
        const listed = kv.list({ prefix });
        const fromKv = Array.isArray(listed) ? listed : Array.from(listed);
        return Array.from(
          new Set([
            ...fromKv.map((k) => k.slice(prefix.length)),
            ...Array.from(cache.keys())
              .filter((k) => k.startsWith(prefix))
              .map((k) => k.slice(prefix.length))
          ])
        );
      }
      return Array.from(cache.keys())
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length));
    },
 
    getOwnPropertyDescriptor(_t, prop) {
      // Mark properties enumerable so they show up in Object.keys.
      return {
        configurable: true,
        enumerable: true,
        writable: true,
        value: (target as any)[prop as any]
      };
    }
  };
 
  return new Proxy(target, handler) as T;
}