import { Prisma, PrismaClient } from "@prisma/client";

/**
 * Query logging is opt-in:
 *   PRISMA_LOG_QUERIES=1     print every SQL statement with its duration
 *   PRISMA_SLOW_QUERY_MS=50  print only statements slower than this
 * Benchmarks also read per-request query counts through onQuery().
 */
const logQueries = process.env.PRISMA_LOG_QUERIES === "1";
const slowMs = Number(process.env.PRISMA_SLOW_QUERY_MS || 0);
const wantEvents = logQueries || slowMs > 0 || process.env.PRISMA_QUERY_EVENTS === "1";

export const prisma = wantEvents
  ? new PrismaClient({ log: [{ emit: "event", level: "query" }] })
  : new PrismaClient();

type QueryListener = (e: Prisma.QueryEvent) => void;
const listeners = new Set<QueryListener>();

if (wantEvents) {
  (prisma as unknown as PrismaClient<Prisma.PrismaClientOptions, "query">).$on("query", (e) => {
    if (logQueries || (slowMs > 0 && e.duration >= slowMs)) {
      console.log(`[prisma ${e.duration}ms] ${e.query.replace(/\s+/g, " ").slice(0, 500)}`);
    }
    for (const l of listeners) l(e);
  });
}

/** Subscribe to query events (only when query events are enabled). Returns an unsubscribe function. */
export function onQuery(listener: QueryListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
