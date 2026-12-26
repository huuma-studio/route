const listeners = new WeakMap<object, Set<() => void>>();

/**
 * Registers `onChange` to run whenever `route`'s path or method changes, so
 * only the router owning `route` rebuilds its index.
 */
export function watchRoute(route: object, onChange: () => void): void {
  let set = listeners.get(route);
  if (!set) {
    set = new Set();
    listeners.set(route, set);
  }
  set.add(onChange);
}

/** Notifies any router watching `route` that its path or method changed. */
export function notifyRouteChanged(route: object): void {
  const set = listeners.get(route);
  if (!set) return;
  for (const onChange of set) onChange();
}
