// Lists every HTTP route the API exposes by walking the mounted Express routers.
// Usage: npm run routes            (add -- --json for JSON)
// Needs no database: the app is constructed but never listens.
import { listRoutes } from "../src/lib/routeInventory";

process.env.JWT_SECRET ||= "route-listing-only-route-listing-only-0000";

async function main() {
  const { app } = await import("../src/app");
  const { routes, shadowed } = listRoutes(app);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(routes, null, 2));
  } else {
    for (const r of routes) console.log(`${r.method.padEnd(6)} ${r.path}`);
    console.log(`\n${routes.length} routes${shadowed ? ` (${shadowed} duplicate registrations shadowed by an earlier one)` : ""}`);
  }
  process.exit(0);
}

main();
