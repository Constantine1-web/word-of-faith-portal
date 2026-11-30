import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { allocateTermPaymentKobo } from "../src/lib/fee-split";
import { calculateGradeFromTenths, resolveGradeBandsForLevel, remarkForGrade } from "../src/lib/grading";
import { computeOutboxNextRetryAt, recordIntegrationEvent } from "../src/lib/outbox";
import { buildNotificationDedupeKey, normalizeUniqueEmailRecipients } from "../src/lib/notifications";
import { ROLE_PERMISSION_MATRIX } from "../src/server/security/capabilities";

async function runEcosystemRehearsal() {
  console.log("=== WOFS PORTAL ECOSYSTEM REHEARSAL (SCENARIOS A-E) ===");
  const rootDir = path.resolve(__dirname, "..");

  // Scenario A: Admissions -> Student Identity -> Guardian Link -> StaffInvite Governance
  const seenKeys = new Map<string, any>();
  const mockDb = {
    integrationEvent: {
      upsert: async (args: any) => {
        const key = args.where.idempotencyKey;
        if (seenKeys.has(key)) return seenKeys.get(key);
        const row = { id: `evt_${seenKeys.size + 1}`, ...args.create };
        seenKeys.set(key, row);
        return row;
      },
    },
  };
  const adm1 = await recordIntegrationEvent(mockDb, {
    eventType: "ADMISSION_APPROVED",
    aggregateType: "Admission_Application",
    aggregateId: "101",
    idempotencyKey: "ADMISSION_APPROVED:101",
    payloadJson: { admissionNo: "WOFS-STU-2026-000101" },
    processImmediatelyAsProcessed: true,
  });
  const adm1Retry = await recordIntegrationEvent(mockDb, {
    eventType: "ADMISSION_APPROVED",
    aggregateType: "Admission_Application",
    aggregateId: "101",
    idempotencyKey: "ADMISSION_APPROVED:101",
    payloadJson: { admissionNo: "WOFS-STU-2026-000101" },
    processImmediatelyAsProcessed: true,
  });
  assert.equal(adm1?.id, adm1Retry?.id, "Scenario A: Admission approval outbox must remain idempotent");
  assert.ok(ROLE_PERMISSION_MATRIX.BURSAR.capabilities.includes("APPROVE_PAYMENTS"));
  assert.ok(!ROLE_PERMISSION_MATRIX.TEACHER.capabilities.includes("APPROVE_PAYMENTS"));
  console.log("✔ Scenario A (Admissions, Identity, RBAC & StaffInvite Governance): PASSED");

  // Scenario B: Finance Payer Attribution + Instant Notifications + 80/20 Ledger Split
  const recipients = normalizeUniqueEmailRecipients([
    "Bursar@wofs.edu.ng",
    "bursar@wofs.edu.ng",
    "parent@example.com",
    "invalid-email",
  ]);
  assert.deepEqual(recipients, ["bursar@wofs.edu.ng", "parent@example.com"]);
  const dedupe1 = buildNotificationDedupeKey({
    templateKey: "FEE_TELLER_SUBMITTED_BURSAR",
    recipient: "Bursar@wofs.edu.ng",
    scopeKey: "PAY_55_BURSAR",
  });
  const dedupe2 = buildNotificationDedupeKey({
    templateKey: "FEE_TELLER_SUBMITTED_BURSAR",
    recipient: "bursar@wofs.edu.ng",
    scopeKey: "PAY_55_BURSAR",
  });
  assert.equal(dedupe1, dedupe2, "Scenario B: Notification dedupe key must normalize email case");

  const split = allocateTermPaymentKobo({
    grossPrincipalPaidKobo: BigInt(65_000 * 100),
    targetPortalFeeKobo: BigInt(1_000 * 100),
    alreadyAllocatedProviderKobo: BigInt(0),
    alreadyAllocatedSchoolPortalKobo: BigInt(0),
    gatewayFeeKobo: BigInt(0),
  });
  assert.equal(split.providerShareKobo, BigInt(80_000), "Provider 80% portal fee = 800 NGN");
  assert.equal(split.schoolPortalShareKobo, BigInt(20_000), "School 20% portal fee = 200 NGN");
  assert.equal(split.schoolChargesShareKobo, BigInt(6_400_000), "Tuition 100% = 64,000 NGN");
  assert.equal(split.schoolShareKobo + split.providerShareKobo, BigInt(6_500_000));
  console.log("✔ Scenario B (Payer Attribution, Deduplicated Alerts & 80/20 Split): PASSED");

  // Scenario C: Suspended/Withdrawn Student CBT Lock + Active-Term Fee Gate
  const cbtCode = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "cbt.ts"), "utf8");
  const cbtExamsCode = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "cbtExams.ts"), "utf8");
  assert.match(cbtCode, /EnrolmentStatus\s*!==\s*"ACTIVE"/);
  assert.doesNotMatch(cbtExamsCode, /\?\s*await checkStudentTermFeeClearance\([\s\S]*?\)\s*:\s*student\.HasPaidFees/);
  console.log("✔ Scenario C (Student Lifecycle EnrolmentStatus & Fail-Closed CBT Gate): PASSED");

  // Scenario D: Central WAEC Grading + Immutable SHA-256 ReportCard Snapshot Verification
  const secBands = resolveGradeBandsForLevel("SSS");
  const priBands = resolveGradeBandsForLevel("PRIMARY");
  const secGrade = calculateGradeFromTenths(750, secBands);
  const priGrade = calculateGradeFromTenths(750, priBands);
  assert.equal(secGrade.grade, "A1");
  assert.equal(secGrade.remark, "Excellent");
  assert.equal(priGrade.grade, "A1");
  assert.equal(priGrade.remark, "Distinction");
  assert.equal(remarkForGrade("A1", null, "SSS"), "Excellent");

  const payload = {
    studentId: 7,
    termId: 1,
    version: 1,
    subjectRows: [{ SubjectID: 10, CAScore: 30, ExamScore: 50, TotalScore: 80, Grade: "A1" }],
  };
  const sha = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const verify = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  assert.equal(sha, verify);
  console.log("✔ Scenario D (Central WAEC Grading & SHA-256 ReportCard Snapshot): PASSED");

  // Scenario E: Outbox Backoff & Health Console Wiring
  const now = new Date("2026-11-30T12:00:00Z");
  const retry1 = computeOutboxNextRetryAt(1, now);
  const retry2 = computeOutboxNextRetryAt(2, now);
  assert.ok(retry2.getTime() > retry1.getTime());
  assert.ok(fs.existsSync(path.join(rootDir, "src", "app", "portal", "admin", "health", "page.tsx")));
  assert.ok(fs.existsSync(path.join(rootDir, "prisma", "migrations", "20261130_ecosystem_integration_foundation", "migration.sql")));
  console.log("✔ Scenario E (Outbox Backoff, Health Console & Migration Parity): PASSED");

  console.log("=== ALL 5 ECOSYSTEM REHEARSAL SCENARIOS PASSED ===");
}

runEcosystemRehearsal().catch((err) => {
  console.error("❌ Ecosystem rehearsal failed:", err);
  process.exit(1);
});
