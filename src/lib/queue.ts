import { enqueueAndDispatchNotification } from './notifications';

// Durable notification queue wrapper backed by NotificationDelivery + inline dispatch
export const emailQueue = {
  add: async (
    jobName: string,
    data: { to: string; subject: string; html: string; scopeKey?: string; eventId?: string }
  ) => {
    return await enqueueAndDispatchNotification({
      eventId: data.eventId || null,
      templateKey: jobName || 'GENERIC_EMAIL',
      recipient: data.to,
      subject: data.subject,
      html: data.html,
      scopeKey: data.scopeKey,
    });
  },
};

// Stub for payment queue — Paystack webhook + Bursar ledger are authoritative
export const paymentQueue = {
  add: async (_jobName: string, _data: unknown) => {
    // Extend only via audited webhook/ledger pipeline
  },
};
