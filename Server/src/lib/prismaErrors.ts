import { Prisma } from "@prisma/client";
import type { Response } from "express";

/** Prisma "record to update/delete does not exist". */
export function isRecordNotFound(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025";
}

/** Prisma foreign-key violation (referenced row does not exist). */
export function isForeignKeyViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003";
}

/**
 * Maps expected Prisma errors to client errors and logs everything else.
 * Never sends database error text to the client.
 */
export function sendDbError(res: Response, e: unknown, label: string, notFoundMessage = "Not found") {
  if (isRecordNotFound(e)) return res.status(404).json({ error: notFoundMessage });
  if (isForeignKeyViolation(e)) return res.status(400).json({ error: "Referenced record does not exist" });
  console.error(`${label} failed:`, e);
  return res.status(500).json({ error: "Server error" });
}
