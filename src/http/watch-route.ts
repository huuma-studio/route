import type { AppContext } from "../app.ts";
import type { Route } from "./route.ts";

/**
 * Runs `onChange` whenever the path or method of `route` is set, such as when
 * a group prefixes it. Both stay own, enumerable properties without private
 * state, so spreading a route and route-shaped objects keep working.
 */
export function watchRoute<T extends AppContext>(
  route: Route<T>,
  onChange: () => void,
): void {
  watch(route, "path", onChange);
  watch(route, "method", onChange);
}

function watch<T extends object, K extends keyof T>(
  target: T,
  key: K,
  onChange: () => void,
): void {
  let value = target[key];
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    get: () => value,
    set: (next: T[K]) => {
      value = next;
      onChange();
    },
  });
}
