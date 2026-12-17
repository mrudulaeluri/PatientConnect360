// The only place in the server that signs or verifies auth JWTs.
import type { Request, Response, CookieOptions } from "express";
import jwt from "jsonwebtoken";
import { getJwtSecret, isProduction } from "../config";

export const AUTH_COOKIE_NAME = "auth";
const ALGORITHM = "HS256" as const;

export type AuthRole = "ADMIN" | "PATIENT" | "CAREGIVER" | "CLINICIAN";
export type AuthUser = { id: string; role: AuthRole };

const ROLES: ReadonlySet<string> = new Set(["ADMIN", "PATIENT", "CAREGIVER", "CLINICIAN"]);

export function signAuthToken(userId: string, role: string, rememberMe = false): string {
  return jwt.sign({ uid: userId, role }, getJwtSecret(), {
    algorithm: ALGORITHM,
    expiresIn: rememberMe ? "30d" : "7d",
  });
}

/** Returns the user encoded in a valid, unexpired token, or null for anything else. */
export function verifyAuthToken(token: string | undefined | null): AuthUser | null {
  if (!token || typeof token !== "string") return null;
  try {
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: [ALGORITHM] });
    if (typeof payload !== "object" || payload === null) return null;
    const { uid, role } = payload as { uid?: unknown; role?: unknown };
    if (typeof uid !== "string" || !uid) return null;
    if (typeof role !== "string" || !ROLES.has(role)) return null;
    return { id: uid, role: role as AuthRole };
  } catch {
    return null;
  }
}

/** Reads and verifies the auth cookie on a request. */
export function getAuthUser(req: Request): AuthUser | null {
  return verifyAuthToken((req as any).cookies?.[AUTH_COOKIE_NAME]);
}

export function authCookieOptions(rememberMe = false): CookieOptions {
  return {
    httpOnly: true,
    // The production web app is served from a different site than the API,
    // so the cookie must be SameSite=None, which browsers only accept with Secure.
    sameSite: isProduction ? "none" : "lax",
    secure: isProduction,
    path: "/",
    maxAge: (rememberMe ? 30 : 7) * 24 * 60 * 60 * 1000,
  };
}

export function setAuthCookie(res: Response, userId: string, role: string, rememberMe = false): void {
  res.cookie(AUTH_COOKIE_NAME, signAuthToken(userId, role, rememberMe), authCookieOptions(rememberMe));
}

export function clearAuthCookie(res: Response): void {
  const { maxAge: _maxAge, ...opts } = authCookieOptions();
  res.clearCookie(AUTH_COOKIE_NAME, opts);
}
