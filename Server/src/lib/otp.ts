// One-time codes for signup and password reset.
//
// Production: Twilio Verify (email channel) sends and checks the code.
// Local development / CI without Twilio keys: set OTP_DEV_MODE=true. Codes are
// generated in-process, kept hashed in memory for 10 minutes, and printed to the
// server log. OTP_DEV_CODE pins the code (used by the test suite). Dev mode is
// refused when NODE_ENV=production.
import crypto from "crypto";
import { twilioClient, twilioServiceSid } from "../twilio";
import { isProduction } from "../config";

export class OtpNotConfiguredError extends Error {
  constructor() {
    super("OTP service not configured");
  }
}

export class OtpDeliveryError extends Error {
  constructor(public readonly twilioCode?: number) {
    super("failed to send verification code");
  }
}

const DEV_TTL_MS = 10 * 60 * 1000;
const devCodes = new Map<string, { hash: string; expiresAt: number }>();

function devModeEnabled(): boolean {
  return process.env.OTP_DEV_MODE === "true" && !isProduction;
}

function twilioReady(): boolean {
  return Boolean(twilioClient && twilioServiceSid);
}

function hash(code: string): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

function key(destination: string): string {
  return destination.trim().toLowerCase();
}

export function otpProvider(): "twilio" | "dev" | "none" {
  if (twilioReady()) return "twilio";
  if (devModeEnabled()) return "dev";
  return "none";
}

export async function sendOtp(email: string): Promise<void> {
  const provider = otpProvider();
  if (provider === "twilio") {
    try {
      await twilioClient!.verify.v2.services(twilioServiceSid).verifications.create({
        to: email,
        channel: "email",
      });
    } catch (err: any) {
      console.error("OTP send failed (Twilio):", err?.code ?? err);
      throw new OtpDeliveryError(err?.code);
    }
    return;
  }
  if (provider === "dev") {
    const code = process.env.OTP_DEV_CODE || String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    devCodes.set(key(email), { hash: hash(code), expiresAt: Date.now() + DEV_TTL_MS });
    console.log(`[OTP_DEV_MODE] verification code for ${email}: ${code}`);
    return;
  }
  throw new OtpNotConfiguredError();
}

/** Returns true when the code is correct. Throws OtpNotConfiguredError when no provider exists. */
export async function checkOtp(email: string, code: string): Promise<boolean> {
  const provider = otpProvider();
  if (provider === "twilio") {
    try {
      const result = await twilioClient!.verify.v2.services(twilioServiceSid).verificationChecks.create({
        to: email,
        code,
      });
      return result.status === "approved";
    } catch (err: any) {
      // Twilio answers 404 for expired / already-used verifications.
      console.error("OTP check failed (Twilio):", err?.code ?? err);
      return false;
    }
  }
  if (provider === "dev") {
    const entry = devCodes.get(key(email));
    if (!entry || entry.expiresAt < Date.now()) return false;
    const ok = crypto.timingSafeEqual(Buffer.from(entry.hash), Buffer.from(hash(String(code))));
    if (ok) devCodes.delete(key(email));
    return ok;
  }
  throw new OtpNotConfiguredError();
}
