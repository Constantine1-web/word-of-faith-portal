-- Switch OTP Verification Authentication & Multi-Channel Alerts to WhatsApp & SMS
-- Strictly additive & idempotent PostgreSQL DDL

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "Phone" TEXT;

CREATE INDEX IF NOT EXISTS "User_Phone_idx" ON "User"("Phone");

ALTER TABLE "VerificationToken"
  ADD COLUMN IF NOT EXISTS "phone" TEXT,
  ADD COLUMN IF NOT EXISTS "channel" TEXT;

CREATE INDEX IF NOT EXISTS "VerificationToken_phone_type_idx" ON "VerificationToken"("phone", "type");
