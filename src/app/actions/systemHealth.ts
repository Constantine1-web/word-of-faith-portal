"use server";

import prisma from "@/lib/db";
import { revalidatePath } from "next/cache";
import { requireCapability, writeAuditLog } from "@/lib/authz";
import { redis, resolveUpstashRestConfig } from "@/lib/redis";
import {
  processIntegrationEventById,
  processPendingIntegrationEvents,
} from "@/lib/outbox";
import { retryNotificationById, retryFailedNotifications } from "@/lib/notifications";
import { getMessagingGatewayStatus } from "@/lib/messaging-transport";
import { closeEndedScheduledExams, reapExpiredCbtAttempts } from "@/app/actions/cbt";

export async function getIntegrationHealthReport() {
  try {
    await requireCapability(["VIEW_AUDIT", "MANAGE_SYSTEM"]);

    const dbStart = Date.now();
    await prisma.$queryRaw`SELECT 1`;
    const dbLatencyMs = Date.now() - dbStart;

    let redisStatus: "CONNECTED" | "NOT_CONFIGURED" | "ERROR" = "NOT_CONFIGURED";
    let redisLatencyMs: number | null = null;
    try {
      const hasRedisConfig = Boolean(resolveUpstashRestConfig() || process.env.REDIS_URL?.trim());
      if (hasRedisConfig) {
        const rStart = Date.now();
        await redis.set("wofs:health:ping", "1", "EX", 15);
        redisLatencyMs = Date.now() - rStart;
        redisStatus = "CONNECTED";
      }
    } catch {
      redisStatus = "ERROR";
    }

    const activeTerm = await prisma.academic_Term.findFirst({
      where: { IsActive: true },
      orderBy: { TermID: "desc" },
    });

    const [
      outboxCountsRaw,
      recentOutboxFailures,
      notificationCountsRaw,
      recentNotificationFailures,
      recentJobRuns,
      approvedWithoutStudentCount,
      approvedPaymentsWithoutLedgerCount,
      staleBroadsheetCount,
      expiredActiveAttemptsCount,
      inactiveStudentActiveAttemptsCount,
      pendingStaffInvitesCount,
    ] = await Promise.all([
      prisma.integrationEvent.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      prisma.integrationEvent.findMany({
        where: { status: { in: ["FAILED", "PENDING"] } },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      prisma.notificationDelivery.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      prisma.notificationDelivery.findMany({
        where: { status: { in: ["FAILED", "PENDING"] } },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      prisma.systemJobRun.findMany({
        orderBy: { startedAt: "desc" },
        take: 15,
      }),
      prisma.admission_Application.count({
        where: { status: "Approved", enrolledStudentId: null },
      }),
      prisma.payment_Record.count({
        where: {
          Status: { in: ["Approved", "Successful"] },
          LedgerEntries: { none: {} },
        },
      }),
      activeTerm
        ? prisma.classBroadsheet.count({
            where: { termId: activeTerm.TermID, isStale: true },
          })
        : Promise.resolve(0),
      prisma.cbtAttempt.count({
        where: {
          status: "ACTIVE",
          expiresAt: { lt: new Date() },
        },
      }),
      prisma.cbtAttempt.count({
        where: {
          status: "ACTIVE",
          student: { EnrolmentStatus: { not: "ACTIVE" } },
        },
      }),
      prisma.staffInvite.count({
        where: {
          usedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
      }),
    ]);

    const outboxStats: Record<string, number> = {
      PENDING: 0,
      PROCESSED: 0,
      FAILED: 0,
    };
    for (const row of outboxCountsRaw) {
      outboxStats[row.status] = row._count._all;
    }

    const notificationStats: Record<string, number> = {
      PENDING: 0,
      SENT: 0,
      FAILED: 0,
      SUPPRESSED_DUPLICATE: 0,
    };
    for (const row of notificationCountsRaw) {
      notificationStats[row.status] = row._count._all;
    }

    const hasResend = Boolean(process.env.RESEND_API_KEY?.trim());
    const hasSmtp = Boolean(process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim());
    const hasVaultSecret = Boolean(
      process.env.EXAM_VAULT_SECRET?.trim() ||
        process.env.NEXTAUTH_SECRET?.trim() ||
        process.env.AUTH_SECRET?.trim()
    );
    const hasPaystackKey = Boolean(
      process.env.PAYSTACK_SECRET_KEY?.trim() &&
        process.env.PAYSTACK_SECRET_KEY?.trim() !== "sk_test_mocked_key"
    );

    return {
      success: true,
      report: {
        generatedAt: new Date().toISOString(),
        activeTerm: activeTerm
          ? {
              termId: activeTerm.TermID,
              label: `${activeTerm.SessionName} (${activeTerm.TermName})`,
              isLocked: activeTerm.IsLocked,
            }
          : null,
        infrastructure: {
          database: { status: "CONNECTED", latencyMs: dbLatencyMs },
          redis: { status: redisStatus, latencyMs: redisLatencyMs },
          examVault: { configured: hasVaultSecret },
          emailTransport: {
            provider: hasResend ? "RESEND" : hasSmtp ? "SMTP" : "NOT_CONFIGURED",
            configured: hasResend || hasSmtp,
          },
          messagingTransport: getMessagingGatewayStatus(),
          paystackGateway: {
            configured: hasPaystackKey,
            mode: hasPaystackKey ? "CONFIGURED" : "PAUSED_BANK_TELLER_PRIMARY",
          },
        },
        outbox: {
          stats: outboxStats,
          attentionQueue: recentOutboxFailures.map((e) => ({
            id: e.id,
            eventType: e.eventType,
            aggregateType: e.aggregateType,
            aggregateId: e.aggregateId,
            status: e.status,
            attemptCount: e.attemptCount,
            lastError: e.lastError,
            nextRetryAt: e.nextRetryAt ? e.nextRetryAt.toISOString() : null,
            createdAt: e.createdAt.toISOString(),
          })),
        },
        notifications: {
          stats: notificationStats,
          attentionQueue: recentNotificationFailures.map((n) => ({
            id: n.id,
            channel: n.channel,
            templateKey: n.templateKey,
            recipient: n.recipient,
            subject: n.subject,
            status: n.status,
            attemptCount: n.attemptCount,
            maxAttempts: n.maxAttempts,
            lastError: n.lastError,
            nextRetryAt: n.nextRetryAt ? n.nextRetryAt.toISOString() : null,
            createdAt: n.createdAt.toISOString(),
          })),
        },
        cronRuns: recentJobRuns.map((r) => {
          const metrics = (r.metricsJson || {}) as Record<string, unknown>;
          return {
            id: r.id,
            jobName: r.jobName,
            triggerSource: r.triggerSource,
            status: r.status,
            metrics,
            errorMessage: r.errorMessage,
            startedAt: r.startedAt.toISOString(),
            completedAt: r.completedAt ? r.completedAt.toISOString() : null,
          };
        }),
        consistencyAnomalies: {
          approvedApplicationsMissingStudent: approvedWithoutStudentCount,
          approvedPaymentsMissingLedger: approvedPaymentsWithoutLedgerCount,
          staleComputedBroadsheets: staleBroadsheetCount,
          expiredActiveCbtAttempts: expiredActiveAttemptsCount,
          nonActiveStudentActiveAttempts: inactiveStudentActiveAttemptsCount,
          pendingStaffInvitations: pendingStaffInvitesCount,
        },
      },
    };
  } catch (error: unknown) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to load integration health report.",
    };
  }
}

export async function retryFailedIntegrationEventAction(eventId: string) {
  try {
    const actor = await requireCapability("MANAGE_SYSTEM");
    const res = await processIntegrationEventById(eventId);
    await writeAuditLog({
      actorUserId: actor.UserID,
      actorRoles: Array.from(actor.roles).join(","),
      action: "OUTBOX_EVENT_MANUAL_RETRY",
      entity: "IntegrationEvent",
      entityId: eventId,
      afterState: res,
    });
    revalidatePath("/portal/admin/health");
    return res;
  } catch (error: unknown) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Retry failed.",
    };
  }
}

export async function retryFailedNotificationAction(deliveryId: string) {
  try {
    const actor = await requireCapability("MANAGE_SYSTEM");
    const res = await retryNotificationById(deliveryId);
    await writeAuditLog({
      actorUserId: actor.UserID,
      actorRoles: Array.from(actor.roles).join(","),
      action: "NOTIFICATION_MANUAL_RETRY",
      entity: "NotificationDelivery",
      entityId: deliveryId,
      afterState: res,
    });
    revalidatePath("/portal/admin/health");
    return res;
  } catch (error: unknown) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Notification retry failed.",
    };
  }
}

export async function triggerManualReaperAndDrainAction() {
  const startedAt = new Date();
  try {
    const actor = await requireCapability("MANAGE_SYSTEM");
    const [reaper, scheduleClose, outboxDrain, notifyDrain] = await Promise.all([
      reapExpiredCbtAttempts(50),
      closeEndedScheduledExams().catch(() => ({ autoClosedExamsCount: 0, closedExamIds: [] })),
      processPendingIntegrationEvents(50),
      retryFailedNotifications(30),
    ]);

    const durationMs = Date.now() - startedAt.getTime();
    await prisma.systemJobRun.create({
      data: {
        jobName: "outbox-drain",
        triggerSource: "ADMIN_MANUAL",
        status: outboxDrain.failedCount > 0 || notifyDrain.failedCount > 0 ? "FAILED" : "SUCCEEDED",
        startedAt,
        completedAt: new Date(),
        metricsJson: {
          triggeredByUserId: actor.UserID,
          durationMs,
          reapedCbtAttempts: reaper.reapedCount || 0,
          closedScheduledExams: scheduleClose.autoClosedExamsCount || 0,
          outboxProcessed: outboxDrain.processedCount,
          outboxFailed: outboxDrain.failedCount,
          notificationsSent: notifyDrain.sentCount,
          notificationsFailed: notifyDrain.failedCount,
        },
      },
    });

    await writeAuditLog({
      actorUserId: actor.UserID,
      actorRoles: Array.from(actor.roles).join(","),
      action: "MANUAL_ECOSYSTEM_DRAIN_RUN",
      entity: "SystemJobRun",
      entityId: "manual",
      afterState: {
        reapedCbtAttempts: reaper.reapedCount || 0,
        closedScheduledExams: scheduleClose.autoClosedExamsCount || 0,
        outboxDrain,
        notifyDrain,
        durationMs,
      },
    });

    revalidatePath("/portal/admin/health");
    return {
      success: true,
      reaper,
      scheduleClose,
      outboxDrain,
      notifyDrain,
      durationMs,
    };
  } catch (error: unknown) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to run ecosystem sweep.",
    };
  }
}
