-- Brings the migration history in line with schema.prisma.
-- These objects existed in schema.prisma (and in databases created with `prisma db push`)
-- but were never captured in a migration, so `prisma migrate deploy` on a fresh database
-- produced a schema the server could not run against. Every statement is idempotent so
-- databases that already have these objects can apply this migration safely.

-- AlterEnum


ALTER TYPE "AuditActionType" ADD VALUE IF NOT EXISTS 'ONBOARDING_INVITATION_CREATED';
ALTER TYPE "AuditActionType" ADD VALUE IF NOT EXISTS 'ONBOARDING_INVITATION_REVOKED';
ALTER TYPE "AuditActionType" ADD VALUE IF NOT EXISTS 'ONBOARDING_INVITATION_USED';
ALTER TYPE "AuditActionType" ADD VALUE IF NOT EXISTS 'ONBOARDING_COMPLETED';
ALTER TYPE "AuditActionType" ADD VALUE IF NOT EXISTS 'CONSENT_ACCEPTED';
ALTER TYPE "AuditActionType" ADD VALUE IF NOT EXISTS 'ACCOUNT_LOCKED';

-- AlterTable
ALTER TABLE "AgencySettings" ADD COLUMN IF NOT EXISTS "feedbackEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN IF NOT EXISTS "messagingEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN IF NOT EXISTS "notificationDefaults" TEXT,
ADD COLUMN IF NOT EXISTS "notificationsEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN IF NOT EXISTS "pilotLaunchNotes" TEXT,
ADD COLUMN IF NOT EXISTS "recordsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "PatientPrivacySettings" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "UserActivityDaily" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "day" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "eventCount" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "UserActivityDaily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "OnboardingInvitation" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "targetRole" "Role" NOT NULL,
    "email" TEXT NOT NULL,
    "phoneNumber" TEXT,
    "invitedByUserId" TEXT,
    "patientId" TEXT,
    "metadata" JSONB,
    "status" "InvitationStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "usedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnboardingInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "UserConsent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "consentType" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT '1.0',
    "accepted" BOOLEAN NOT NULL DEFAULT true,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipAddress" TEXT,

    CONSTRAINT "UserConsent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "UserCommunicationPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emailEnabled" BOOLEAN NOT NULL DEFAULT true,
    "smsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "inAppEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserCommunicationPreference_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UserActivityDaily_day_idx" ON "UserActivityDaily"("day");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UserActivityDaily_userId_idx" ON "UserActivityDaily"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UserActivityDaily_userId_day_key" ON "UserActivityDaily"("userId", "day");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "OnboardingInvitation_code_key" ON "OnboardingInvitation"("code");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OnboardingInvitation_code_idx" ON "OnboardingInvitation"("code");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OnboardingInvitation_targetRole_idx" ON "OnboardingInvitation"("targetRole");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OnboardingInvitation_email_idx" ON "OnboardingInvitation"("email");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OnboardingInvitation_status_idx" ON "OnboardingInvitation"("status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OnboardingInvitation_expiresAt_idx" ON "OnboardingInvitation"("expiresAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UserConsent_userId_idx" ON "UserConsent"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UserConsent_consentType_idx" ON "UserConsent"("consentType");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UserConsent_userId_consentType_key" ON "UserConsent"("userId", "consentType");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UserCommunicationPreference_userId_key" ON "UserCommunicationPreference"("userId");

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserActivityDaily_userId_fkey') THEN
    ALTER TABLE "UserActivityDaily" ADD CONSTRAINT "UserActivityDaily_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OnboardingInvitation_invitedByUserId_fkey') THEN
    ALTER TABLE "OnboardingInvitation" ADD CONSTRAINT "OnboardingInvitation_invitedByUserId_fkey" FOREIGN KEY ("invitedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OnboardingInvitation_usedByUserId_fkey') THEN
    ALTER TABLE "OnboardingInvitation" ADD CONSTRAINT "OnboardingInvitation_usedByUserId_fkey" FOREIGN KEY ("usedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserConsent_userId_fkey') THEN
    ALTER TABLE "UserConsent" ADD CONSTRAINT "UserConsent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserCommunicationPreference_userId_fkey') THEN
    ALTER TABLE "UserCommunicationPreference" ADD CONSTRAINT "UserCommunicationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

