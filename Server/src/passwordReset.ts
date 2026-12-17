import { Router, Request, Response } from "express";
import { prisma } from "./db";
import bcrypt from "bcrypt";
import { sendOtp, checkOtp, OtpNotConfiguredError } from "./lib/otp";
import { otpSendLimiter, otpVerifyLimiter } from "./middleware/rateLimits";
import { passwordPolicyErrors } from "./lib/passwordPolicy";

const router = Router();

export const MAX_RESET_ATTEMPTS = 5;

// Same response whether or not the account exists, so this endpoint cannot be
// used to discover which emails are registered.
const GENERIC_REQUEST_RESPONSE = {
  success: true,
  message: "If an account exists for that email, a verification code has been sent.",
};

// POST /api/password-reset/request
// Body: { email }
router.post("/request", otpSendLimiter, async (req: Request, res: Response) => {
  try {
    const { email } = req.body || {};
    if (!email || typeof email !== "string") {
      return res.status(400).json({ error: "Email is required" });
    }

    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (!user) return res.json(GENERIC_REQUEST_RESPONSE);

    try {
      await sendOtp(email);
    } catch (err) {
      if (err instanceof OtpNotConfiguredError) {
        return res.status(503).json({ error: "Verification service not configured" });
      }
      console.error("Password reset request error:", err);
      return res.status(500).json({ error: "Server error" });
    }

    // A new code resets the attempt counter.
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordResetAttempts: 0 },
    });

    res.json(GENERIC_REQUEST_RESPONSE);
  } catch (error) {
    console.error("Password reset request error:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/password-reset/verify
// Body: { email, otp, newPassword, confirmPassword }
router.post("/verify", otpVerifyLimiter, async (req: Request, res: Response) => {
  try {
    const { email, otp, newPassword, confirmPassword } = req.body || {};

    if (!email || !otp || !newPassword || !confirmPassword) {
      return res.status(400).json({ error: "All fields are required" });
    }
    if (typeof newPassword !== "string" || newPassword !== confirmPassword) {
      return res.status(400).json({ error: "Passwords do not match" });
    }
    const policyErrors = passwordPolicyErrors(newPassword);
    if (policyErrors.length) {
      return res.status(400).json({ error: policyErrors[0], details: policyErrors });
    }

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      return res.status(401).json({ error: "Invalid email or code" });
    }

    // Enforce the lockout before checking the code, not only after.
    if ((user.passwordResetAttempts || 0) >= MAX_RESET_ATTEMPTS) {
      return res.status(429).json({ error: "Too many failed attempts. Please request a new code." });
    }

    let approved: boolean;
    try {
      approved = await checkOtp(email, String(otp));
    } catch (err) {
      if (err instanceof OtpNotConfiguredError) {
        return res.status(503).json({ error: "Verification service not configured" });
      }
      throw err;
    }

    if (!approved) {
      const updated = await prisma.user.update({
        where: { id: user.id },
        data: { passwordResetAttempts: { increment: 1 } },
        select: { passwordResetAttempts: true },
      });
      if (updated.passwordResetAttempts >= MAX_RESET_ATTEMPTS) {
        return res.status(429).json({ error: "Too many failed attempts. Please request a new code." });
      }
      return res.status(401).json({ error: "Invalid code. Please try again." });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, passwordResetAttempts: 0, failedLoginAttempts: 0, lastFailedAt: null },
    });

    res.json({
      success: true,
      message: "Password updated successfully. You can now login with your new password.",
    });
  } catch (error) {
    console.error("Password reset verify error:", error);
    res.status(500).json({ error: "Server error" });
  }
});

export default router;
