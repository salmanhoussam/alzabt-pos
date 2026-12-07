import { call, pos } from "./api";

export type CatalogWatchState<T> =
  | { readonly kind: "checking" }
  | { readonly kind: "invalid" }
  | { readonly kind: "ready"; readonly value: T };

export type CatalogWatcher = (() => void) & { refresh: () => void };

/** Events only invalidate. A pair of authoritative reads brackets the data being published. */
export function watchCatalog<T>(read: () => Promise<T>, publish: (state: CatalogWatchState<T>) => void): CatalogWatcher {
  let sequence = 0;
  let closed = false;
  const refresh = () => {
    const mine = ++sequence;
    publish({ kind: "checking" });
    void (async () => {
      try {
        const before = await call(pos().getCatalogState());
        if (closed || mine !== sequence) return;
        if (!before.valid) { publish({ kind: "invalid" }); return; }
        const value = await read();
        const after = await call(pos().getCatalogState());
        if (closed || mine !== sequence) return;
        if (!after.valid) { publish({ kind: "invalid" }); return; }
        if (before.generation !== after.generation) { refresh(); return; }
        publish({ kind: "ready", value });
      } catch {
        if (!closed && mine === sequence) publish({ kind: "invalid" });
      }
    })();
  };
  const unsubscribe = pos().onCatalogChanged(refresh);
  refresh();
  const stop = () => { closed = true; sequence += 1; unsubscribe(); };
  return Object.assign(stop, { refresh });
}
