"use server";

import prisma from "@/lib/db";
import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { fetchQuestions, SUBJECTS } from "@/lib/cbt-api";
import { getAlocKeyDiagnostics } from "@/lib/aloc-api";
import {
  analyzeAttemptWithGemini,
  explainQuestionWithGemini,
  isGeminiConfigured,
} from "@/lib/gemini-cbt";
import {
  requireActiveUser,
  can,
  writeAuditLog,
} from "@/lib/authz";
import { rateLimit } from "@/lib/security";
import { IntegrityEventType, AttemptMode } from "@prisma/client";
import {
  getExamPostSubmitVisibility,
  getPracticePoolBankScope,
  shouldAutoCloseScheduledExam,
} from "@/lib/cbt-exam-policy";
import {
  decryptExamVaultString,
  decryptExamOptionsJson,
  decryptAnswerKeyValue,
} from "@/lib/exam-vault";
import { recordIntegrationEvent } from "@/lib/outbox";

// Decision 10.3: 2 Hard Strikes before terminating attempt & locking for the current Lagos day.
// Commercial Policy: CBT Practice & Mock exams remain free for all registered students;
// CbtPlan / CbtSubscription tables remain dormant unless formally activated in a future term.
const CBT_HARD_STRIKES_BEFORE_LOCK = Number(process.env.CBT_HARD_STRIKES_BEFORE_LOCK || 2);
const DAILY_ATTEMPT_CAP = 5;
// How many questions to pull from the provider when the cached pool is too small (one call).
const POOL_REFILL_SIZE = 40;

const HARD_EVENTS = new Set<IntegrityEventType>([
  "TAB_HIDDEN",
  "WINDOW_BLUR",
  "FULLSCREEN_EXIT",
  "MULTI_SESSION",
]);

/**
 * Returns the current date string (YYYY-MM-DD) in the Africa/Lagos timezone (UTC+1).
 */
export async function getLagosDayKey(date: Date = new Date()): Promise<string> {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Resolves the Student profile for the currently authenticated user.
 * Prevents teachers/staff from silently mutating or locking an arbitrary student's CBT records (HIGH-08).
 */
async function resolveCurrentStudent() {
  const actor = await requireActiveUser();

  let student = await prisma.student.findFirst({
    where: { UserID: actor.UserID },
    include: { Class: true },
  });

  if (
    !student &&
    process.env.NODE_ENV !== "production" &&
    process.env.ALLOW_ADMIN_CBT_SANDBOX === "true" &&
    actor.roles.has("SUPER_ADMIN")
  ) {
    student = await prisma.student.findFirst({
      include: { Class: true },
      orderBy: { StudentID: "asc" },
    });
  }

  if (!student) {
    throw new Error("No student profile is linked to this account.");
  }

  return { actor, student };
}

/**
 * Checks if the student has an active (unlifted) CbtDayLock for today's Lagos date.
 */
async function assertNotDayLocked(studentId: number) {
  const dayKey = await getLagosDayKey();
  const lock = await prisma.cbtDayLock.findUnique({
    where: {
      studentId_dayKey: {
        studentId,
        dayKey,
      },
    },
  });

  if (lock && !lock.liftedAt) {
    return {
      isLocked: true,
      lock,
      dayKey,
    };
  }

  return {
    isLocked: false,
    lock: null,
    dayKey,
  };
}

/**
 *Deterministic Fisher-Yates shuffle seeded by string.
 */
function seededShuffle<T>(items: T[], seedStr: string): T[] {
  const arr = [...items];
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  for (let i = arr.length - 1; i > 0; i--) {
    hash ^= i + 1;
    hash = Math.imul(hash, 16777619);
    const j = Math.abs(hash) % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Section 7.6: Fetches current student CBT status, active attempt, and day-lock status.
 */
export async function getCbtStudentStatus() {
  try {
    const { actor, student } = await resolveCurrentStudent();
    if (student.EnrolmentStatus && student.EnrolmentStatus !== "ACTIVE") {
      return {
        success: false,
        error: `Access Denied: Your school enrolment status is ${student.EnrolmentStatus}. Contact the Registry or Principal.`,
      };
    }
    const { isLocked, lock, dayKey } = await assertNotDayLocked(student.StudentID);

    const activeAttempt = await prisma.cbtAttempt.findFirst({
      where: {
        studentId: student.StudentID,
        status: "ACTIVE",
      },
      orderBy: { startedAt: "desc" },
    });

    // If activeAttempt has expired past grace period, auto-expire it
    if (activeAttempt && new Date() > new Date(activeAttempt.expiresAt.getTime() + 5000)) {
      await submitAttempt(activeAttempt.id);
    }

    const [recentAttemptsRaw, internalSubjectRows] = await Promise.all([
      prisma.cbtAttempt.findMany({
        where: { studentId: student.StudentID },
        include: {
          scheduledExam: {
            select: {
              id: true,
              title: true,
              examType: true,
              revealScoreAfterSubmit: true,
              answersReleased: true,
            },
          },
        },
        orderBy: { startedAt: "desc" },
        take: 25,
      }),
      prisma.cbtQuestion.groupBy({
        by: ["subjectCode"],
        where: {
          provider: "SCHOOL_INTERNAL",
          bankScope: getPracticePoolBankScope(),
          isActive: true,
          answerKey: { isNot: null },
        },
        _count: { id: true },
      }),
    ]);

    const recentAttempts = recentAttemptsRaw.map((att) => {
      const visibility = getExamPostSubmitVisibility(att.mode, att.scheduledExam);
      return {
        ...att,
        scoreTenths: visibility.canSeeScore ? att.scoreTenths : null,
        scoreWithheld: !visibility.canSeeScore,
        answersWithheld: !visibility.canSeeAnswersAndAi,
      };
    });

    return {
      success: true,
      student: {
        studentId: student.StudentID,
        name: student.PreferredName || `${student.FirstName || ""} ${student.LastName || ""}`.trim() || student.AdmissionNo,
        admissionNo: student.AdmissionNo,
        className: student.Class?.ClassName || "General",
      },
      dayKey,
      isLocked,
      lockReason: lock?.reason || null,
      activeAttemptId:
        activeAttempt && new Date() <= new Date(activeAttempt.expiresAt.getTime() + 5000)
          ? activeAttempt.id
          : null,
      activeAttemptMode:
        activeAttempt && new Date() <= new Date(activeAttempt.expiresAt.getTime() + 5000)
          ? activeAttempt.mode
          : null,
      activeAttemptScheduledExamId:
        activeAttempt && new Date() <= new Date(activeAttempt.expiresAt.getTime() + 5000)
          ? activeAttempt.scheduledExamId
          : null,
      activeAttemptSessionToken:
        activeAttempt && new Date() <= new Date(activeAttempt.expiresAt.getTime() + 5000)
          ? activeAttempt.sessionId
          : null,
      recentAttempts,
      schoolInternalSubjects: internalSubjectRows
        .filter((r) => r._count.id > 0)
        .map((r) => ({ subjectCode: r.subjectCode, count: r._count.id })),
      isStaffSupervisor:
        actor.roles.has("TEACHER") ||
        actor.roles.has("FORM_MASTER") ||
        actor.roles.has("PRINCIPAL") ||
        actor.roles.has("SUPER_ADMIN"),
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to load CBT status" };
  }
}

/**
 * Section 7.4 & 7.6: Starts a server-authoritative CBT attempt.
 * Ingests questions into CbtQuestion and isolates the answer key in CbtAnswerKey.
 * Never returns answer keys to the client.
 */
export async function startAttempt(params: {
  subjectCode: string;
  examBody?: string;
  mode?: "PRACTICE" | "MOCK";
  questionCount?: number;
  secondsPerQuestion?: number;
}) {
  try {
    const { actor, student } = await resolveCurrentStudent();
    if (student.EnrolmentStatus && student.EnrolmentStatus !== "ACTIVE") {
      return {
        success: false,
        error: `Access Denied: Your school enrolment status is ${student.EnrolmentStatus}. Contact the Registry or Principal.`,
      };
    }
    const { isLocked, lock, dayKey } = await assertNotDayLocked(student.StudentID);

    if (isLocked) {
      return {
        success: false,
        dayLocked: true,
        error: `CBT access is locked for today (${dayKey}) due to exam integrity violations: ${lock?.reason}. Contact your Subject Teacher or Principal to lift this lock.`,
      };
    }

    const subjectCode = params.subjectCode.toLowerCase().trim();
    const rawExamBody = (params.examBody || "WASSCE").toUpperCase().trim();
    const examBody = rawExamBody === "SCHOOL-INTERNAL" ? "SCHOOL_INTERNAL" : rawExamBody;
    const isSchoolInternalOnly = examBody === "SCHOOL_INTERNAL";
    const mode: AttemptMode = params.mode === "MOCK" ? "MOCK" : "PRACTICE";
    const requestedCount = Math.min(Math.max(5, Number(params.questionCount || 10)), 50);

    // Determine time allocation per question: 60s (1 min) or 90s (1 min 30 sec)
    const quantitativeSubjects = new Set([
      "mathematics",
      "physics",
      "chemistry",
      "accounting",
      "commerce",
      "economics",
      "quantitative",
    ]);
    const defaultSecPerQ = quantitativeSubjects.has(subjectCode) ? 90 : 60;
    const secondsPerQuestion =
      params.secondsPerQuestion === 90
        ? 90
        : params.secondsPerQuestion === 60
        ? 60
        : defaultSecPerQ;

    // If an ACTIVE attempt already exists for this student, auto-submit it so the new session
    // starts cleanly with the student's newly selected subject, mode, question count, and timer.
    const existingActive = await prisma.cbtAttempt.findFirst({
      where: {
        studentId: student.StudentID,
        status: "ACTIVE",
      },
    });

    if (existingActive) {
      if (existingActive.mode === "EXAM") {
        return {
          success: false,
          error:
            "You currently have an active Official Examination in progress. Resume and submit your Official Exam in the Examination Room before starting Practice or Mock mode.",
        };
      }
      await submitAttempt(existingActive.id);
    }

    // Check daily cap (only enforce strict cap on MOCK exams; allow practice sessions freely up to 15/day)
    const todayAttemptCount = await prisma.cbtAttempt.count({
      where: {
        studentId: student.StudentID,
        dayKey,
        ...(mode === "MOCK" ? { mode: "MOCK" } : {}),
      },
    });

    const maxAllowedToday = mode === "MOCK" ? DAILY_ATTEMPT_CAP : 15;
    if (todayAttemptCount >= maxAllowedToday && !actor.roles.has("PRINCIPAL") && !actor.roles.has("TEACHER")) {
      return {
        success: false,
        error: `Daily attempt limit (${maxAllowedToday} attempts per day) reached for ${dayKey}. Please resume tomorrow.`,
      };
    }

    // Deactivate any legacy synthetic prefix clones (e.g. "[WASSCE 2015 · ...]") from earlier cache runs
    await prisma.cbtQuestion
      .updateMany({
        where: {
          subjectCode,
          isActive: true,
          stem: { startsWith: "[" },
        },
        data: { isActive: false },
      })
      .catch(() => {});

    const normalizeStem = (s: string) =>
      (s || "")
        .replace(/^\[.*?\]\s*/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();

    // Load active OPEN_BANK questions only — EXAM_ONLY questions NEVER appear in Practice/Mock sessions.
    const poolRows = await prisma.cbtQuestion.findMany({
      where: {
        subjectCode,
        isActive: true,
        bankScope: getPracticePoolBankScope(),
        ...(isSchoolInternalOnly ? { provider: "SCHOOL_INTERNAL" } : {}),
        NOT: { stem: { startsWith: "[" } },
        answerKey: { isNot: null },
      },
      select: { id: true, stem: true },
      orderBy: { fetchedAt: "desc" },
    });

    // Identify questions this student has already seen in recent attempts
    const recentAttemptItems = await prisma.cbtAttemptQuestion.findMany({
      where: {
        attempt: {
          studentId: student.StudentID,
          subjectCode,
        },
      },
      select: { questionId: true },
      take: 200,
      orderBy: { id: "desc" },
    });
    const recentlySeenSet = new Set(recentAttemptItems.map((i) => i.questionId));

    const stemToIdMap = new Map<string, string>();
    for (const row of poolRows) {
      const key = normalizeStem(row.stem);
      if (key && !stemToIdMap.has(key)) {
        stemToIdMap.set(key, row.id);
      }
    }

    const unseenCachedIds = Array.from(stemToIdMap.values()).filter(
      (id) => !recentlySeenSet.has(id)
    );

    if (isSchoolInternalOnly) {
      if (stemToIdMap.size === 0) {
        return {
          success: false,
          error: `No school-authored CBT questions exist yet for ${subjectCode.toUpperCase()} under School Internal Assessment. Ask a teacher or admin to add questions in the CBT Question Bank.`,
        };
      }
    }

    // Refill from live ALOC Station v1 / Sdash / Verified Bank whenever unseen unique questions are fewer than requestedCount
    let rawFetched: Awaited<ReturnType<typeof fetchQuestions>> = [];
    if (!isSchoolInternalOnly && unseenCachedIds.length < requestedCount) {
      rawFetched = await fetchQuestions(
        subjectCode,
        Math.max(POOL_REFILL_SIZE, requestedCount),
        examBody
      );
    }

    if (stemToIdMap.size === 0 && (!rawFetched || rawFetched.length === 0)) {
      return {
        success: false,
        error: `No verified CBT questions available for ${subjectCode.toUpperCase()} (${examBody}). The question provider could not be reached or has no questions for this subject yet; please tell the administrator.`,
      };
    }

    // Persist newly fetched unique questions into CbtQuestion and isolate answers in CbtAnswerKey
    for (const item of rawFetched) {
      const cleanStemKey = normalizeStem(item.question);
      if (!cleanStemKey || item.question.trim().startsWith("[")) continue;

      const externalId = String(item.id || crypto.createHash("md5").update(cleanStemKey).digest("hex"));
      const optionsArr = Object.entries(item.option || {})
        .filter(([, val]) => Boolean(val))
        .map(([key, text]) => ({
          key: key.toLowerCase(),
          text: String(text),
        }));

      const contentHash = crypto
        .createHash("sha256")
        .update(`${subjectCode}:${cleanStemKey}:${JSON.stringify(optionsArr)}`)
        .digest("hex");

      const upsertedQ = await prisma.cbtQuestion.upsert({
        where: {
          provider_externalId: {
            provider: "SDASH_ALOC",
            externalId: `${subjectCode}-${externalId}`,
          },
        },
        update: {
          stem: item.question,
          optionsJson: optionsArr,
          imageUrl: item.image || null,
          isActive: true,
        },
        create: {
          provider: "SDASH_ALOC",
          externalId: `${subjectCode}-${externalId}`,
          examBody,
          subjectCode,
          examYear: item.examyear ? parseInt(item.examyear, 10) || null : null,
          stem: item.question,
          imageUrl: item.image || null,
          optionsJson: optionsArr,
          contentHash,
          licenseRef: "WOF-CBT-EDU-2026",
          isActive: true,
        },
      });

      await prisma.cbtAnswerKey.upsert({
        where: { questionId: upsertedQ.id },
        update: {
          correctKey: (item.answer || "a").toLowerCase().trim(),
          explanation: item.solution || null,
        },
        create: {
          questionId: upsertedQ.id,
          correctKey: (item.answer || "a").toLowerCase().trim(),
          explanation: item.solution || null,
        },
      });

      if (!stemToIdMap.has(cleanStemKey)) {
        stemToIdMap.set(cleanStemKey, upsertedQ.id);
      }
    }

    const seed = crypto.randomBytes(8).toString("hex");
    const allUniqueIds = Array.from(stemToIdMap.values());
    const freshUnseenIds = allUniqueIds.filter((id) => !recentlySeenSet.has(id));
    const previouslySeenIds = allUniqueIds.filter((id) => recentlySeenSet.has(id));

    // Prioritize unseen unique questions first, then top up with shuffled previously seen unique questions if needed
    const orderedCandidateIds = [
      ...seededShuffle(freshUnseenIds, `${seed}:unseen`),
      ...seededShuffle(previouslySeenIds, `${seed}:seen`),
    ];
    const shuffledIds = orderedCandidateIds.slice(0, requestedCount);

    // Allocate time dynamically according to the number of questions picked (60s or 90s per question)
    const durationSec = shuffledIds.length * secondsPerQuestion;
    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + durationSec * 1000);

    const activeTabToken = `tab:${crypto.randomUUID()}`;
    const attempt = await prisma.$transaction(async (tx) => {
      const createdAttempt = await tx.cbtAttempt.create({
        data: {
          studentId: student.StudentID,
          subjectCode,
          examBody,
          mode,
          status: "ACTIVE",
          seed,
          questionCount: shuffledIds.length,
          durationSec,
          startedAt,
          expiresAt,
          dayKey,
          hardStrikes: 0,
          sessionId: activeTabToken,
        },
      });

      for (let idx = 0; idx < shuffledIds.length; idx++) {
        const qId = shuffledIds[idx];
        const optionKeys = seededShuffle(["a", "b", "c", "d"], `${seed}:${idx}`);
        await tx.cbtAttemptQuestion.create({
          data: {
            attemptId: createdAttempt.id,
            questionId: qId,
            position: idx + 1,
            optionOrder: optionKeys,
          },
        });
      }

      return createdAttempt;
    });

    await writeAuditLog({
      actorId: actor.UserID,
      action: "CBT_ATTEMPT_START",
      entity: "CbtAttempt",
      entityId: attempt.id,
      newValue: {
        studentId: student.StudentID,
        subjectCode,
        examBody,
        mode,
        questionCount: attempt.questionCount,
        secondsPerQuestion,
        durationSec,
        expiresAt: attempt.expiresAt,
      },
    });

    return {
      success: true,
      attemptId: attempt.id,
      sessionToken: attempt.sessionId,
      expiresAt: attempt.expiresAt.toISOString(),
      questionCount: attempt.questionCount,
      durationSec,
      secondsPerQuestion,
      resumed: false,
    };
  } catch (error: any) {
    console.error("startAttempt error:", error);
    return { success: false, error: error.message || "Failed to start CBT attempt" };
  }
}

/**
 * Section 7.4 & 7.6: Returns ONLY question `position` (1-indexed) of an ACTIVE attempt.
 * Never returns CbtAnswerKey or prefetches other questions.
 */
export async function getQuestion(
  attemptId: string,
  position: number,
  sessionToken?: string
) {
  try {
    const { student } = await resolveCurrentStudent();
    const { isLocked, lock, dayKey } = await assertNotDayLocked(student.StudentID);

    if (isLocked) {
      return {
        success: false,
        dayLocked: true,
        error: `CBT access is locked for ${dayKey}: ${lock?.reason}`,
      };
    }

    const attempt = await prisma.cbtAttempt.findUnique({
      where: { id: attemptId },
      include: {
        scheduledExam: {
          select: {
            id: true,
            title: true,
            examType: true,
            strictMode: true,
            maxStrikes: true,
            status: true,
          },
        },
        items: {
          orderBy: { position: "asc" },
          select: {
            position: true,
            selectedKey: true,
          },
        },
      },
    });

    if (!attempt || attempt.studentId !== student.StudentID) {
      return { success: false, error: "Forbidden: Attempt does not belong to current student." };
    }

    if (
      (attempt.mode === "MOCK" || attempt.mode === "EXAM") &&
      attempt.sessionId?.startsWith("tab:") &&
      sessionToken &&
      sessionToken !== attempt.sessionId
    ) {
      await prisma.cbtIntegrityEvent
        .create({
          data: {
            attemptId: attempt.id,
            type: "MULTI_SESSION",
            isHard: true,
            meta: { source: "getQuestion" },
          },
        })
        .catch(() => {});
      return {
        success: false,
        error: "Concurrent exam session detected in another tab or browser.",
      };
    }

    if (attempt.status === "TERMINATED") {
      return {
        success: false,
        terminated: true,
        error: attempt.terminationReason || "Exam attempt was terminated due to integrity policy violation.",
      };
    }

    if (attempt.status !== "ACTIVE") {
      return {
        success: false,
        submitted: true,
        error: "This exam attempt has already been submitted.",
      };
    }

    if (new Date() > new Date(attempt.expiresAt.getTime() + 5000)) {
      await submitAttempt(attempt.id);
      return {
        success: false,
        expired: true,
        error: "Exam time has expired. Your attempt has been automatically submitted.",
      };
    }

    const pos = Math.min(Math.max(1, Number(position)), attempt.questionCount);

    const item = await prisma.cbtAttemptQuestion.findUnique({
      where: {
        attemptId_position: {
          attemptId: attempt.id,
          position: pos,
        },
      },
      include: {
        question: {
          // Strictly select question fields ONLY — never include answerKey
          select: {
            id: true,
            examBody: true,
            subjectCode: true,
            examYear: true,
            stem: true,
            imageUrl: true,
            optionsJson: true,
          },
        },
      },
    });

    if (!item) {
      return { success: false, error: "Question slot not found." };
    }

    const rawOptions = decryptExamOptionsJson(item.question.optionsJson);
    const decryptedStem = decryptExamVaultString(item.question.stem);
    const order = Array.isArray(item.optionOrder) ? (item.optionOrder as string[]) : ["a", "b", "c", "d"];

    const orderedOptions = order
      .map((k) => rawOptions.find((o) => o.key === k))
      .filter((o): o is { key: string; text: string } => Boolean(o));

    const effectiveMaxStrikes =
      attempt.mode === "EXAM" && attempt.scheduledExam
        ? Math.max(1, Math.min(3, attempt.scheduledExam.maxStrikes))
        : CBT_HARD_STRIKES_BEFORE_LOCK;
    const isStrictMonitoring =
      attempt.mode === "MOCK" ||
      (attempt.mode === "EXAM" && (attempt.scheduledExam?.strictMode ?? true));

    return {
      success: true,
      attempt: {
        id: attempt.id,
        subjectCode: attempt.subjectCode,
        examBody: attempt.examBody,
        mode: attempt.mode,
        examTitle: attempt.scheduledExam?.title || null,
        examType: attempt.scheduledExam?.examType || null,
        isOfficialExam: attempt.mode === "EXAM",
        strictMode: isStrictMonitoring,
        questionCount: attempt.questionCount,
        durationSec: attempt.durationSec,
        expiresAt: attempt.expiresAt.toISOString(),
        hardStrikes: attempt.hardStrikes,
        maxStrikes: effectiveMaxStrikes,
        answeredMap: attempt.items.reduce(
          (acc, cur) => {
            acc[cur.position] = Boolean(cur.selectedKey);
            return acc;
          },
          {} as Record<number, boolean>
        ),
      },
      watermark: {
        studentName:
          student.PreferredName ||
          `${student.FirstName || ""} ${student.LastName || ""}`.trim() ||
          student.AdmissionNo,
        admissionNo: student.AdmissionNo,
        attemptId: attempt.id.slice(-8).toUpperCase(),
        timestamp: new Date().toISOString(),
      },
      question: {
        position: item.position,
        stem: decryptedStem,
        imageUrl: item.question.imageUrl,
        examBody: item.question.examBody,
        examYear: item.question.examYear,
        options: orderedOptions.length > 0 ? orderedOptions : rawOptions,
        selectedKey: item.selectedKey,
      },
    };
  } catch (error: any) {
    console.error("getQuestion error:", error);
    return { success: false, error: error.message || "Failed to load question" };
  }
}

/**
 * Section 7.6: Saves a student's answer for a single question position.
 * Accepts answers until expiresAt + 5 seconds grace window.
 */
export async function saveAnswer(params: {
  attemptId: string;
  position: number;
  selectedKey: string;
  timeSpentMs?: number;
  sessionToken?: string;
}) {
  try {
    const { student } = await resolveCurrentStudent();
    const { isLocked } = await assertNotDayLocked(student.StudentID);
    if (isLocked) {
      return { success: false, dayLocked: true, error: "CBT access is locked for today." };
    }

    const attempt = await prisma.cbtAttempt.findUnique({
      where: { id: params.attemptId },
    });

    if (!attempt || attempt.studentId !== student.StudentID || attempt.status !== "ACTIVE") {
      return { success: false, error: "Attempt is no longer active." };
    }

    if (
      (attempt.mode === "MOCK" || attempt.mode === "EXAM") &&
      attempt.sessionId?.startsWith("tab:") &&
      params.sessionToken &&
      params.sessionToken !== attempt.sessionId
    ) {
      await prisma.cbtIntegrityEvent
        .create({
          data: {
            attemptId: attempt.id,
            type: "MULTI_SESSION",
            isHard: true,
            meta: { source: "saveAnswer", position: params.position },
          },
        })
        .catch(() => {});
      return {
        success: false,
        error: "Concurrent exam session detected in another tab or browser.",
      };
    }

    // 5-second grace period on network transit
    if (new Date() > new Date(attempt.expiresAt.getTime() + 5000)) {
      await submitAttempt(attempt.id);
      return { success: false, expired: true, error: "Exam timer expired." };
    }

    const cleanKey = params.selectedKey.toLowerCase().trim();
    if (!["a", "b", "c", "d", "e"].includes(cleanKey)) {
      return { success: false, error: "Invalid option key." };
    }

    await prisma.cbtAttemptQuestion.update({
      where: {
        attemptId_position: {
          attemptId: attempt.id,
          position: Number(params.position),
        },
      },
      data: {
        selectedKey: cleanKey,
        answeredAt: new Date(),
        timeSpentMs: params.timeSpentMs ? Math.max(0, Math.round(params.timeSpentMs)) : undefined,
      },
    });

    // Log SOFT FAST_ANSWER signal if answered in under 1.2 seconds
    if (typeof params.timeSpentMs === "number" && params.timeSpentMs > 0 && params.timeSpentMs < 1200) {
      await prisma.cbtIntegrityEvent.create({
        data: {
          attemptId: attempt.id,
          type: "FAST_ANSWER",
          isHard: false,
          meta: { position: params.position, timeSpentMs: params.timeSpentMs },
        },
      });
    }

    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to save answer" };
  }
}

/**
 * Flushes a batch of client-queued answers accumulated during a brief network drop.
 */
export async function saveAnswerBatch(params: {
  attemptId: string;
  sessionToken?: string;
  answers: Array<{
    position: number;
    selectedKey: string;
    timeSpentMs?: number;
  }>;
}) {
  try {
    const { student } = await resolveCurrentStudent();
    const { isLocked } = await assertNotDayLocked(student.StudentID);
    if (isLocked) {
      return { success: false, dayLocked: true, error: "CBT access is locked for today." };
    }

    const attempt = await prisma.cbtAttempt.findUnique({
      where: { id: params.attemptId },
    });
    if (!attempt || attempt.studentId !== student.StudentID || attempt.status !== "ACTIVE") {
      return { success: false, error: "Attempt is no longer active." };
    }

    if (
      (attempt.mode === "MOCK" || attempt.mode === "EXAM") &&
      attempt.sessionId?.startsWith("tab:") &&
      params.sessionToken &&
      params.sessionToken !== attempt.sessionId
    ) {
      return {
        success: false,
        error: "Concurrent exam session detected in another tab or browser.",
      };
    }

    if (new Date() > new Date(attempt.expiresAt.getTime() + 5000)) {
      await submitAttempt(attempt.id);
      return { success: false, expired: true, error: "Exam timer expired." };
    }

    const validAnswers = (params.answers || [])
      .filter(
        (a) =>
          Number.isInteger(Number(a.position)) &&
          Number(a.position) >= 1 &&
          Number(a.position) <= attempt.questionCount &&
          ["a", "b", "c", "d", "e"].includes(String(a.selectedKey || "").toLowerCase().trim())
      )
      .slice(0, 100);

    if (validAnswers.length === 0) {
      return { success: true, syncedCount: 0 };
    }

    await prisma.$transaction(async (tx) => {
      for (const ans of validAnswers) {
        await tx.cbtAttemptQuestion.update({
          where: {
            attemptId_position: {
              attemptId: attempt.id,
              position: Number(ans.position),
            },
          },
          data: {
            selectedKey: ans.selectedKey.toLowerCase().trim(),
            answeredAt: new Date(),
            ...(typeof ans.timeSpentMs === "number"
              ? { timeSpentMs: Math.max(0, Math.round(ans.timeSpentMs)) }
              : {}),
          },
        });
      }
    });

    return { success: true, syncedCount: validAnswers.length };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to sync queued answers." };
  }
}

/**
 * Section 7.3 & 7.6: Server-authoritative Heartbeat & Integrity Event Processor.
 * Implements the 2-Strike policy:
 * - Strike 1: 10-second full-screen warning banner
 * - Strike 2: Immediate attempt termination + CbtDayLock for current Africa/Lagos day
 */
export async function reportIntegrityEvent(params: {
  attemptId: string;
  type: IntegrityEventType;
  durationMs?: number;
  meta?: Record<string, unknown>;
}) {
  try {
    const { actor, student } = await resolveCurrentStudent();
    const attempt = await prisma.cbtAttempt.findUnique({
      where: { id: params.attemptId },
      include: {
        scheduledExam: {
          select: {
            strictMode: true,
            maxStrikes: true,
          },
        },
      },
    });

    if (!attempt || attempt.studentId !== student.StudentID || attempt.status !== "ACTIVE") {
      return { success: false, status: attempt?.status || "INACTIVE" };
    }

    const effectiveMaxStrikes =
      attempt.mode === "EXAM" && attempt.scheduledExam
        ? Math.max(1, Math.min(3, attempt.scheduledExam.maxStrikes))
        : CBT_HARD_STRIKES_BEFORE_LOCK;

    const isStrictEnforced =
      attempt.mode === "MOCK" ||
      (attempt.mode === "EXAM" && (attempt.scheduledExam?.strictMode ?? true));

    // Strict CBT strike policy applies to Supervised Mock (MOCK) and Official Exam Strict Mode (EXAM when strictMode enabled).
    // Self-paced Practice Mode (PRACTICE) never penalizes, warns, terminates, or day-locks students.
    if (!isStrictEnforced) {
      await prisma.cbtAttempt.update({
        where: { id: attempt.id },
        data: { lastHeartbeatAt: new Date() },
      });
      return {
        success: true,
        status: "ACTIVE",
        hardStrikes: 0,
        maxStrikes: effectiveMaxStrikes,
      };
    }

    // Ignore tab/blur durations shorter than 3 seconds per Section 7.3
    const isHardCandidate = HARD_EVENTS.has(params.type);
    const qualifiesAsHard =
      isHardCandidate &&
      (params.type === "FULLSCREEN_EXIT" ||
        params.type === "MULTI_SESSION" ||
        (params.durationMs ?? 3500) >= 3000);

    await prisma.cbtIntegrityEvent.create({
      data: {
        attemptId: attempt.id,
        type: params.type,
        isHard: qualifiesAsHard,
        clientAt: new Date(),
        meta: params.meta ? JSON.parse(JSON.stringify(params.meta)) : undefined,
      },
    });

    if (!qualifiesAsHard) {
      await prisma.cbtAttempt.update({
        where: { id: attempt.id },
        data: { lastHeartbeatAt: new Date() },
      });
      return {
        success: true,
        status: "ACTIVE",
        hardStrikes: attempt.hardStrikes,
        maxStrikes: effectiveMaxStrikes,
      };
    }

    const nextStrikes = attempt.hardStrikes + 1;
    const shouldTerminate = nextStrikes >= effectiveMaxStrikes;

    if (shouldTerminate) {
      const reason = `Terminated after ${nextStrikes}/${effectiveMaxStrikes} hard integrity violations (last event: ${params.type}).`;

      await prisma.$transaction(async (tx) => {
        await tx.cbtAttempt.update({
          where: { id: attempt.id },
          data: {
            hardStrikes: nextStrikes,
            status: "TERMINATED",
            terminationReason: reason,
            submittedAt: new Date(),
          },
        });

        await tx.cbtDayLock.upsert({
          where: {
            studentId_dayKey: {
              studentId: student.StudentID,
              dayKey: attempt.dayKey,
            },
          },
          update: {
            attemptId: attempt.id,
            reason,
            liftedAt: null,
            liftedById: null,
            liftReason: null,
          },
          create: {
            studentId: student.StudentID,
            dayKey: attempt.dayKey,
            attemptId: attempt.id,
            reason,
          },
        });

        await writeAuditLog({
          tx,
          actorId: actor.UserID,
          action: "CBT_ATTEMPT_TERMINATED_AND_DAY_LOCKED",
          entity: "CbtAttempt",
          entityId: attempt.id,
          reason,
          newValue: {
            studentId: student.StudentID,
            dayKey: attempt.dayKey,
            hardStrikes: nextStrikes,
            event: params.type,
          },
        });
      });

      return {
        success: true,
        status: "TERMINATED",
        dayLocked: true,
        hardStrikes: nextStrikes,
        maxStrikes: effectiveMaxStrikes,
        message: reason,
      };
    }

    // Strike 1 Warning
    await prisma.cbtAttempt.update({
      where: { id: attempt.id },
      data: {
        hardStrikes: nextStrikes,
        lastHeartbeatAt: new Date(),
      },
    });

    return {
      success: true,
      status: "WARNING",
      hardStrikes: nextStrikes,
      maxStrikes: effectiveMaxStrikes,
      message: `STRIKE ${nextStrikes} OF ${effectiveMaxStrikes}: Focus loss or fullscreen exit detected (${params.type}). Return to the exam immediately—one more violation will terminate your attempt and lock your CBT access for today.`,
    };
  } catch (error: any) {
    console.error("reportIntegrityEvent error:", error);
    return { success: false, error: error.message };
  }
}

export async function sendAttemptHeartbeat(attemptId: string) {
  try {
    const { student } = await resolveCurrentStudent();
    const attempt = await prisma.cbtAttempt.findUnique({ where: { id: attemptId } });
    if (!attempt || attempt.studentId !== student.StudentID || attempt.status !== "ACTIVE") {
      return { success: false, status: attempt?.status || "INACTIVE" };
    }

    const now = new Date();
    if (now > new Date(attempt.expiresAt.getTime() + 5000)) {
      await submitAttempt(attempt.id);
      return { success: true, status: "EXPIRED" };
    }

    // If gap since lastHeartbeatAt > 45s without a client HARD event, log as DISCONNECT (Section 7.3)
    if (attempt.lastHeartbeatAt && now.getTime() - attempt.lastHeartbeatAt.getTime() > 45000) {
      await prisma.cbtIntegrityEvent.create({
        data: {
          attemptId: attempt.id,
          type: "DISCONNECT",
          isHard: false,
          meta: { gapMs: now.getTime() - attempt.lastHeartbeatAt.getTime() },
        },
      });
    }

    await prisma.cbtAttempt.update({
      where: { id: attempt.id },
      data: { lastHeartbeatAt: now },
    });

    return {
      success: true,
      status: "ACTIVE",
      serverTime: now.toISOString(),
      expiresAt: attempt.expiresAt.toISOString(),
      hardStrikes: attempt.hardStrikes,
    };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

/**
 * Section 7.4 & 7.6: Grades an attempt inside a single transaction by joining CbtAnswerKey ONLY at submission.
 */
export async function submitAttempt(attemptId: string) {
  try {
    const { actor, student } = await resolveCurrentStudent();

    const attempt = await prisma.cbtAttempt.findUnique({
      where: { id: attemptId },
      include: {
        scheduledExam: {
          select: {
            id: true,
            title: true,
            examType: true,
            revealScoreAfterSubmit: true,
            answersReleased: true,
          },
        },
        items: {
          orderBy: { position: "asc" },
          include: {
            question: {
              include: {
                answerKey: true,
              },
            },
          },
        },
      },
    });

    if (!attempt || attempt.studentId !== student.StudentID) {
      return { success: false, error: "Attempt not found." };
    }

    if (attempt.status === "TERMINATED") {
      return {
        success: false,
        terminated: true,
        error: attempt.terminationReason || "Attempt was terminated due to integrity violations.",
      };
    }

    let correctCount = 0;
    const reviewItems: {
      position: number;
      stem: string;
      imageUrl: string | null;
      options: { key: string; text: string }[];
      selectedKey: string | null;
      correctKey: string;
      isCorrect: boolean;
      explanation: string | null;
    }[] = [];

    await prisma.$transaction(async (tx) => {
      for (const item of attempt.items) {
        const correctKey = decryptAnswerKeyValue(item.question.answerKey?.correctKey);
        const isCorrect = Boolean(
          correctKey && item.selectedKey && item.selectedKey.toLowerCase().trim() === correctKey
        );
        if (isCorrect) correctCount++;

        if (attempt.status === "ACTIVE") {
          await tx.cbtAttemptQuestion.update({
            where: { id: item.id },
            data: { isCorrect },
          });
        }

        const rawOptions = decryptExamOptionsJson(item.question.optionsJson);
        const decExplanation = decryptExamVaultString(item.question.answerKey?.explanation);

        reviewItems.push({
          position: item.position,
          stem: decryptExamVaultString(item.question.stem),
          imageUrl: item.question.imageUrl,
          options: rawOptions,
          selectedKey: item.selectedKey,
          correctKey,
          isCorrect,
          explanation: decExplanation || null,
        });
      }

      const percentageTenths =
        attempt.questionCount > 0 ? Math.trunc((correctCount / attempt.questionCount) * 1000) : 0;

      if (attempt.status === "ACTIVE") {
        const finalized = await tx.cbtAttempt.updateMany({
          where: { id: attempt.id, status: "ACTIVE" },
          data: {
            status: "SUBMITTED",
            submittedAt: new Date(),
            scoreTenths: percentageTenths,
          },
        });

        if (finalized.count === 1) {
          await writeAuditLog({
            tx,
            actorId: actor.UserID,
            action: "CBT_ATTEMPT_SUBMITTED",
            entity: "CbtAttempt",
            entityId: attempt.id,
            newValue: {
              studentId: student.StudentID,
              correctCount,
              questionCount: attempt.questionCount,
              scoreTenths: percentageTenths,
            },
          });

          await recordIntegrationEvent(tx, {
            eventType: "EXAM_ATTEMPT_COMPLETED",
            aggregateType: "CbtAttempt",
            aggregateId: attempt.id,
            idempotencyKey: `EXAM_ATTEMPT_COMPLETED:${attempt.id}`,
            actorUserId: actor.UserID,
            processImmediatelyAsProcessed: true,
            payloadJson: {
              attemptId: attempt.id,
              studentId: student.StudentID,
              subjectCode: attempt.subjectCode,
              scheduledExamId: attempt.scheduledExamId,
              correctCount,
              questionCount: attempt.questionCount,
              scoreTenths: percentageTenths,
              outcome: "SUBMITTED",
            },
          });
        }
      }
    });

    const visibility = getExamPostSubmitVisibility(attempt.mode, attempt.scheduledExam);

    return {
      success: true,
      summary: {
        attemptId: attempt.id,
        subjectCode: attempt.subjectCode,
        examBody: attempt.examBody,
        mode: attempt.mode,
        examTitle: attempt.scheduledExam?.title || null,
        correctCount: visibility.canSeeScore ? correctCount : null,
        questionCount: attempt.questionCount,
        percentage: visibility.canSeeScore
          ? attempt.questionCount > 0
            ? Math.trunc((correctCount / attempt.questionCount) * 100)
            : 0
          : null,
        hardStrikes: attempt.hardStrikes,
        scoreWithheld: !visibility.canSeeScore,
        answersWithheld: !visibility.canSeeAnswersAndAi,
      },
      reviewItems: visibility.canSeeAnswersAndAi ? reviewItems : [],
    };
  } catch (error: any) {
    console.error("submitAttempt error:", error);
    return { success: false, error: error.message || "Failed to submit attempt" };
  }
}

/**
 * Fetches full question-by-question review and explanation data for a completed CBT attempt.
 * Strictly prohibits viewing ACTIVE attempts so answer keys remain isolated until submission.
 */
export async function getCompletedAttemptReview(attemptId: string) {
  try {
    const { student } = await resolveCurrentStudent();
    const attempt = await prisma.cbtAttempt.findUnique({
      where: { id: attemptId },
      include: {
        scheduledExam: {
          select: {
            id: true,
            title: true,
            examType: true,
            revealScoreAfterSubmit: true,
            answersReleased: true,
          },
        },
        items: {
          orderBy: { position: "asc" },
          include: {
            question: {
              include: {
                answerKey: true,
              },
            },
          },
        },
      },
    });

    if (!attempt || attempt.studentId !== student.StudentID) {
      return { success: false, error: "Attempt not found." };
    }

    if (attempt.status === "ACTIVE") {
      return {
        success: false,
        error: "Cannot review answer keys while an attempt is still active.",
      };
    }

    const visibility = getExamPostSubmitVisibility(attempt.mode, attempt.scheduledExam);

    let correctCount = 0;
    const reviewItems = attempt.items.map((item) => {
      const correctKey = decryptAnswerKeyValue(item.question.answerKey?.correctKey);
      const isCorrect = Boolean(item.selectedKey && item.selectedKey.toLowerCase() === correctKey);
      if (isCorrect) correctCount++;

      const rawOptions = decryptExamOptionsJson(item.question.optionsJson);
      const decExp = decryptExamVaultString(item.question.answerKey?.explanation);

      return {
        position: item.position,
        stem: decryptExamVaultString(item.question.stem),
        imageUrl: item.question.imageUrl,
        options: rawOptions,
        selectedKey: item.selectedKey,
        correctKey,
        isCorrect,
        explanation: decExp || null,
      };
    });

    const durationSpentSec = attempt.submittedAt
      ? Math.max(1, Math.round((attempt.submittedAt.getTime() - attempt.startedAt.getTime()) / 1000))
      : attempt.durationSec;

    return {
      success: true,
      summary: {
        attemptId: attempt.id,
        subjectCode: attempt.subjectCode,
        examBody: attempt.examBody,
        mode: attempt.mode,
        examTitle: attempt.scheduledExam?.title || null,
        status: attempt.status,
        correctCount: visibility.canSeeScore ? correctCount : null,
        questionCount: attempt.questionCount,
        percentage: visibility.canSeeScore
          ? attempt.questionCount > 0
            ? Math.trunc((correctCount / attempt.questionCount) * 100)
            : 0
          : null,
        hardStrikes: attempt.hardStrikes,
        scoreWithheld: !visibility.canSeeScore,
        answersWithheld: !visibility.canSeeAnswersAndAi,
        startedAt: attempt.startedAt.toISOString(),
        submittedAt: attempt.submittedAt ? attempt.submittedAt.toISOString() : null,
        durationSpentSec,
        durationAllocatedSec: attempt.durationSec,
      },
      reviewItems: visibility.canSeeAnswersAndAi ? reviewItems : [],
    };
  } catch (error: any) {
    console.error("getCompletedAttemptReview error:", error);
    return { success: false, error: error.message || "Failed to load attempt review" };
  }
}

/**
 * Generates an AI-powered diagnostic review of the student's completed CBT session,
 * breaking down performance into strengths, missed topics, and study recommendations.
 */
export async function getAttemptAiAnalysis(attemptId: string) {
  try {
    const { student } = await resolveCurrentStudent();
    const attempt = await prisma.cbtAttempt.findUnique({
      where: { id: attemptId },
      include: {
        scheduledExam: {
          select: {
            answersReleased: true,
          },
        },
        items: {
          orderBy: { position: "asc" },
          include: {
            question: {
              include: { answerKey: true },
            },
          },
        },
      },
    });

    if (!attempt || attempt.studentId !== student.StudentID) {
      return { success: false, error: "Attempt not found." };
    }

    if (attempt.status === "ACTIVE") {
      return { success: false, error: "AI analysis is only available after exam submission." };
    }

    if (!getExamPostSubmitVisibility(attempt.mode, attempt.scheduledExam).canSeeAnswersAndAi) {
      return {
        success: false,
        error: "Official solutions and AI breakdown are withheld until your Examiner releases exam review.",
      };
    }

    const wrongItems = attempt.items.filter((it) => !it.isCorrect);
    const wrongQuestions = wrongItems.map((it) => {
      const opts = decryptExamOptionsJson(it.question.optionsJson);
      const corrKey = decryptAnswerKeyValue(it.question.answerKey?.correctKey);
      const selOpt = opts.find((o) => o.key === it.selectedKey);
      const corrOpt = opts.find((o) => o.key === corrKey);
      return {
        position: it.position,
        stem: decryptExamVaultString(it.question.stem),
        selectedAnswerText: selOpt?.text,
        correctAnswerText: corrOpt?.text,
      };
    });

    const correctCount = attempt.items.filter((it) => it.isCorrect).length;
    const analysis = await analyzeAttemptWithGemini({
      attemptId: attempt.id,
      subjectCode: attempt.subjectCode,
      examBody: attempt.examBody,
      studentName: undefined,
      score: correctCount,
      total: attempt.questionCount,
      wrongQuestions,
    });

    return {
      success: true,
      analysis,
    };
  } catch (error: any) {
    console.error("getAttemptAiAnalysis error:", error);
    return { success: false, error: error.message || "Failed to analyze attempt" };
  }
}

/**
 * On-demand AI explanation generator for individual questions in the CBT review.
 * Security (HIGH-07): Blocked while the student has an ACTIVE CBT attempt in progress,
 * and rate-limited per user to prevent Gemini quota abuse.
 */
export async function getQuestionAiExplanation(params: {
  questionId?: string;
  attemptId?: string;
  stem: string;
  options: { key: string; text: string }[];
  correctKey: string;
  selectedKey?: string | null;
  subjectCode: string;
  examBody: string;
}) {
  try {
    const actor = await requireActiveUser();

    const rl = await rateLimit(`cbt_ai_explain:${actor.UserID}`, 15, 300);
    if (!rl.success) {
      return {
        success: false,
        error: "AI explanation rate limit reached. Please wait a few minutes before requesting more explanations.",
      };
    }

    const student = await prisma.student.findFirst({
      where: { UserID: actor.UserID },
      select: { StudentID: true },
    });

    if (student) {
      const activeAttempt = await prisma.cbtAttempt.findFirst({
        where: {
          studentId: student.StudentID,
          status: "ACTIVE",
        },
        select: { id: true },
      });

      if (activeAttempt) {
        return {
          success: false,
          error: "AI explanations are disabled while you have an active CBT exam in progress.",
        };
      }

      if (params.attemptId) {
        const targetAttempt = await prisma.cbtAttempt.findUnique({
          where: { id: params.attemptId },
          include: { scheduledExam: { select: { answersReleased: true } } },
        });
        if (
          !targetAttempt ||
          targetAttempt.studentId !== student.StudentID ||
          !getExamPostSubmitVisibility(targetAttempt.mode, targetAttempt.scheduledExam).canSeeAnswersAndAi
        ) {
          return {
            success: false,
            error: "AI explanations are withheld until the Examiner releases solutions for this exam.",
          };
        }
      }

      if (params.questionId) {
        const completedAttempt = await prisma.cbtAttempt.findFirst({
          where: {
            studentId: student.StudentID,
            status: { in: ["SUBMITTED", "EXPIRED"] },
            items: { some: { questionId: String(params.questionId) } },
          },
          include: {
            scheduledExam: { select: { answersReleased: true } },
          },
        });

        if (!completedAttempt) {
          return {
            success: false,
            error: "AI explanations are only available for questions in your completed CBT attempts.",
          };
        }

        if (!getExamPostSubmitVisibility(completedAttempt.mode, completedAttempt.scheduledExam).canSeeAnswersAndAi) {
          return {
            success: false,
            error: "AI explanations are withheld until the Examiner releases solutions for this exam.",
          };
        }
      }
    }

    const explanation = await explainQuestionWithGemini(params);
    return { success: true, explanation };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to generate explanation" };
  }
}

// ==========================================
// ADMIN / TEACHER: CBT INTEGRITY & DAY-LOCK MANAGEMENT (Section 7.3 & 7.6)
// ==========================================

export async function getCbtIntegrityDashboard() {
  try {
    const actor = await requireActiveUser();
    if (!can(actor, "cbt:lift_lock") && !actor.roles.has("SUPER_ADMIN")) {
      return { success: false, error: "Forbidden: Staff privileges required." };
    }

    const activeLocks = await prisma.cbtDayLock.findMany({
      include: {
        student: {
          include: { Class: true },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 30,
    });

    const recentEvents = await prisma.cbtIntegrityEvent.findMany({
      include: {
        attempt: {
          include: {
            student: {
              include: { Class: true },
            },
          },
        },
      },
      orderBy: { serverAt: "desc" },
      take: 40,
    });

    return {
      success: true,
      activeLocks,
      recentEvents,
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to fetch CBT integrity logs" };
  }
}

export async function liftCbtDayLock(lockId: string, reason: string) {
  try {
    const actor = await requireActiveUser();
    if (!can(actor, "cbt:lift_lock")) {
      return {
        success: false,
        error: "Forbidden: Only a Subject Teacher, Class Teacher, or the Principal may lift a CBT Day Lock.",
      };
    }

    if (!reason || reason.trim().length < 5) {
      return {
        success: false,
        error: "A written reason (minimum 5 characters) is mandatory to lift a CBT Day Lock.",
      };
    }

    const updated = await prisma.cbtDayLock.update({
      where: { id: lockId },
      data: {
        liftedById: actor.UserID,
        liftedAt: new Date(),
        liftReason: reason.trim(),
      },
    });

    await writeAuditLog({
      actorId: actor.UserID,
      actorRoles: Array.from(actor.roles).join(","),
      action: "CBT_DAY_LOCK_LIFTED",
      entity: "CbtDayLock",
      entityId: updated.id,
      reason: reason.trim(),
      newValue: {
        studentId: updated.studentId,
        dayKey: updated.dayKey,
        liftedById: actor.UserID,
      },
    });

    revalidatePath("/portal/cbt");
    revalidatePath("/portal/teacher");
    revalidatePath("/portal/admin");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to lift CBT day lock" };
  }
}

/**
 * Automated Cron / Worker Reaper:
 * Scans for orphaned ACTIVE CBT attempts whose timer has expired (expiresAt < now).
 * Computes scores based on answers recorded so far, sets status to 'EXPIRED',
 * and records an audit log entry for forensic accountability.
 */
export async function reapExpiredCbtAttempts(limit = 50) {
  try {
    const now = new Date();
    // Allow a 15-second grace window past expiresAt for network latency before reaping
    const threshold = new Date(now.getTime() - 15000);

    const expiredAttempts = await prisma.cbtAttempt.findMany({
      where: {
        status: "ACTIVE",
        expiresAt: { lt: threshold },
      },
      include: {
        items: {
          orderBy: { position: "asc" },
          include: {
            question: {
              include: {
                answerKey: true,
              },
            },
          },
        },
      },
      take: limit,
    });

    if (expiredAttempts.length === 0) {
      return { success: true, reapedCount: 0, attemptIds: [] };
    }

    const reapedIds: string[] = [];

    for (const attempt of expiredAttempts) {
      let correctCount = 0;

      const didReap = await prisma.$transaction(async (tx) => {
        for (const item of attempt.items) {
          const correctKey = decryptAnswerKeyValue(item.question.answerKey?.correctKey);
          const isCorrect = Boolean(
            correctKey && item.selectedKey && item.selectedKey.toLowerCase().trim() === correctKey
          );
          if (isCorrect) correctCount++;

          await tx.cbtAttemptQuestion.update({
            where: { id: item.id },
            data: { isCorrect },
          });
        }

        const percentageTenths =
          attempt.questionCount > 0 ? Math.trunc((correctCount / attempt.questionCount) * 1000) : 0;

        const claimed = await tx.cbtAttempt.updateMany({
          where: { id: attempt.id, status: "ACTIVE" },
          data: {
            status: "EXPIRED",
            submittedAt: now,
            scoreTenths: percentageTenths,
            terminationReason: "Exam timer expired (automatically finalized by CBT Reaper)",
          },
        });

        if (claimed.count === 0) {
          return false;
        }

        await writeAuditLog({
          tx,
          action: "CBT_ATTEMPT_REAPED_EXPIRED",
          entity: "CbtAttempt",
          entityId: attempt.id,
          reason: "Automated session finalization upon timer expiration",
          newValue: {
            studentId: attempt.studentId,
            correctCount,
            questionCount: attempt.questionCount,
            scoreTenths: percentageTenths,
            reapedAt: now.toISOString(),
          },
        });

        await recordIntegrationEvent(tx, {
          eventType: "EXAM_ATTEMPT_COMPLETED",
          aggregateType: "CbtAttempt",
          aggregateId: attempt.id,
          idempotencyKey: `EXAM_ATTEMPT_COMPLETED:${attempt.id}`,
          processImmediatelyAsProcessed: true,
          payloadJson: {
            attemptId: attempt.id,
            studentId: attempt.studentId,
            subjectCode: attempt.subjectCode,
            scheduledExamId: attempt.scheduledExamId,
            correctCount,
            questionCount: attempt.questionCount,
            scoreTenths: percentageTenths,
            outcome: "REAPED_EXPIRED",
          },
        });

        return true;
      });

      if (didReap) {
        reapedIds.push(attempt.id);
      }
    }

    return {
      success: true,
      reapedCount: reapedIds.length,
      attemptIds: reapedIds,
    };
  } catch (error: any) {
    console.error("reapExpiredCbtAttempts error:", error);
    return { success: false, reapedCount: 0, error: error.message || "Failed to reap expired attempts" };
  }
}

/**
 * Automated Cron / Worker Exam Window Closer:
 * Transitions LIVE or SCHEDULED CbtScheduledExam windows past `endsAt` (with 15s grace)
 * to CLOSED, deactivates lingering room codes, and logs an AuditLog entry.
 */
export async function closeEndedScheduledExams(limit = 50) {
  try {
    const now = new Date();
    const threshold = new Date(now.getTime() - 15_000);

    const candidates = await prisma.cbtScheduledExam.findMany({
      where: {
        status: { in: ["LIVE", "SCHEDULED"] },
        endsAt: { lt: threshold },
      },
      select: {
        id: true,
        title: true,
        status: true,
        endsAt: true,
        classId: true,
        subjectId: true,
      },
      take: limit,
    });

    const closedExamIds: string[] = [];

    for (const exam of candidates) {
      if (!shouldAutoCloseScheduledExam(exam, now, 15_000)) continue;

      const didClose = await prisma.$transaction(async (tx) => {
        const claimed = await tx.cbtScheduledExam.updateMany({
          where: {
            id: exam.id,
            status: { in: ["LIVE", "SCHEDULED"] },
          },
          data: {
            status: "CLOSED",
            accessCodeHash: null,
          },
        });

        if (claimed.count === 0) return false;

        const deactivatedCodes = await tx.cbtExamRoomCode.updateMany({
          where: { scheduledExamId: exam.id, isActive: true },
          data: {
            isActive: false,
            revokedAt: now,
            revokeReason: "Examination window ended (auto-closed by CBT Reaper)",
          },
        });

        await writeAuditLog({
          tx,
          action: "CBT_EXAM_AUTO_CLOSED",
          entity: "CbtScheduledExam",
          entityId: exam.id,
          reason: "Scheduled examination window ended",
          newValue: {
            title: exam.title,
            previousStatus: exam.status,
            endsAt: exam.endsAt ? exam.endsAt.toISOString() : null,
            closedAt: now.toISOString(),
            roomCodesDeactivated: deactivatedCodes.count,
            classId: exam.classId,
            subjectId: exam.subjectId,
          },
        });

        return true;
      });

      if (didClose) {
        closedExamIds.push(exam.id);
      }
    }

    return {
      success: true,
      autoClosedExamsCount: closedExamIds.length,
      closedExamIds,
    };
  } catch (error: unknown) {
    console.error("closeEndedScheduledExams error:", error);
    return {
      success: false,
      autoClosedExamsCount: 0,
      closedExamIds: [],
      error: error instanceof Error ? error.message : "Failed to auto-close ended scheduled exams.",
    };
  }
}

/**
 * Returns CBT ALOC & Secondary Provider Key Diagnostics and Internal Question Pool counts per subject.
 */
export async function getCbtProviderDiagnostics() {
  try {
    const actor = await requireActiveUser();
    const isStaff =
      can(actor, "cbt:lift_lock") ||
      actor.roles.has("TEACHER") ||
      actor.roles.has("PRINCIPAL") ||
      actor.roles.has("SUPER_ADMIN") ||
      actor.roles.has("Admin");

    if (!isStaff) {
      throw new Error("Unauthorized to view CBT provider diagnostics.");
    }

    const keyDiagnostics = getAlocKeyDiagnostics();

    const poolCountsRaw = await prisma.cbtQuestion.groupBy({
      by: ["subjectCode"],
      where: { isActive: true },
      _count: { id: true },
    });

    const poolMap: Record<string, number> = {};
    for (const row of poolCountsRaw) {
      poolMap[row.subjectCode.toLowerCase()] = row._count.id;
    }

    const subjectPools = SUBJECTS.map((sub) => ({
      subjectCode: sub,
      cachedCount: poolMap[sub] || 0,
    }));

    return {
      success: true,
      diagnostics: keyDiagnostics,
      subjectPools,
      totalCachedQuestions: Object.values(poolMap).reduce((a, b) => a + b, 0),
    };
  } catch (error: any) {
    return {
      success: false,
      error: error.message || "Failed to load CBT provider diagnostics",
    };
  }
}

/**
 * Synchronizes/refills the internal CBT Question Pool for a specific subject (or all 17 subjects if subjectCode === "ALL")
 * using ALOC Station v1 -> ALOC v2 -> SdashAPI -> Verified Fallback Bank.
 */
export async function syncSubjectQuestionPool(subjectCode: string = "ALL", examBody: string = "WASSCE") {
  try {
    const actor = await requireActiveUser();
    const isStaff =
      can(actor, "cbt:lift_lock") ||
      actor.roles.has("TEACHER") ||
      actor.roles.has("PRINCIPAL") ||
      actor.roles.has("SUPER_ADMIN") ||
      actor.roles.has("Admin");

    if (!isStaff) {
      throw new Error("Unauthorized to synchronize CBT question pool.");
    }

    const normalizedExamBody = examBody.toUpperCase().trim() || "WASSCE";
    const targetSubjects =
      subjectCode.toUpperCase() === "ALL" ? SUBJECTS : [subjectCode.toLowerCase().trim()];

    let totalIngested = 0;

    for (const sub of targetSubjects) {
      const fetched = await fetchQuestions(sub, 20, normalizedExamBody);
      for (const item of fetched) {
        if (!item.question) continue;
        const externalId = String(item.id || crypto.createHash("md5").update(item.question).digest("hex"));
        const optionsArr = Object.entries(item.option || {})
          .filter(([, val]) => Boolean(val))
          .map(([key, text]) => ({
            key: key.toLowerCase(),
            text: String(text),
          }));

        if (optionsArr.length < 2) continue;

        const contentHash = crypto
          .createHash("sha256")
          .update(`${sub}:${item.question}:${JSON.stringify(optionsArr)}`)
          .digest("hex");

        const upsertedQ = await prisma.cbtQuestion.upsert({
          where: {
            provider_externalId: {
              provider: "SDASH_ALOC",
              externalId: `${sub}-${externalId}`,
            },
          },
          update: {
            stem: item.question,
            optionsJson: optionsArr,
            imageUrl: item.image || null,
            isActive: true,
          },
          create: {
            provider: "SDASH_ALOC",
            externalId: `${sub}-${externalId}`,
            examBody: normalizedExamBody,
            subjectCode: sub,
            examYear: item.examyear ? parseInt(item.examyear, 10) || null : null,
            stem: item.question,
            imageUrl: item.image || null,
            optionsJson: optionsArr,
            contentHash,
            licenseRef: "WOF-CBT-EDU-2026",
            isActive: true,
          },
        });

        await prisma.cbtAnswerKey.upsert({
          where: { questionId: upsertedQ.id },
          update: {
            correctKey: (item.answer || "a").toLowerCase().trim(),
            explanation: item.solution || null,
          },
          create: {
            questionId: upsertedQ.id,
            correctKey: (item.answer || "a").toLowerCase().trim(),
            explanation: item.solution || null,
          },
        });

        totalIngested++;
      }
    }

    await writeAuditLog({
      actorId: actor.UserID,
      actorRoles: Array.from(actor.roles).join(","),
      action: "CBT_POOL_SYNCHRONIZED",
      entity: "CbtQuestion",
      entityId: subjectCode.toUpperCase(),
      newValue: {
        subjectCode,
        examBody: normalizedExamBody,
        totalIngested,
      },
    });

    revalidatePath("/portal/admin/cbt");
    revalidatePath("/portal/cbt");

    return {
      success: true,
      totalIngested,
      diagnostics: getAlocKeyDiagnostics(),
    };
  } catch (error: any) {
    return {
      success: false,
      error: error.message || "Failed to synchronize CBT question pool",
    };
  }
}


