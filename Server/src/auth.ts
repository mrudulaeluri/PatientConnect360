//backend Authentication Controller
//It handles all the user login, signup, and session logic.

import { Router, Request, Response } from "express";
import { prisma } from "./db";
import bcrypt from "bcrypt";
import { setAuthCookie, clearAuthCookie, getAuthUser } from "./lib/authToken";
import { AuditActionType } from "@prisma/client";
import { loginLimiter, loginIpLimiter, otpSendLimiter, otpVerifyLimiter, signupLimiter } from "./middleware/rateLimits";
import { passwordPolicyErrors } from "./lib/passwordPolicy";
import { sendOtp, checkOtp, OtpNotConfiguredError, OtpDeliveryError } from "./lib/otp";
import { logAuditEvent } from "./lib/audit";
import { recordDailyActivity } from "./lib/activityRollup";
import {
  validateOnboardingInvitation,
  persistConsents,
  persistCommunicationPreferences,
  isAccountLocked,
  lockoutRemainingMs,
} from "./lib/onboarding";
import type { ConsentInput, CommPrefInput } from "./lib/onboarding";

//express router 
const router = Router();
const MAX_OTP_ATTEMPTS = 3;

function otpErrorResponse(res: Response, err: unknown, fallback: string) {
  if (err instanceof OtpNotConfiguredError) {
    return res.status(503).json({ error: "Verification service not configured" });
  }
  if (err instanceof OtpDeliveryError && err.twilioCode === 60217) {
    return res.status(503).json({ error: "Verification email channel is not configured" });
  }
  console.error(fallback, err);
  return res.status(500).json({ error: fallback });
}

// POST /api/auth/register
// Body: { email, username, password, role?, profileData? }
// Feature 1: This route is now restricted — only for dev/internal use.
// Production onboarding uses invite + OTP flow via /send-otp → /verify-otp.
router.post("/register", signupLimiter, async (req: Request, res: Response) => {
  try {
    const { email, username, password, role, profileData } = req.body || {};
    if (!email || !username || !password) {
      return res.status(400).json({ error: "email, username, and password are required" });
    }
    const policyErrors = passwordPolicyErrors(password);
    if (policyErrors.length) {
      return res.status(400).json({ error: policyErrors[0], details: policyErrors });
    }

    // Feature 1: Restrict direct registration in production
    if (process.env.NODE_ENV === "production") {
      return res.status(403).json({
        error: "Direct registration is disabled. Please use an invitation code to sign up.",
      });
    }

    // Admin accounts are only created through an admin invitation (send-otp) or
    // the createAdmin script, never by self-registration.
    if (role === "ADMIN") {
      return res.status(403).json({ error: "Admin accounts cannot be self-registered" });
    }

    // if role provided and invalid, reject
    const allowed = ["PATIENT", "CAREGIVER", "CLINICIAN"];
    const roleToUse = allowed.includes(role) ? role : "PATIENT";

    const existing = await prisma.user.findFirst({
      where: { OR: [{ email }, { username }] }
    });
    if (existing) return res.status(409).json({ error: "email or username already in use" });

    const passwordHash = await bcrypt.hash(password, 12);
    
    // Create user with profile data based on role
    const user = await prisma.user.create({
      data: { 
        email, 
        username, 
        passwordHash, 
        role: roleToUse as any,
        // Create profile based on role
        ...(roleToUse === "PATIENT" && profileData ? {
          patientProfile: {
            create: ({
              username: username,
              legalName: profileData.legalName,
              dateOfBirth: new Date(profileData.dateOfBirth),
              phoneNumber: profileData.phoneNumber,
              homeAddress: profileData.homeAddress,
              apartmentSuite: profileData.apartmentSuite || null,
              insuranceProvider: profileData.insuranceProvider,
              insurancePolicyNumber: profileData.insurancePolicyNumber,
              preferredPharmacyName: profileData.preferredPharmacyName,
              pharmacyAddress: profileData.pharmacyAddress,
              pharmacyPhoneNumber: profileData.pharmacyPhoneNumber,
              uploadedFileName: profileData.uploadedFileName || null,
              uploadedFileUrl: profileData.uploadedFileUrl || null,
            } as any)
          }
        } : {}),
        ...(roleToUse === "CLINICIAN" && profileData ? {
          clinicianProfile: {
            create: ({
              username: username,
              specialization: profileData.specialization || null,
              licenseNumber: profileData.licenseNumber || null,
              hospitalAffiliation: profileData.hospitalAffiliation || null,
            } as any)
          }
        } : {}),
        ...(roleToUse === "CAREGIVER" && profileData ? {
          caregiverProfile: {
            create: {
              relationship: profileData.relationship || null,
              certifications: profileData.certifications || null,
            }
          }
        } : {}),
      },
      select: { id: true, email: true, username: true, role: true }
    });

    setAuthCookie(res, user.id, user.role);
    res.json({ user });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "server error" });
  }
});

// POST /api/auth/send-otp
// Start a pending signup: store pending data and send OTP via Twilio Verify
// Feature 1: Extended to support invite-based onboarding for all roles.
router.post("/send-otp", signupLimiter, otpSendLimiter, async (req: Request, res: Response) => {
  try {
    const { email, username, password, role, profileData, consents, communicationPreferences, invitationCode } = req.body || {};
    if (!email || !username || !password) {
      return res.status(400).json({ error: "email, username, and password are required" });
    }
    const policyErrors = passwordPolicyErrors(password);
    if (policyErrors.length) {
      return res.status(400).json({ error: policyErrors[0], details: policyErrors });
    }

    // ── Invitation code validation for non-caregiver roles ────────────────
    // Caregiver still uses profileData.invitationCode for backward compat
    const effectiveRole = role || "PATIENT";
    
    // For clinician and admin, invitation code is required
    if (effectiveRole === "CLINICIAN" || effectiveRole === "ADMIN") {
      const code = invitationCode || profileData?.invitationCode;
      if (!code) {
        return res.status(400).json({ error: "Invitation code is required for signup" });
      }
      const result = await validateOnboardingInvitation(code);
      if (!result.valid) {
        return res.status(400).json({ error: result.reason });
      }
      // Verify the invitation matches the expected role
      if (result.invitation.targetRole !== effectiveRole) {
        return res.status(400).json({
          error: `This invitation is for ${result.invitation.targetRole} role, not ${effectiveRole}`,
        });
      }
    }

    // For patient, invitation code is optional (patients can self-register in MVP)
    // but if provided, validate it
    if (effectiveRole === "PATIENT" && (invitationCode || profileData?.invitationCode)) {
      const code = invitationCode || profileData?.invitationCode;
      const result = await validateOnboardingInvitation(code);
      if (!result.valid) {
        return res.status(400).json({ error: result.reason });
      }
      if (result.invitation.targetRole !== "PATIENT") {
        return res.status(400).json({
          error: `This invitation is for ${result.invitation.targetRole} role, not PATIENT`,
        });
      }
    }

    // ── Caregiver invitation code validation ─────────────────────────────
    if (effectiveRole === "CAREGIVER") {
      const caregiverInvCode = profileData?.invitationCode;
      if (!caregiverInvCode) {
        return res.status(400).json({ error: "Invitation code is required for caregiver signup" });
      }
      const invitation = await prisma.caregiverInvitation.findUnique({
        where: { code: caregiverInvCode.toUpperCase() },
      });
      if (!invitation) {
        return res.status(400).json({ error: "Invalid invitation code" });
      }
      if (invitation.status !== "PENDING") {
        return res.status(400).json({ error: `Invitation has been ${invitation.status.toLowerCase()}` });
      }
      if (new Date() > invitation.expiresAt) {
        await prisma.caregiverInvitation.update({
          where: { id: invitation.id },
          data: { status: "EXPIRED" },
        });
        return res.status(400).json({ error: "Invitation code has expired" });
      }
    }

    // Check for existing user collision before even sending OTP
    const existingUser = await prisma.user.findFirst({
      where: { OR: [{ email }, { username }] },
    });
    if (existingUser) {
      return res.status(409).json({ error: "email or username already in use" });
    }

    // Hash password before storing pending data
    const passwordHash = await bcrypt.hash(password, 12);

    const pending = {
      email,
      username,
      passwordHash,
      role: effectiveRole,
      profileData: profileData || null,
      invitationCode: invitationCode || profileData?.invitationCode || null,
      consents: consents || null,
      communicationPreferences: communicationPreferences || null,
    } as any;

    // Upsert pending verification record
    await (prisma as any).pendingVerification.upsert({
      where: { email },
      update: { pending, attempts: 0, lastSentAt: new Date() },
      create: { email, pending, attempts: 0, lastSentAt: new Date() },
    });

    try {
      await sendOtp(email);
    } catch (err) {
      return otpErrorResponse(res, err, "failed to send verification code");
    }

    res.json({ ok: true });
  } catch (e: any) {
    console.error(e);
    res.status(500).json({ error: "server error" });
  }
});

// POST /api/auth/resend-otp
router.post("/resend-otp", otpSendLimiter, async (req: Request, res: Response) => {
  try {
    const { email } = req.body || {};
    if (!email) return res.status(400).json({ error: "email is required" });

    const rec = await (prisma as any).pendingVerification.findUnique({ where: { email } });
    if (!rec) return res.status(404).json({ error: "no pending verification found" });

    const last = rec.lastSentAt ? new Date(rec.lastSentAt).getTime() : 0;
    const now = Date.now();
    const since = Math.floor((now - last) / 1000);
    if (last && since < 60) {
      return res.status(429).json({ error: "cooldown", retryAfter: 60 - since });
    }

    try {
      await sendOtp(email);
    } catch (err) {
      return otpErrorResponse(res, err, "failed to resend code");
    }

    await (prisma as any).pendingVerification.update({
      where: { email },
      data: { lastSentAt: new Date(), attempts: 0 },
    });

    res.json({ ok: true });
  } catch (e) {
    console.error("resend-otp error:", e);
    res.status(500).json({ error: "failed to resend code" });
  }
});

// POST /api/auth/verify-otp
// Feature 1: Extended to create profiles for all roles, persist consents + preferences,
// and handle onboarding invitation marking.
router.post("/verify-otp", otpVerifyLimiter, async (req: Request, res: Response) => {
  try {
    const { email, code } = req.body || {};
    if (!email || !code) return res.status(400).json({ error: "email and code are required" });

    const pendingRec = await (prisma as any).pendingVerification.findUnique({ where: { email } });
    if (!pendingRec) return res.status(404).json({ error: "no pending verification" });

    if (pendingRec.attempts >= MAX_OTP_ATTEMPTS) {
      return res.status(423).json({ error: "Too many failed attempts. Please request a new code." });
    }

    let approved: boolean;
    try {
      approved = await checkOtp(email, String(code));
    } catch (err) {
      return otpErrorResponse(res, err, "verification failed");
    }

    if (!approved) {
      const updated = await (prisma as any).pendingVerification.update({
        where: { email },
        data: { attempts: { increment: 1 } },
      });
      if (updated.attempts >= MAX_OTP_ATTEMPTS) {
        return res.status(423).json({ error: "Too many failed attempts. Please request a new code." });
      }
      return res.status(400).json({ error: "Invalid code. Please try again." });
    }

    // Approved — create user from pending data
    const pending = pendingRec.pending as any;
    // Check again for existing user collisions
    const existing = await prisma.user.findFirst({ where: { OR: [{ email }, { username: pending.username }] } });
    if (existing) {
      // remove pending and return conflict
      await (prisma as any).pendingVerification.delete({ where: { email } });
      return res.status(409).json({ error: "email or username already in use" });
    }

    // prepare patient profile creation separately to avoid type conflicts
    let patientProfileData: any = undefined;
    if (pending.role === "PATIENT" && pending.profileData) {
      patientProfileData = {
        username: pending.username,
        legalName: pending.profileData.legalName,
        phoneNumber: pending.profileData.phoneNumber,
        homeAddress: pending.profileData.homeAddress,
        apartmentSuite: pending.profileData.apartmentSuite || null,
        insuranceProvider: pending.profileData.insuranceProvider,
        insurancePolicyNumber: pending.profileData.insurancePolicyNumber,
        preferredPharmacyName: pending.profileData.preferredPharmacyName,
        pharmacyAddress: pending.profileData.pharmacyAddress,
        pharmacyPhoneNumber: pending.profileData.pharmacyPhoneNumber,
        uploadedFileName: pending.profileData.uploadedFileName || null,
        uploadedFileUrl: pending.profileData.uploadedFileUrl || null,
      };
      if (pending.profileData.dateOfBirth) {
        patientProfileData.dateOfBirth = new Date(pending.profileData.dateOfBirth);
      }
    }

    // ── Caregiver: create user + profile + link in a single transaction ──
    if (pending.role === "CAREGIVER" && pending.profileData?.invitationCode) {
      const invCode = pending.profileData.invitationCode.toUpperCase();
      const invitation = await prisma.caregiverInvitation.findUnique({ where: { code: invCode } });
      if (!invitation || invitation.status !== "PENDING") {
        await (prisma as any).pendingVerification.delete({ where: { email } });
        return res.status(400).json({ error: "Invitation code is no longer valid" });
      }

      const result = await prisma.$transaction(async (tx) => {
        const newUser = await tx.user.create({
          data: {
            email: pending.email,
            username: pending.username,
            passwordHash: pending.passwordHash,
            role: "CAREGIVER" as any,
            caregiverProfile: {
              create: {
                legalFirstName: pending.profileData.legalFirstName || null,
                legalLastName: pending.profileData.legalLastName || null,
                phoneNumber: pending.profileData.phoneNumber || null,
                relationship: pending.profileData.relationship || null,
              },
            },
          },
          select: { id: true, email: true, username: true, role: true },
        });

        await tx.caregiverPatientLink.create({
          data: {
            caregiverId: newUser.id,
            patientId: invitation.patientId,
            invitationId: invitation.id,
            relationship: pending.profileData.relationship || null,
            isPrimary: false,
            isActive: true,
          },
        });

        await tx.caregiverInvitation.update({
          where: { id: invitation.id },
          data: {
            status: "ACCEPTED",
            usedAt: new Date(),
            usedByUserId: newUser.id,
          },
        });

        return newUser;
      });

      // Feature 1: Persist consents and communication preferences
      if (pending.consents && Array.isArray(pending.consents)) {
        await persistConsents(result.id, pending.consents as ConsentInput[]);
      }
      if (pending.communicationPreferences) {
        await persistCommunicationPreferences(result.id, pending.communicationPreferences as CommPrefInput);
      }

      await (prisma as any).pendingVerification.delete({ where: { email } });

      await logAuditEvent({
        actorId: result.id,
        actorRole: "CAREGIVER",
        actionType: AuditActionType.ONBOARDING_COMPLETED,
        description: `Caregiver ${result.username} completed onboarding via invitation`,
        metadata: { invitationCode: invCode },
      });

      return res.json({ ok: true, user: result });
    }

    // ── Clinician: create user + profile ─────────────────────────────────
    if (pending.role === "CLINICIAN") {
      const createdUser = await prisma.user.create({
        data: {
          email: pending.email,
          username: pending.username,
          passwordHash: pending.passwordHash,
          role: "CLINICIAN" as any,
          clinicianProfile: {
            create: {
              username: pending.username,
              specialization: pending.profileData?.specialization || null,
              licenseNumber: pending.profileData?.licenseNumber || null,
              hospitalAffiliation: pending.profileData?.hospitalAffiliation || null,
            },
          },
        },
        select: { id: true, email: true, username: true, role: true },
      });

      // Mark onboarding invitation as used, if applicable
      if (pending.invitationCode) {
        try {
          await prisma.onboardingInvitation.updateMany({
            where: { code: pending.invitationCode.toUpperCase(), status: "PENDING" },
            data: { status: "ACCEPTED", usedAt: new Date(), usedByUserId: createdUser.id },
          });
        } catch (e) {
          console.error("Failed to mark onboarding invitation:", e);
        }
      }

      // Persist consents and preferences
      if (pending.consents && Array.isArray(pending.consents)) {
        await persistConsents(createdUser.id, pending.consents as ConsentInput[]);
      }
      if (pending.communicationPreferences) {
        await persistCommunicationPreferences(createdUser.id, pending.communicationPreferences as CommPrefInput);
      }

      await (prisma as any).pendingVerification.delete({ where: { email } });

      await logAuditEvent({
        actorId: createdUser.id,
        actorRole: "CLINICIAN",
        actionType: AuditActionType.ONBOARDING_COMPLETED,
        description: `Clinician ${createdUser.username} completed onboarding`,
      });

      return res.json({ ok: true, user: createdUser });
    }

    // ── Admin: create user + profile ─────────────────────────────────────
    if (pending.role === "ADMIN") {
      const createdUser = await prisma.user.create({
        data: {
          email: pending.email,
          username: pending.username,
          passwordHash: pending.passwordHash,
          role: "ADMIN" as any,
        },
        select: { id: true, email: true, username: true, role: true },
      });

      // Create admin profile
      await (prisma as any).adminProfile.create({
        data: {
          userId: createdUser.id,
          displayName: pending.username,
          phoneNumber: pending.profileData?.phoneNumber || null,
          superAdmin: false,
        },
      });

      // Mark onboarding invitation as used, if applicable
      if (pending.invitationCode) {
        try {
          await prisma.onboardingInvitation.updateMany({
            where: { code: pending.invitationCode.toUpperCase(), status: "PENDING" },
            data: { status: "ACCEPTED", usedAt: new Date(), usedByUserId: createdUser.id },
          });
        } catch (e) {
          console.error("Failed to mark onboarding invitation:", e);
        }
      }

      // Persist consents and preferences
      if (pending.consents && Array.isArray(pending.consents)) {
        await persistConsents(createdUser.id, pending.consents as ConsentInput[]);
      }
      if (pending.communicationPreferences) {
        await persistCommunicationPreferences(createdUser.id, pending.communicationPreferences as CommPrefInput);
      }

      await (prisma as any).pendingVerification.delete({ where: { email } });

      await logAuditEvent({
        actorId: createdUser.id,
        actorRole: "ADMIN",
        actionType: AuditActionType.ONBOARDING_COMPLETED,
        description: `Admin ${createdUser.username} completed onboarding`,
      });

      return res.json({ ok: true, user: createdUser });
    }

    // ── Standard patient user creation ───────────────────────────────────
    const createdUser = await prisma.user.create({
      data: {
        email: pending.email,
        username: pending.username,
        passwordHash: pending.passwordHash,
        role: pending.role as any,
        ...(patientProfileData ? { patientProfile: { create: patientProfileData } } : {}),
      },
      select: { id: true, email: true, username: true, role: true }
    });

    // Mark onboarding invitation as used, if applicable
    if (pending.invitationCode) {
      try {
        await prisma.onboardingInvitation.updateMany({
          where: { code: pending.invitationCode.toUpperCase(), status: "PENDING" },
          data: { status: "ACCEPTED", usedAt: new Date(), usedByUserId: createdUser.id },
        });
      } catch (e) {
        console.error("Failed to mark onboarding invitation:", e);
      }
    }

    // Feature 1: Persist consents and communication preferences
    if (pending.consents && Array.isArray(pending.consents)) {
      await persistConsents(createdUser.id, pending.consents as ConsentInput[]);
    }
    if (pending.communicationPreferences) {
      await persistCommunicationPreferences(createdUser.id, pending.communicationPreferences as CommPrefInput);
    }

    // Clean up pending record
    await (prisma as any).pendingVerification.delete({ where: { email } });

    await logAuditEvent({
      actorId: createdUser.id,
      actorRole: pending.role,
      actionType: AuditActionType.ONBOARDING_COMPLETED,
      description: `${pending.role} ${createdUser.username} completed onboarding`,
    });

    res.json({ ok: true, user: createdUser });
  } catch (e) {
    console.error("verify-otp error:", e);
    res.status(500).json({ error: "verification failed" });
  }
});

// POST /api/auth/login
// Body: { emailOrUsername, password, rememberMe? }
// Feature 1: Added true lockout enforcement and gated admin bootstrap.

// helper that creates a default admin account if none exist.
// Feature 1: Gated behind NODE_ENV !== "production" for security.
async function ensureAdminExists(): Promise<{username:string,password:string}|null> {
  // Feature 1: Only allow in development/test, never in production
  if (process.env.NODE_ENV === "production" && !process.env.ALLOW_DEV_ADMIN_BOOTSTRAP) {
    return null;
  }

  const count = await prisma.user.count({ where: { role: "ADMIN" } });
  if (count > 0) return null;

  const email = process.env.ADMIN_EMAIL?.trim() || "admin@local";
  const username = process.env.ADMIN_USERNAME?.trim() || "admin";
  const password = process.env.ADMIN_PASSWORD || "admin123";
  const passwordHash = await bcrypt.hash(password, 12);

  const admin = await prisma.user.create({
    data: {
      email,
      username,
      passwordHash,
      role: "ADMIN",
    },
  });

  // make sure a profile row exists so other parts of the app are happy
  await (prisma as any).adminProfile.create({
    data: {
      userId: admin.id,
      displayName: username,
      phoneNumber: null,
      superAdmin: true,
    },
  });

  console.log(`No admins found; created default admin "${username}" from ADMIN_* env vars (non-production only).`);
  return { username, password };
}

router.post("/login", loginIpLimiter, loginLimiter, async (req: Request, res: Response) => {
  try {
    const { emailOrUsername, password, rememberMe } = req.body || {};
    if (!emailOrUsername || !password) {
      return res.status(400).json({ error: "emailOrUsername and password are required" });
    }

    // if database contains no admin yet, create one before attempting lookup
    const created = await ensureAdminExists();
    if (created) {
      console.warn(
        "Created default admin account; credentials returned in response. " +
          "Change ADMIN_* env vars or use the createAdmin script to reset."
      );
    }

    const user = await prisma.user.findFirst({
      where: { OR: [{ email: emailOrUsername }, { username: emailOrUsername }] },
    });

    // If user does not exist, return generic invalid credentials (don't reveal which)
    if (!user) {
      // Log failed login attempt for non-existent user (security tracking)
      try {
        await logAuditEvent({
          actorId: null,
          actorRole: null,
          actionType: AuditActionType.LOGIN,
          description: `Failed login attempt for non-existent user`,
          metadata: { success: false, emailOrUsername },
        });
      } catch (e) {
        console.error("Failed to log audit event:", e);
      }
      
      return res.status(401).json({ error: "invalid credentials" });
    }

    // Feature 1: True lockout enforcement
    if (isAccountLocked(user.failedLoginAttempts, user.lastFailedAt)) {
      const remainingMs = lockoutRemainingMs(user.lastFailedAt);
      const remainingMin = Math.ceil(remainingMs / 60000);

      await logAuditEvent({
        actorId: user.id,
        actorRole: user.role as any,
        actionType: AuditActionType.ACCOUNT_LOCKED,
        description: `Login attempt blocked — account locked for user ${user.username}`,
        metadata: { remainingMinutes: remainingMin },
      });

      return res.status(423).json({
        error: `Account temporarily locked. Try again in ${remainingMin} minute(s).`,
        lockedUntil: new Date(Date.now() + remainingMs).toISOString(),
      });
    }

    const ok = await bcrypt.compare(password, user.passwordHash);

    // If password is incorrect, increment failed counter and record time
    if (!ok) {
      try {
        await prisma.user.update({
          where: { id: user.id },
          data: {
            failedLoginAttempts: { increment: 1 },
            lastFailedAt: new Date()
          }
        });
        
        // Log audit event for failed login attempt
        await logAuditEvent({
          actorId: user.id,
          actorRole: user.role as any,
          actionType: AuditActionType.LOGIN,
          description: `Failed login attempt for user ${user.username}`,
          metadata: { success: false, emailOrUsername },
        });
      } catch (e) {
        console.error("Failed to update failed login counter:", e);
      }
      return res.status(401).json({ error: "invalid credentials" });
    }

    // Successful login — reset failed attempts and record last login
    try {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          lastLogin: new Date(),
          failedLoginAttempts: 0,
          lastFailedAt: null
        }
      });
      
      // Log audit event for successful login
      await logAuditEvent({
        actorId: user.id,
        actorRole: user.role as any,
        actionType: AuditActionType.LOGIN,
        description: `User ${user.username} logged in successfully`,
        metadata: { success: true, rememberMe: Boolean(rememberMe) },
      });

      // Feature 5: record daily activity rollup for DAU tracking
      recordDailyActivity(user.id).catch(() => {});
    } catch (e) {
      console.error("Failed to update login metadata:", e);
    }

    // Feature 2 (B7): pass rememberMe flag to extend cookie/JWT expiry
    setAuthCookie(res, user.id, user.role, Boolean(rememberMe));
    res.json({ user: { id: user.id, email: user.email, username: user.username, role: user.role } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "server error" });
  }
});

// POST /api/auth/logout
router.post("/logout", (_req: Request, res: Response) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

// GET /api/auth/me
router.get("/me", async (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.json({ user: null });

    const user = await prisma.user.findUnique({
      where: { id: authUser.id },
      select: { id: true, email: true, username: true, role: true }
    });
    res.json({ user });
  } catch {
    res.json({ user: null });
  }
});

export default router;
