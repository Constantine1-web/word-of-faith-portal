import { NextResponse } from "next/server";
import { closeEndedScheduledExams, reapExpiredCbtAttempts } from "@/app/actions/cbt";
import { requireRole } from "@/lib/authz";
import { timingSafeCompare } from "@/lib/security";
import prisma from "@/lib/db";
import { processPendingIntegrationEvents } from "@/lib/outbox";
import { retryFailedNotifications } from "@/lib/notifications";

export const dynamic = "force-dynamic";

/**
 * HTTP endpoint for scheduled Vercel Cron / external jobs to:
 * 1. Auto-close ended CBT exams & reap expired attempts
 * 2. Drain pending transactional IntegrationEvent outbox rows
 * 3. Retry due NotificationDelivery records with exponential backoff
 * 4. Record persistent SystemJobRun telemetry for /portal/admin/health
 */
export async function GET(req: Request) {
  let jobRunId: string | null = null;
  const startedMs = Date.now();
  try {
    const authHeader = (req.headers.get("authorization") || "").trim();
    const cronSecret = process.env.CRON_SECRET?.trim();

    let authorized = false;
    let triggerSource: "CRON" | "ADMIN_MANUAL" = "CRON";
    if (cronSecret && cronSecret.length >= 16) {
      authorized = timingSafeCompare(authHeader, `Bearer ${cronSecret}`);
    }

    if (!authorized) {
      try {
        await requireRole(["SUPER_ADMIN", "Admin"]);
        authorized = true;
        triggerSource = "ADMIN_MANUAL";
      } catch {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
    }

    const jobRun = await prisma.systemJobRun
      .create({
        data: {
          jobName: "cbt-reaper",
          triggerSource,
          status: "RUNNING",
        },
        select: { id: true },
      })
      .catch(() => null);
    jobRunId = jobRun?.id ?? null;

    const [closeResult, reapResult, outboxResult, notifResult] = await Promise.all([
      closeEndedScheduledExams(50),
      reapExpiredCbtAttempts(50),
      processPendingIntegrationEvents(30),
      retryFailedNotifications(30),
    ]);

    const payload = {
      timestamp: new Date().toISOString(),
      ...reapResult,
      autoClosedExamsCount: closeResult.autoClosedExamsCount,
      closedExamIds: closeResult.closedExamIds,
      outboxProcessed: outboxResult.processedCount,
      outboxFailed: outboxResult.failedCount,
      notificationsRetriedSent: notifResult.sentCount,
      notificationsRetriedFailed: notifResult.failedCount,
      durationMs: Date.now() - startedMs,
    };

    if (jobRunId) {
      await prisma.systemJobRun
        .update({
          where: { id: jobRunId },
          data: {
            status: "SUCCEEDED",
            metricsJson: payload as object,
            completedAt: new Date(),
          },
        })
        .catch(() => {});
    }

    return NextResponse.json(payload);
  } catch (error: any) {
    if (jobRunId) {
      await prisma.systemJobRun
        .update({
          where: { id: jobRunId },
          data: {
            status: "FAILED",
            errorMessage: (error?.message || "Job execution failed").slice(0, 500),
            completedAt: new Date(),
          },
        })
        .catch(() => {});
    }
    return NextResponse.json(
      { success: false, error: error.message || "Failed to reap CBT attempts" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  return GET(req);
}
