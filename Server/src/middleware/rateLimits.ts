// Rate limits for unauthenticated, abuse-prone endpoints.
//
// Limits are in-memory per process (fine for a single API instance; a shared
// store such as Redis is needed when running several replicas).
// Every limit can be raised with RATE_LIMIT_MULTIPLIER (e.g. for load tests).
import rateLimit, { ipKeyGenerator, type Options } from "express-rate-limit";
import type { Request } from "express";

const MINUTE = 60 * 1000;

function multiplier(): number {
  const raw = Number(process.env.RATE_LIMIT_MULTIPLIER);
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

function bodyField(req: Request, field: string): string {
  const value = (req.body || {})[field];
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function ip(req: Request): string {
  return ipKeyGenerator(req.ip || "unknown");
}

function limiter(name: string, max: number, windowMs: number, extra: Partial<Options> = {}) {
  return rateLimit({
    windowMs,
    limit: Math.ceil(max * multiplier()),
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "Too many requests. Please wait and try again.", limiter: name },
    ...extra,
  });
}

/** Failed logins per IP + account: 10 per 15 minutes. Successful logins are not counted. */
export const loginLimiter = limiter("login", 10, 15 * MINUTE, {
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${ip(req)}|${bodyField(req, "emailOrUsername")}`,
});

/** All login attempts per IP: 100 per 15 minutes (stops spraying many accounts). */
export const loginIpLimiter = limiter("login-ip", 100, 15 * MINUTE, {
  skipSuccessfulRequests: true,
});

/** OTP / reset-code sends per IP + email: 5 per 15 minutes. */
export const otpSendLimiter = limiter("otp-send", 5, 15 * MINUTE, {
  keyGenerator: (req) => `${ip(req)}|${bodyField(req, "email")}`,
});

/** OTP / reset-code checks per IP + email: 10 per 15 minutes. */
export const otpVerifyLimiter = limiter("otp-verify", 10, 15 * MINUTE, {
  keyGenerator: (req) => `${ip(req)}|${bodyField(req, "email")}`,
});

/** Account creation attempts per IP: 20 per hour. */
export const signupLimiter = limiter("signup", 20, 60 * MINUTE);

/** Invitation-code lookups and redemptions per IP: 30 per 15 minutes (codes are short). */
export const codeLookupLimiter = limiter("code-lookup", 30, 15 * MINUTE);
