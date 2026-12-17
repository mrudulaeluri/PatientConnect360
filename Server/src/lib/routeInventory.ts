// Route inventory used by scripts/listRoutes.ts and the access-matrix test.
//
// Express 5 only fills a layer's path after a request matches it, so mount
// paths are recorded by wrapping Router.prototype.use. Import this module
// BEFORE the app is constructed.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RouterProto = require("router").prototype;
if (!RouterProto.__inventoryPatched) {
  const originalUse = RouterProto.use;
  RouterProto.use = function patchedUse(this: any, ...args: any[]) {
    const before = this.stack.length;
    const result = originalUse.apply(this, args);
    const prefix = typeof args[0] === "string" ? args[0] : "";
    for (let i = before; i < this.stack.length; i++) this.stack[i].__mountPath = prefix;
    return result;
  };
  RouterProto.__inventoryPatched = true;
}

export type RouteInfo = { method: string; path: string };

function walk(stack: any[], prefix: string, out: RouteInfo[]) {
  for (const layer of stack) {
    if (layer.route) {
      const methods = Object.keys(layer.route.methods).filter((m) => layer.route.methods[m] && m !== "_all");
      for (const m of methods) out.push({ method: m.toUpperCase(), path: prefix + layer.route.path });
    } else if (layer.handle?.stack) {
      const mount = layer.__mountPath && layer.__mountPath !== "/" ? layer.__mountPath : "";
      walk(layer.handle.stack, prefix + mount, out);
    }
  }
}

/** Every (method, path) the app serves; `shadowed` counts duplicate registrations. */
export function listRoutes(app: any): { routes: RouteInfo[]; shadowed: number } {
  const all: RouteInfo[] = [];
  walk(app.router.stack, "", all);
  const unique = Array.from(new Map(all.map((r) => [`${r.method} ${r.path}`, r])).values());
  return { routes: unique, shadowed: all.length - unique.length };
}
