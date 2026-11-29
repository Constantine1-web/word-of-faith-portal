-- Additive, non-breaking migration codifying PostgreSQL partial unique indexes for CbtAttempt.
-- Prisma schema @@unique directives cannot express WHERE predicates; keeping this SQL checked in
-- guarantees fresh staging and recovery databases enforce the same race-condition locks as production.

CREATE UNIQUE INDEX IF NOT EXISTS "one_active_attempt"
  ON "CbtAttempt" ("studentId")
  WHERE ("status" = 'ACTIVE');

CREATE UNIQUE INDEX IF NOT EXISTS "one_official_exam_attempt"
  ON "CbtAttempt" ("scheduledExamId", "studentId")
  WHERE ("scheduledExamId" IS NOT NULL AND "isRetakeCleared" = false);
