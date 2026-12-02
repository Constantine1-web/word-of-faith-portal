import crypto from "crypto";
import { sendEmail, htmlToPlainText } from "./email";
import {
  normalizeMessagingPhone,
  sendWhatsAppMessage,
  sendSmsMessage,
  type OtpDeliveryPreference,
  type MessagingChannel,
} from "./messaging-transport";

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

export function normalizeUniquePhoneRecipients(phones: Array<string | null | undefined>): string[] {
  return Array.from(
    new Set(
      (phones || [])
        .map((p) => normalizeMessagingPhone(p))
        .filter((p) => p.length >= 10)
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
  channel?: MessagingChannel;
  templateKey: string;
  recipient: string;
  subject: string;
  html: string;
  text?: string;
  isOtp?: boolean;
  otpCode?: string;
  dedupeKey?: string;
  scopeKey?: string;
  maxAttempts?: number;
  metadata?: Record<string, unknown>;
}

/**
 * Persists a NotificationDelivery record (deduplicated via unique dedupeKey) and attempts
 * immediate inline delivery over EMAIL, WHATSAPP, or SMS without ever throwing or
 * reversing caller DB transactions. Never stores plaintext OTP values inside payloadJson.
 */
export async function enqueueAndDispatchNotification(input: TrackedNotificationInput): Promise<{
  success: boolean;
  deliveryId?: string;
  status: "SENT" | "FAILED" | "SUPPRESSED_DUPLICATE";
  provider?: string;
  error?: string;
}> {
  const channel: MessagingChannel = input.channel || "EMAIL";
  const recipient =
    channel === "EMAIL"
      ? (input.recipient || "").trim().toLowerCase()
      : normalizeMessagingPhone(input.recipient);

  if (channel === "EMAIL" && (!recipient || !recipient.includes("@"))) {
    return { success: false, status: "FAILED", error: "Invalid email recipient" };
  }
  if ((channel === "WHATSAPP" || channel === "SMS") && !recipient) {
    return { success: false, status: "FAILED", error: `Invalid phone recipient for ${channel}` };
  }

  const dedupeKey =
    input.dedupeKey ||
    buildNotificationDedupeKey({
      templateKey: input.templateKey,
      recipient,
      scopeKey: input.scopeKey || `${Date.now()}-${crypto.randomBytes(6).toString("hex")}`,
      channel,
    });

  const plainBody = (input.text || htmlToPlainText(input.html) || input.subject).trim();
  const safeStoredBody = input.isOtp ? "[REDACTED_OTP_MESSAGE]" : plainBody.slice(0, 1500);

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
          channel,
          templateKey: input.templateKey,
          recipient,
          subject: input.subject.slice(0, 200),
          payloadJson: {
            ...(channel === "EMAIL" && !input.isOtp ? { html: input.html } : {}),
            text: safeStoredBody,
            redactedOtp: Boolean(input.isOtp),
            metadata: input.metadata || {},
          } as object,
          dedupeKey,
          status: "PENDING",
          attemptCount: 0,
          maxAttempts: input.isOtp ? 1 : Math.min(Math.max(1, Number(input.maxAttempts || 4)), 10),
        },
        select: { id: true },
      });
      deliveryId = created.id;
    }
  } catch (dbErr: any) {
    if (dbErr?.code === "P2002") {
      return { success: true, status: "SUPPRESSED_DUPLICATE" };
    }
    console.warn("[Notification] DB log unavailable, falling back to direct send:", dbErr?.message || dbErr);
  }

  try {
    let ok = false;
    let providerMsgId: string | null = null;
    let providerName: string | undefined;
    let errMsg = `${channel} transport returned unsuccessful`;

    if (channel === "WHATSAPP") {
      const wa = await sendWhatsAppMessage({
        phone: recipient,
        text: plainBody,
        otpCode: input.otpCode,
      });
      ok = wa.success;
      providerName = wa.provider;
      providerMsgId = wa.messageId || null;
      if (wa.error) errMsg = wa.error;
    } else if (channel === "SMS") {
      const sms = await sendSmsMessage({
        phone: recipient,
        text: plainBody,
        isOtp: input.isOtp,
      });
      ok = sms.success;
      providerName = sms.provider;
      providerMsgId = sms.messageId || null;
      if (sms.error) errMsg = sms.error;
    } else {
      const res = await sendEmail({
        to: recipient,
        subject: input.subject,
        html: input.html,
      });
      ok = Boolean(res?.success);
      providerMsgId = res && "messageId" in res && res.messageId ? String(res.messageId) : null;
      if (!ok && res && "error" in res && res.error) errMsg = String(res.error);
    }

    if (ok) {
      if (prisma && deliveryId) {
        await prisma.notificationDelivery
          .update({
            where: { id: deliveryId },
            data: {
              status: "SENT",
              attemptCount: { increment: 1 },
              providerMsgId,
              lastError: null,
              sentAt: new Date(),
              nextRetryAt: null,
            },
          })
          .catch(() => {});
      }
      return { success: true, deliveryId, provider: providerName, status: "SENT" };
    }

    if (prisma && deliveryId) {
      await prisma.notificationDelivery
        .update({
          where: { id: deliveryId },
          data: {
            status: "FAILED",
            attemptCount: { increment: 1 },
            lastError: errMsg.slice(0, 500),
            nextRetryAt: input.isOtp ? null : computeNotificationNextRetryAt(1),
          },
        })
        .catch(() => {});
    }
    return { success: false, deliveryId, status: "FAILED", error: errMsg };
  } catch (sendErr: unknown) {
    const errMsg = sendErr instanceof Error ? sendErr.message : `${channel} dispatch threw error`;
    if (prisma && deliveryId) {
      await prisma.notificationDelivery
        .update({
          where: { id: deliveryId },
          data: {
            status: "FAILED",
            attemptCount: { increment: 1 },
            lastError: errMsg.slice(0, 500),
            nextRetryAt: input.isOtp ? null : computeNotificationNextRetryAt(1),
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
        channel: "EMAIL",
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

/**
 * Dispatches tracked WhatsApp (with automatic SMS failover if WhatsApp fails) notifications
 * to unique phone numbers for non-OTP institutional alerts (Payments, Admissions, Results, Attendance).
 */
export async function dispatchTrackedPhoneNotificationBatch(params: {
  eventId?: string | null;
  templateKey: string;
  scopeKey: string;
  phones: Array<string | null | undefined>;
  subject: string;
  message: string;
  preferSmsFirst?: boolean;
  metadata?: Record<string, unknown>;
}): Promise<{ sentCount: number; failedCount: number; suppressedCount: number }> {
  const uniquePhones = normalizeUniquePhoneRecipients(params.phones);
  if (uniquePhones.length === 0) {
    return { sentCount: 0, failedCount: 0, suppressedCount: 0 };
  }

  let sentCount = 0;
  let failedCount = 0;
  let suppressedCount = 0;

  const primaryChannel: MessagingChannel = params.preferSmsFirst ? "SMS" : "WHATSAPP";
  const secondaryChannel: MessagingChannel = params.preferSmsFirst ? "WHATSAPP" : "SMS";

  for (const phone of uniquePhones) {
    const first = await enqueueAndDispatchNotification({
      eventId: params.eventId,
      channel: primaryChannel,
      templateKey: params.templateKey,
      scopeKey: `${params.scopeKey}:${primaryChannel}`,
      recipient: phone,
      subject: params.subject,
      html: `<p>${params.message}</p>`,
      text: params.message,
      metadata: params.metadata,
    });
    if (first.status === "SENT") {
      sentCount++;
      continue;
    }
    if (first.status === "SUPPRESSED_DUPLICATE") {
      suppressedCount++;
      continue;
    }

    const fallback = await enqueueAndDispatchNotification({
      eventId: params.eventId,
      channel: secondaryChannel,
      templateKey: `${params.templateKey}_FALLBACK`,
      scopeKey: `${params.scopeKey}:${secondaryChannel}`,
      recipient: phone,
      subject: params.subject,
      html: `<p>${params.message}</p>`,
      text: params.message,
      metadata: params.metadata,
    });
    if (fallback.status === "SENT") {
      sentCount++;
    } else if (fallback.status === "SUPPRESSED_DUPLICATE") {
      suppressedCount++;
    } else {
      failedCount++;
    }
  }

  return { sentCount, failedCount, suppressedCount };
}

/**
 * Dispatches a 6-digit authentication OTP over WhatsApp & DND SMS (with optional email fallback)
 * following the user's preferred order (`AUTO` -> WhatsApp then SMS; `WHATSAPP` -> WA then SMS;
 * `SMS` -> DND SMS then WhatsApp), returning the exact delivered channel.
 */
export async function dispatchOtpViaWhatsAppOrSms(params: {
  phone?: string | null;
  otpCode: string;
  message: string;
  preferredChannel?: OtpDeliveryPreference;
  templateKey: string;
  subject: string;
  fallbackEmail?: string | null;
  fallbackHtml?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<{
  success: boolean;
  deliveredChannel?: MessagingChannel;
  provider?: string;
  error?: string;
}> {
  const normalizedPhone = normalizeMessagingPhone(params.phone);
  const pref: OtpDeliveryPreference =
    params.preferredChannel === "SMS" || params.preferredChannel === "WHATSAPP"
      ? params.preferredChannel
      : "AUTO";

  const channelsOrder: ("WHATSAPP" | "SMS")[] =
    pref === "SMS" ? ["SMS", "WHATSAPP"] : ["WHATSAPP", "SMS"];

  const errors: string[] = [];

  if (normalizedPhone) {
    for (const ch of channelsOrder) {
      const res = await enqueueAndDispatchNotification({
        channel: ch,
        templateKey: `${params.templateKey}_${ch}`,
        scopeKey: `${normalizedPhone}:${Date.now()}:${crypto.randomBytes(3).toString("hex")}`,
        recipient: normalizedPhone,
        subject: params.subject,
        html: `<p>${params.message}</p>`,
        text: params.message,
        isOtp: true,
        otpCode: params.otpCode,
        metadata: params.metadata,
      });

      if (res.success && res.status === "SENT") {
        return {
          success: true,
          deliveredChannel: ch,
          provider: res.provider,
        };
      }
      if (res.error) errors.push(`${ch}: ${res.error}`);
    }
  } else {
    errors.push("No valid WhatsApp/SMS phone number on file.");
  }

  // Optional secondary email fallback ONLY if WhatsApp & SMS failed or were unavailable
  const cleanEmail = (params.fallbackEmail || "").trim().toLowerCase();
  if (cleanEmail && cleanEmail.includes("@") && params.fallbackHtml) {
    const emailRes = await enqueueAndDispatchNotification({
      channel: "EMAIL",
      templateKey: `${params.templateKey}_EMAIL_FALLBACK`,
      scopeKey: `${cleanEmail}:${Date.now()}:${crypto.randomBytes(3).toString("hex")}`,
      recipient: cleanEmail,
      subject: params.subject,
      html: params.fallbackHtml,
      isOtp: true,
      metadata: params.metadata,
    });
    if (emailRes.success && emailRes.status === "SENT") {
      return {
        success: true,
        deliveredChannel: "EMAIL",
        provider: "EMAIL_FALLBACK",
      };
    }
    if (emailRes.error) errors.push(`EMAIL: ${emailRes.error}`);
  }

  return {
    success: false,
    error: errors.join(" | ") || "No OTP delivery channel succeeded.",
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

  const payload = (row.payloadJson || {}) as { html?: string; text?: string; redactedOtp?: boolean };
  if (payload.redactedOtp) {
    return { success: false, status: "EXPIRED_OTP", error: "OTP messages cannot be retried asynchronously." };
  }

  const html = payload.html || "<p>Word of Faith Schools Notification</p>";
  const text = payload.text || htmlToPlainText(html);

  try {
    let ok = false;
    let providerMsgId: string | null = null;
    let errMsg = "Retry send failed";

    if (row.channel === "WHATSAPP") {
      const wa = await sendWhatsAppMessage({ phone: row.recipient, text });
      ok = wa.success;
      providerMsgId = wa.messageId || null;
      if (wa.error) errMsg = wa.error;
    } else if (row.channel === "SMS") {
      const sms = await sendSmsMessage({ phone: row.recipient, text, isOtp: false });
      ok = sms.success;
      providerMsgId = sms.messageId || null;
      if (sms.error) errMsg = sms.error;
    } else {
      const res = await sendEmail({
        to: row.recipient,
        subject: row.subject || "Word of Faith Schools Portal Notification",
        html,
      });
      ok = Boolean(res?.success);
      providerMsgId = res && "messageId" in res && res.messageId ? String(res.messageId) : null;
      if (!ok && res && "error" in res && res.error) errMsg = String(res.error);
    }

    const nextAttempt = row.attemptCount + 1;
    if (ok) {
      await prisma.notificationDelivery.update({
        where: { id: row.id },
        data: {
          status: "SENT",
          attemptCount: nextAttempt,
          providerMsgId,
          lastError: null,
          sentAt: new Date(),
          nextRetryAt: null,
        },
      });
      return { success: true, status: "SENT" };
    }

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
