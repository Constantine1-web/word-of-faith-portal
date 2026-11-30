export type IntegrationEventType =
  | "ADMISSION_APPROVED"
  | "STUDENT_IDENTITY_CREATED"
  | "GUARDIAN_VERIFICATION_COMPLETED"
  | "STAFF_INVITE_ISSUED"
  | "STAFF_INVITE_REDEEMED"
  | "FEE_TRANSACTION_SUBMITTED"
  | "PAYMENT_APPROVED"
  | "PAYMENT_REJECTED"
  | "FEE_CLEARANCE_UPDATED"
  | "EXAM_ELIGIBILITY_CHANGED"
  | "EXAM_ATTEMPT_STARTED"
  | "EXAM_ATTEMPT_COMPLETED"
  | "THEORY_SCORES_SUBMITTED"
  | "BROADSHEET_APPROVED"
  | "RESULTS_PUBLISHED"
  | "REPORT_CARD_GENERATED"
  | "TERM_LOCK_UPDATED";

export const OUTBOX_BACKOFF_MS = [
  60_000,     // 1m
  300_000,    // 5m
  900_000,    // 15m
  3_600_000,  // 60m
];

export const MAX_OUTBOX_ATTEMPTS = 5;

export function computeOutboxNextRetryAt(attemptCount: number, now: Date = new Date()): Date {
  const idx = Math.min(Math.max(0, attemptCount - 1), OUTBOX_BACKOFF_MS.length - 1);
  return new Date(now.getTime() + OUTBOX_BACKOFF_MS[idx]);
}

export interface RecordIntegrationEventInput {
  eventType: IntegrationEventType | string;
  aggregateType: string;
  aggregateId: string | number;
  idempotencyKey: string;
  payloadJson: Record<string, unknown>;
  actorUserId?: number | null;
  processImmediatelyAsProcessed?: boolean;
}

type OutboxDbClient = {
  integrationEvent: {
    upsert: (args: any) => Promise<any>;
  };
};

/**
 * Records an idempotent IntegrationEvent inside a Prisma transaction or root client.
 * Duplicate retries with the same idempotencyKey will safely resolve to the existing event.
 */
export async function recordIntegrationEvent(
  dbOrTx: OutboxDbClient | null | undefined,
  input: RecordIntegrationEventInput
): Promise<{ id: string } | null> {
  const client = dbOrTx || ((await import("./db")).default as unknown as OutboxDbClient);
  const now = new Date();
  const status = input.processImmediatelyAsProcessed ? "PROCESSED" : "PENDING";

  try {
    const row = await client.integrationEvent.upsert({
      where: { idempotencyKey: input.idempotencyKey },
      update: {},
      create: {
        eventType: input.eventType,
        aggregateType: input.aggregateType,
        aggregateId: String(input.aggregateId),
        idempotencyKey: input.idempotencyKey,
        payloadJson: input.payloadJson as object,
        actorUserId: input.actorUserId ?? null,
        status,
        attemptCount: input.processImmediatelyAsProcessed ? 1 : 0,
        processedAt: input.processImmediatelyAsProcessed ? now : null,
        nextRetryAt: input.processImmediatelyAsProcessed ? null : now,
      },
      select: { id: true },
    });
    return row;
  } catch (err) {
    console.warn("[Outbox] recordIntegrationEvent warning:", err);
    return null;
  }
}

/**
 * Processes pending/retryable outbox events idempotently:
 * - Refreshes derived active-term fee clearance & invalidates stale caches where applicable
 * - Triggers retry-safe side effects without mutating committed source records twice
 */
async function executeIntegrationEventHandlers(event: {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payloadJson: unknown;
}): Promise<void> {
  const prisma = (await import("./db")).default;
  const { invalidateCache } = await import("./cache");
  const payload = (event.payloadJson || {}) as Record<string, unknown>;

  switch (event.eventType) {
    case "PAYMENT_APPROVED":
    case "PAYMENT_REJECTED":
    case "FEE_CLEARANCE_UPDATED":
    case "EXAM_ELIGIBILITY_CHANGED": {
      const studentId = Number(payload.studentId || 0);
      const termId = Number(payload.termId || 0);
      if (Number.isInteger(studentId) && studentId > 0) {
        if (Number.isInteger(termId) && termId > 0) {
          const activeTerm = await prisma.academic_Term.findFirst({
            where: { IsActive: true },
            select: { TermID: true },
          });
          if (activeTerm && activeTerm.TermID === termId) {
            const { getStudentTermBillingSummary } = await import("./payment-ledger");
            const summary = await getStudentTermBillingSummary(prisma, studentId, termId);
            await prisma.student.update({
              where: { StudentID: studentId },
              data: { HasPaidFees: summary.isCleared },
            });
          }
        }
        await invalidateCache(`student:dashboard:${studentId}`).catch(() => {});
      }
      await invalidateCache("admin:analytics").catch(() => {});
      break;
    }

    case "ADMISSION_APPROVED":
    case "STUDENT_IDENTITY_CREATED":
    case "GUARDIAN_VERIFICATION_COMPLETED":
    case "STAFF_INVITE_ISSUED":
    case "STAFF_INVITE_REDEEMED":
    case "BROADSHEET_APPROVED":
    case "RESULTS_PUBLISHED":
    case "REPORT_CARD_GENERATED":
    case "THEORY_SCORES_SUBMITTED":
    case "TERM_LOCK_UPDATED": {
      await invalidateCache("admin:analytics").catch(() => {});
      break;
    }

    default:
      break;
  }
}

export async function processIntegrationEventById(eventId: string): Promise<{
  success: boolean;
  status: string;
  error?: string;
}> {
  const prisma = (await import("./db")).default;
  const ev = await prisma.integrationEvent.findUnique({ where: { id: eventId } });
  if (!ev) return { success: false, status: "NOT_FOUND", error: "Event not found." };
  if (ev.status === "PROCESSED") return { success: true, status: "PROCESSED" };

  // Optimistic claim so parallel crons/requests never double-process the same attempt
  const claimed = await prisma.integrationEvent.updateMany({
    where: { id: ev.id, status: ev.status, attemptCount: ev.attemptCount },
    data: { attemptCount: ev.attemptCount + 1 },
  });
  if (claimed.count === 0) {
    return { success: true, status: "ALREADY_CLAIMED" };
  }

  try {
    await executeIntegrationEventHandlers(ev);
    await prisma.integrationEvent.update({
      where: { id: ev.id },
      data: {
        status: "PROCESSED",
        lastError: null,
        processedAt: new Date(),
        nextRetryAt: null,
      },
    });
    return { success: true, status: "PROCESSED" };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : "Outbox processing failed";
    const nextAttempt = ev.attemptCount + 1;
    await prisma.integrationEvent.update({
      where: { id: ev.id },
      data: {
        status: "FAILED",
        lastError: errMsg.slice(0, 500),
        nextRetryAt:
          nextAttempt < MAX_OUTBOX_ATTEMPTS
            ? computeOutboxNextRetryAt(nextAttempt)
            : null,
      },
    });
    return { success: false, status: "FAILED", error: errMsg };
  }
}

export async function processPendingIntegrationEvents(limit: number = 25): Promise<{
  scannedCount: number;
  processedCount: number;
  failedCount: number;
}> {
  const prisma = (await import("./db")).default;
  const now = new Date();
  const rows = await prisma.integrationEvent.findMany({
    where: {
      status: { in: ["PENDING", "FAILED"] },
      attemptCount: { lt: MAX_OUTBOX_ATTEMPTS },
      OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true },
  });

  let processedCount = 0;
  let failedCount = 0;

  for (const row of rows) {
    const res = await processIntegrationEventById(row.id);
    if (res.success) processedCount++;
    else failedCount++;
  }

  return { scannedCount: rows.length, processedCount, failedCount };
}
