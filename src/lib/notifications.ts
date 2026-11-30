import crypto from "crypto";
import { sendEmail } from "./email";

export const NOTIFICATION_BACKOFF_MS = [
  60_000,      // Attempt 1 -> retry after 1 min
  300_000,     // Attempt 2 -> retry after 5 min
  900_000,     // Attempt 3 -> retry after 15 min
  3_600_000,   // Attempt 4 -> retry after 60 min
];

export function computeNotificationNextRetryAt(
  attemptCount: number,
  now: Date = new Date()
): Date {
  const idx = Math.min(Math.max(0, attemptCount - 1), NOTIFICATION_BACKOFF_MS.length - 1);
  return new Date(now.getTime() + NOTIFICATION_BACKOFF_MS[idx]);
}

export function normalizeUniqueEmailRecipients(recipients: Array<string | null | undefined>): string[] {
  return Array.from(
    new Set(
      (recipients || [])
        .map((e) => (e || "").trim().toLowerCase())
        .filter((e) => e.includes("@") && e.length <= 160)
    )
  );
}

export function buildNotificationDedupeKey(parts: {
  templateKey: string;
  recipient: string;
  scopeKey: string;
  channel?: string;
}): string {
  const raw = `${parts.channel || "EMAIL"}|${parts.templateKey}|${parts.recipient.trim().toLowerCase()}|${parts.scopeKey}`;
  return crypto.createHash("sha256").update(raw).digest("hex");
}

export interface TrackedNotificationInput {
  eventId?: string | null;
  channel?: "EMAIL";
  templateKey: string;
  recipient: string;
  subject: string;
  html: string;
  dedupeKey?: string;
  scopeKey?: string;
  maxAttempts?: number;
  metadata?: Record<string, unknown>;
}

/**
 * Persists a NotificationDelivery record (deduplicated via unique dedupeKey) and attempts
 * immediate inline email delivery without ever throwing or reversing caller transactions.
 */
export async function enqueueAndDispatchNotification(input: TrackedNotificationInput): Promise<{
  success: boolean;
  deliveryId?: string;
  status: "SENT" | "FAILED" | "SUPPRESSED_DUPLICATE";
  error?: string;
}> {
  const recipient = (input.recipient || "").trim().toLowerCase();
  if (!recipient || !recipient.includes("@")) {
    return { success: false, status: "FAILED", error: "Invalid email recipient" };
  }

  const dedupeKey =
    input.dedupeKey ||
    buildNotificationDedupeKey({
      templateKey: input.templateKey,
      recipient,
      scopeKey: input.scopeKey || `${Date.now()}-${crypto.randomBytes(6).toString("hex")}`,
      channel: input.channel || "EMAIL",
    });

  let prisma: (typeof import("./db"))["default"] | null = null;
  let deliveryId: string | undefined;

  try {
    prisma = (await import("./db")).default;
    const existing = await prisma.notificationDelivery.findUnique({
      where: { dedupeKey },
      select: { id: true, status: true },
    });

    if (existing && (existing.status === "SENT" || existing.status === "SUPPRESSED_DUPLICATE")) {
      return {
        success: true,
        deliveryId: existing.id,
        status: "SUPPRESSED_DUPLICATE",
      };
    }

    if (existing) {
      deliveryId = existing.id;
    } else {
      const created = await prisma.notificationDelivery.create({
        data: {
          eventId: input.eventId || null,
          channel: input.channel || "EMAIL",
          templateKey: input.templateKey,
          recipient,
          subject: input.subject.slice(0, 200),
          payloadJson: {
            html: input.html,
            metadata: input.metadata || {},
          } as object,
          dedupeKey,
          status: "PENDING",
          attemptCount: 0,
          maxAttempts: Math.min(Math.max(1, Number(input.maxAttempts || 4)), 10),
        },
        select: { id: true },
      });
      deliveryId = created.id;
    }
  } catch (dbErr: any) {
    // Handle concurrent unique dedupeKey race cleanly
    if (dbErr?.code === "P2002") {
      return { success: true, status: "SUPPRESSED_DUPLICATE" };
    }
    console.warn("[Notification] DB log unavailable, falling back to direct send:", dbErr?.message || dbErr);
  }

  try {
    const res = await sendEmail({
      to: recipient,
      subject: input.subject,
      html: input.html,
    });

    if (res?.success) {
      if (prisma && deliveryId) {
        await prisma.notificationDelivery
          .update({
            where: { id: deliveryId },
            data: {
              status: "SENT",
              attemptCount: { increment: 1 },
              providerMsgId: "messageId" in res && res.messageId ? String(res.messageId) : null,
              lastError: null,
              sentAt: new Date(),
              nextRetryAt: null,
            },
          })
          .catch(() => {});
      }
      return { success: true, deliveryId, status: "SENT" };
    }

    const errMsg = ("error" in res && res.error ? String(res.error) : "Email transport returned unsuccessful");
    if (prisma && deliveryId) {
      await prisma.notificationDelivery
        .update({
          where: { id: deliveryId },
          data: {
            status: "FAILED",
            attemptCount: { increment: 1 },
            lastError: errMsg.slice(0, 500),
            nextRetryAt: computeNotificationNextRetryAt(1),
          },
        })
        .catch(() => {});
    }
    return { success: false, deliveryId, status: "FAILED", error: errMsg };
  } catch (sendErr: unknown) {
    const errMsg = sendErr instanceof Error ? sendErr.message : "Email dispatch threw error";
    if (prisma && deliveryId) {
      await prisma.notificationDelivery
        .update({
          where: { id: deliveryId },
          data: {
            status: "FAILED",
            attemptCount: { increment: 1 },
            lastError: errMsg.slice(0, 500),
            nextRetryAt: computeNotificationNextRetryAt(1),
          },
        })
        .catch(() => {});
    }
    return { success: false, deliveryId, status: "FAILED", error: errMsg };
  }
}

export async function dispatchTrackedEmailBatch(params: {
  eventId?: string | null;
  templateKey: string;
  scopeKey: string;
  recipients: Array<string | null | undefined>;
  subject: string;
  html: string;
  metadata?: Record<string, unknown>;
}): Promise<{ sentCount: number; failedCount: number; suppressedCount: number }> {
  const uniqueEmails = normalizeUniqueEmailRecipients(params.recipients);
  if (uniqueEmails.length === 0) {
    return { sentCount: 0, failedCount: 0, suppressedCount: 0 };
  }

  const results = await Promise.all(
    uniqueEmails.map((recipient) =>
      enqueueAndDispatchNotification({
        eventId: params.eventId,
        templateKey: params.templateKey,
        scopeKey: params.scopeKey,
        recipient,
        subject: params.subject,
        html: params.html,
        metadata: params.metadata,
      })
    )
  );

  return {
    sentCount: results.filter((r) => r.status === "SENT").length,
    failedCount: results.filter((r) => r.status === "FAILED").length,
    suppressedCount: results.filter((r) => r.status === "SUPPRESSED_DUPLICATE").length,
  };
}

export async function retryNotificationById(deliveryId: string): Promise<{
  success: boolean;
  status: string;
  error?: string;
}> {
  const prisma = (await import("./db")).default;
  const row = await prisma.notificationDelivery.findUnique({ where: { id: deliveryId } });
  if (!row) {
    return { success: false, status: "NOT_FOUND", error: "Notification delivery record not found." };
  }
  if (row.status === "SENT" || row.status === "SUPPRESSED_DUPLICATE") {
    return { success: true, status: row.status };
  }

  const payload = (row.payloadJson || {}) as { html?: string };
  const html = payload.html || "<p>Word of Faith Schools Notification</p>";

  try {
    const res = await sendEmail({
      to: row.recipient,
      subject: row.subject || "Word of Faith Schools Portal Notification",
      html,
    });

    const nextAttempt = row.attemptCount + 1;
    if (res?.success) {
      await prisma.notificationDelivery.update({
        where: { id: row.id },
        data: {
          status: "SENT",
          attemptCount: nextAttempt,
          providerMsgId: "messageId" in res && res.messageId ? String(res.messageId) : null,
          lastError: null,
          sentAt: new Date(),
          nextRetryAt: null,
        },
      });
      return { success: true, status: "SENT" };
    }

    const errMsg = ("error" in res && res.error ? String(res.error) : "Retry send failed");
    await prisma.notificationDelivery.update({
      where: { id: row.id },
      data: {
        status: "FAILED",
        attemptCount: nextAttempt,
        lastError: errMsg.slice(0, 500),
        nextRetryAt: nextAttempt < row.maxAttempts ? computeNotificationNextRetryAt(nextAttempt) : null,
      },
    });
    return { success: false, status: "FAILED", error: errMsg };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : "Retry threw unexpected error";
    const nextAttempt = row.attemptCount + 1;
    await prisma.notificationDelivery.update({
      where: { id: row.id },
      data: {
        status: "FAILED",
        attemptCount: nextAttempt,
        lastError: errMsg.slice(0, 500),
        nextRetryAt: nextAttempt < row.maxAttempts ? computeNotificationNextRetryAt(nextAttempt) : null,
      },
    });
    return { success: false, status: "FAILED", error: errMsg };
  }
}

export async function retryFailedNotifications(limit: number = 25): Promise<{
  processedCount: number;
  sentCount: number;
  failedCount: number;
}> {
  const prisma = (await import("./db")).default;
  const now = new Date();
  const candidates = await prisma.notificationDelivery.findMany({
    where: {
      status: { in: ["PENDING", "FAILED"] },
      OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true, attemptCount: true, maxAttempts: true },
  });

  const due = candidates.filter((c) => c.attemptCount < c.maxAttempts);
  let sentCount = 0;
  let failedCount = 0;

  for (const row of due) {
    const res = await retryNotificationById(row.id);
    if (res.success) sentCount++;
    else failedCount++;
  }

  return { processedCount: due.length, sentCount, failedCount };
}
