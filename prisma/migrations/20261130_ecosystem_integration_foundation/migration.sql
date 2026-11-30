-- Phase 1-8 Ecosystem Integration Foundation Migration (Strictly Additive & Idempotent)

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'OutboxStatus') THEN
    CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSED', 'FAILED');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'NotificationStatus') THEN
    CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SUPPRESSED_DUPLICATE');
  END IF;
END $$;

ALTER TABLE "StaffInvite"
  ADD COLUMN IF NOT EXISTS "fullName" TEXT,
  ADD COLUMN IF NOT EXISTS "capabilitiesJson" JSONB,
  ADD COLUMN IF NOT EXISTS "formMasterClassId" INTEGER,
  ADD COLUMN IF NOT EXISTS "subjectAllocationsJson" JSONB,
  ADD COLUMN IF NOT EXISTS "maskedCode" TEXT,
  ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "revokedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "revokeReason" TEXT;

CREATE INDEX IF NOT EXISTS "StaffInvite_email_usedAt_idx" ON "StaffInvite"("email", "usedAt");

ALTER TABLE "Payment_Record"
  ADD COLUMN IF NOT EXISTS "payerName" TEXT,
  ADD COLUMN IF NOT EXISTS "payerRelationship" TEXT,
  ADD COLUMN IF NOT EXISTS "payerPhone" TEXT,
  ADD COLUMN IF NOT EXISTS "paymentPurpose" TEXT;

CREATE INDEX IF NOT EXISTS "Payment_Record_Status_PaymentDate_idx" ON "Payment_Record"("Status", "PaymentDate");
CREATE INDEX IF NOT EXISTS "Scratch_Card_UsedBy_TermID_idx" ON "Scratch_Card"("UsedBy", "TermID");

ALTER TABLE "Invoice" DROP CONSTRAINT IF EXISTS "Invoice_StudentID_fkey";
ALTER TABLE "Invoice"
  ADD CONSTRAINT "Invoice_StudentID_fkey"
  FOREIGN KEY ("StudentID") REFERENCES "Student"("StudentID") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "IntegrationEvent" (
  "id" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "aggregateType" TEXT NOT NULL,
  "aggregateId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "payloadJson" JSONB NOT NULL,
  "actorUserId" INTEGER,
  "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "nextRetryAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "IntegrationEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "IntegrationEvent_idempotencyKey_key" ON "IntegrationEvent"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "IntegrationEvent_status_nextRetryAt_idx" ON "IntegrationEvent"("status", "nextRetryAt");
CREATE INDEX IF NOT EXISTS "IntegrationEvent_eventType_createdAt_idx" ON "IntegrationEvent"("eventType", "createdAt");
CREATE INDEX IF NOT EXISTS "IntegrationEvent_aggregateType_aggregateId_idx" ON "IntegrationEvent"("aggregateType", "aggregateId");

CREATE TABLE IF NOT EXISTS "NotificationDelivery" (
  "id" TEXT NOT NULL,
  "eventId" TEXT,
  "channel" TEXT NOT NULL DEFAULT 'EMAIL',
  "templateKey" TEXT NOT NULL,
  "recipient" TEXT NOT NULL,
  "subject" TEXT,
  "payloadJson" JSONB NOT NULL,
  "dedupeKey" TEXT NOT NULL,
  "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 4,
  "providerMsgId" TEXT,
  "lastError" TEXT,
  "nextRetryAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NotificationDelivery_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "NotificationDelivery_dedupeKey_key" ON "NotificationDelivery"("dedupeKey");
CREATE INDEX IF NOT EXISTS "NotificationDelivery_status_nextRetryAt_idx" ON "NotificationDelivery"("status", "nextRetryAt");
CREATE INDEX IF NOT EXISTS "NotificationDelivery_recipient_createdAt_idx" ON "NotificationDelivery"("recipient", "createdAt");

CREATE TABLE IF NOT EXISTS "SystemJobRun" (
  "id" TEXT NOT NULL,
  "jobName" TEXT NOT NULL,
  "triggerSource" TEXT NOT NULL DEFAULT 'CRON',
  "status" TEXT NOT NULL,
  "metricsJson" JSONB,
  "errorMessage" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "SystemJobRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SystemJobRun_jobName_startedAt_idx" ON "SystemJobRun"("jobName", "startedAt");
