import { Prisma } from "@prisma/client";
import { prisma } from "../db";

/**
 * Ids of the most recent vital sign of each type for one patient, found with a
 * single DISTINCT ON query instead of one query per vital type.
 */
export async function latestVitalIdsByType(patientId: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT DISTINCT ON ("type") "id"
    FROM "VitalSign"
    WHERE "patientId" = ${patientId}
    ORDER BY "type", "recordedAt" DESC, "id" DESC
  `);
  return rows.map((r) => r.id);
}
