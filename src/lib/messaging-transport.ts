import { sanitizeEmailHeader } from "./security";

export type OtpDeliveryPreference = "AUTO" | "WHATSAPP" | "SMS";
export type MessagingChannel = "WHATSAPP" | "SMS" | "EMAIL";

const PLACEHOLDER_PHONES = new Set(["08000000000", "2348000000000", "00000000000", "0000000000"]);

/**
 * Normalizes a Nigerian or international phone number into canonical digits without `+`
 * (e.g., `0803 123 4567` -> `2348031234567`, `+2348031234567` -> `2348031234567`).
 * Returns `""` if empty, malformed, or placeholder.
 */
export function normalizeMessagingPhone(phone?: string | null): string {
  const raw = String(phone || "").trim();
  if (!raw) return "";
  let digits = raw.replace(/\D/g, "");
  if (!digits || PLACEHOLDER_PHONES.has(digits)) return "";

  if (digits.startsWith("2340") && digits.length === 14) {
    digits = `234${digits.slice(4)}`;
  } else if (digits.startsWith("0") && digits.length === 11) {
    digits = `234${digits.slice(1)}`;
  } else if (/^[789]\d{9}$/.test(digits)) {
    digits = `234${digits}`;
  }

  if (digits.length < 10 || digits.length > 15) return "";
  if (/^(\d)\1+$/.test(digits)) return "";
  return digits;
}

/**
 * Builds common formatting candidates (`234...`, `+234...`, `0...`, raw) for DB lookups
 * so users searching by `0803...` match records saved as `234803...` or `+234803...`.
 */
export function buildPhoneLookupCandidates(rawPhone?: string | null): string[] {
  const candidates = new Set<string>();
  const trimmed = String(rawPhone || "").trim();
  if (trimmed) candidates.add(trimmed);

  const digits = normalizeMessagingPhone(trimmed);
  if (digits) {
    candidates.add(digits);
    candidates.add(`+${digits}`);
    if (digits.startsWith("234") && digits.length === 13) {
      candidates.add(`0${digits.slice(3)}`);
    }
  }
  return Array.from(candidates);
}

/**
 * Checks if raw input looks like a phone number rather than an email or WOFS Student ID.
 */
export function looksLikePhoneIdentifier(identifier?: string | null): boolean {
  const trimmed = String(identifier || "").trim();
  if (!trimmed || trimmed.includes("@") || /^WOFS-/i.test(trimmed)) return false;
  return normalizeMessagingPhone(trimmed).length >= 10;
}

export function maskMessagingPhone(phone?: string | null): string | null {
  const digits = normalizeMessagingPhone(phone);
  if (!digits) return null;
  if (digits.startsWith("234") && digits.length === 13) {
    return `+234 ${digits.slice(3, 6)} **** ${digits.slice(-3)}`;
  }
  return `+${digits.slice(0, 3)}****${digits.slice(-3)}`;
}

export function buildWhatsAppDeepLink(phone?: string | null, message?: string): string | null {
  const formattedPhone = normalizeMessagingPhone(phone);
  if (!formattedPhone) return null;
  const text = (message || "").trim();
  return text
    ? `https://wa.me/${formattedPhone}?text=${encodeURIComponent(text)}`
    : `https://wa.me/${formattedPhone}`;
}

export function buildSmsDeepLink(phone?: string | null, message?: string): string | null {
  const formattedPhone = normalizeMessagingPhone(phone);
  if (!formattedPhone) return null;
  const text = (message || "").trim();
  return text ? `sms:+${formattedPhone}?body=${encodeURIComponent(text)}` : `sms:+${formattedPhone}`;
}

export function getTermiiBaseUrl(): string {
  const raw = (process.env.TERMII_BASE_URL || "https://api.ng.termii.com").trim();
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return withScheme.replace(/\/+$/, "");
}

export function getMessagingGatewayStatus() {
  const metaToken = process.env.WHATSAPP_API_TOKEN?.trim() || "";
  const metaPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || "";
  const metaTemplateName = process.env.WHATSAPP_AUTH_TEMPLATE_NAME?.trim() || "";
  const termiiKey = process.env.TERMII_API_KEY?.trim() || "";
  const twilioSid = process.env.TWILIO_ACCOUNT_SID?.trim() || "";
  const twilioToken = process.env.TWILIO_AUTH_TOKEN?.trim() || "";
  const twilioFrom = process.env.TWILIO_FROM_NUMBER?.trim() || "";

  const metaWhatsAppConfigured = Boolean(metaToken && metaPhoneId);
  const termiiConfigured = Boolean(termiiKey);
  const twilioConfigured = Boolean(twilioSid && twilioToken && twilioFrom);

  return {
    metaWhatsAppConfigured,
    metaTemplateConfigured: Boolean(metaWhatsAppConfigured && metaTemplateName),
    termiiConfigured,
    termiiBaseUrl: getTermiiBaseUrl(),
    termiiSenderId: (process.env.TERMII_SENDER_ID || "WOFSchools").trim(),
    termiiOtpChannel: (process.env.TERMII_OTP_CHANNEL || "dnd").trim(),
    twilioConfigured,
    whatsAppConfigured: metaWhatsAppConfigured || termiiConfigured,
    smsConfigured: termiiConfigured || twilioConfigured,
    anyMessagingConfigured: metaWhatsAppConfigured || termiiConfigured || twilioConfigured,
  };
}

async function postJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown> | URLSearchParams,
  timeoutMs = 10_000
): Promise<{ ok: boolean; status: number; rawText: string; json: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const isForm = body instanceof URLSearchParams;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": isForm
          ? "application/x-www-form-urlencoded"
          : "application/json",
      },
      body: isForm ? body.toString() : JSON.stringify(body),
      signal: controller.signal,
    });
    const rawText = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(rawText);
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, rawText, json };
  } finally {
    clearTimeout(timer);
  }
}

export interface WhatsAppSendResult {
  success: boolean;
  provider?: "META_CLOUD" | "TERMII_WHATSAPP";
  messageId?: string;
  whatsappUrl: string | null;
  formattedPhone: string;
  error?: string;
}

/**
 * Dispatches a WhatsApp message via Meta WhatsApp Cloud API (approved Authentication template
 * when `otpCode` + `WHATSAPP_AUTH_TEMPLATE_NAME` are present, or freeform text within 24h window)
 * or falls back to Termii WhatsApp API (`channel: "whatsapp"`).
 */
export async function sendWhatsAppMessage(params: {
  phone: string;
  text: string;
  otpCode?: string;
}): Promise<WhatsAppSendResult> {
  const formattedPhone = normalizeMessagingPhone(params.phone);
  const cleanText = String(params.text || "").trim().slice(0, 1000);
  const whatsappUrl = buildWhatsAppDeepLink(formattedPhone, cleanText);

  if (!formattedPhone) {
    return {
      success: false,
      whatsappUrl: null,
      formattedPhone: "",
      error: "Invalid phone number for WhatsApp delivery.",
    };
  }

  const errors: string[] = [];

  // 1. Meta WhatsApp Cloud API
  const whatsappToken = process.env.WHATSAPP_API_TOKEN?.trim();
  const whatsappPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const authTemplate = process.env.WHATSAPP_AUTH_TEMPLATE_NAME?.trim();
  const templateLang = process.env.WHATSAPP_AUTH_TEMPLATE_LANG?.trim() || "en_US";

  if (whatsappToken && whatsappPhoneId) {
    const endpoint = `https://graph.facebook.com/v19.0/${whatsappPhoneId}/messages`;
    const authHeaders = { Authorization: `Bearer ${whatsappToken}` };

    if (params.otpCode && authTemplate) {
      try {
        const res = await postJsonWithTimeout(endpoint, authHeaders, {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: formattedPhone,
          type: "template",
          template: {
            name: authTemplate,
            language: { code: templateLang },
            components: [
              {
                type: "body",
                parameters: [{ type: "text", text: params.otpCode }],
              },
              {
                type: "button",
                sub_type: "url",
                index: "0",
                parameters: [{ type: "text", text: params.otpCode }],
              },
            ],
          },
        });
        if (res.ok) {
          const msgId = res.json?.messages?.[0]?.id;
          return {
            success: true,
            provider: "META_CLOUD",
            messageId: msgId ? String(msgId) : undefined,
            whatsappUrl,
            formattedPhone,
          };
        }
        errors.push(`Meta template HTTP ${res.status}: ${res.rawText.slice(0, 180)}`);
      } catch (err: unknown) {
        errors.push(
          `Meta template error: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    try {
      const res = await postJsonWithTimeout(endpoint, authHeaders, {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: formattedPhone,
        type: "text",
        text: { preview_url: false, body: cleanText },
      });
      if (res.ok) {
        const msgId = res.json?.messages?.[0]?.id;
        return {
          success: true,
          provider: "META_CLOUD",
          messageId: msgId ? String(msgId) : undefined,
          whatsappUrl,
          formattedPhone,
        };
      }
      errors.push(`Meta text HTTP ${res.status}: ${res.rawText.slice(0, 180)}`);
    } catch (err: unknown) {
      errors.push(`Meta text error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 2. Termii WhatsApp API
  const termiiKey = process.env.TERMII_API_KEY?.trim();
  if (termiiKey) {
    try {
      const res = await postJsonWithTimeout(`${getTermiiBaseUrl()}/api/sms/send`, {}, {
        to: formattedPhone,
        from:
          process.env.TERMII_WHATSAPP_SENDER_ID?.trim() ||
          process.env.TERMII_SENDER_ID?.trim() ||
          "WOFSchools",
        sms: cleanText,
        type: "plain",
        channel: "whatsapp",
        api_key: termiiKey,
      });
      if (res.ok) {
        const msgId = res.json?.message_id || res.json?.message_id_str;
        return {
          success: true,
          provider: "TERMII_WHATSAPP",
          messageId: msgId ? String(msgId) : undefined,
          whatsappUrl,
          formattedPhone,
        };
      }
      errors.push(`Termii WhatsApp HTTP ${res.status}: ${res.rawText.slice(0, 180)}`);
    } catch (err: unknown) {
      errors.push(
        `Termii WhatsApp error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return {
    success: false,
    whatsappUrl,
    formattedPhone,
    error:
      errors.length > 0
        ? errors.join(" | ")
        : "WhatsApp gateway credentials (WHATSAPP_API_TOKEN / TERMII_API_KEY) are not configured.",
  };
}

export interface SmsSendResult {
  success: boolean;
  provider?: "TERMII_SMS" | "TWILIO_SMS";
  messageId?: string;
  smsUrl: string | null;
  formattedPhone: string;
  error?: string;
}

/**
 * Dispatches an SMS message via Termii (defaulting to Nigerian DND-bypass `dnd` channel
 * for OTP verification codes so MTN/Airtel/Glo/9mobile subscribers always receive OTPs)
 * or Twilio REST API as backup.
 */
export async function sendSmsMessage(params: {
  phone: string;
  text: string;
  isOtp?: boolean;
}): Promise<SmsSendResult> {
  const formattedPhone = normalizeMessagingPhone(params.phone);
  const cleanText = String(params.text || "").trim().slice(0, 480);
  const smsUrl = buildSmsDeepLink(formattedPhone, cleanText);

  if (!formattedPhone) {
    return {
      success: false,
      smsUrl: null,
      formattedPhone: "",
      error: "Invalid phone number for SMS delivery.",
    };
  }

  const errors: string[] = [];

  // 1. Termii SMS Gateway
  const termiiKey = process.env.TERMII_API_KEY?.trim();
  if (termiiKey) {
    const primaryChannel = params.isOtp
      ? process.env.TERMII_OTP_CHANNEL?.trim() || "dnd"
      : process.env.TERMII_SMS_CHANNEL?.trim() || "generic";
    const channelsToTry =
      primaryChannel === "dnd" ? ["dnd", "generic"] : [primaryChannel];

    for (const ch of channelsToTry) {
      try {
        const res = await postJsonWithTimeout(`${getTermiiBaseUrl()}/api/sms/send`, {}, {
          to: formattedPhone,
          from: process.env.TERMII_SENDER_ID?.trim() || "WOFSchools",
          sms: cleanText,
          type: "plain",
          channel: ch,
          api_key: termiiKey,
        });
        if (res.ok) {
          const msgId = res.json?.message_id || res.json?.message_id_str;
          return {
            success: true,
            provider: "TERMII_SMS",
            messageId: msgId ? String(msgId) : undefined,
            smsUrl,
            formattedPhone,
          };
        }
        errors.push(`Termii SMS (${ch}) HTTP ${res.status}: ${res.rawText.slice(0, 180)}`);
      } catch (err: unknown) {
        errors.push(
          `Termii SMS (${ch}) error: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  // 2. Twilio SMS REST API backup
  const twilioSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const twilioToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  const twilioFrom = process.env.TWILIO_FROM_NUMBER?.trim();
  if (twilioSid && twilioToken && twilioFrom) {
    try {
      const form = new URLSearchParams({
        To: `+${formattedPhone}`,
        From: twilioFrom,
        Body: cleanText,
      });
      const basicAuth = Buffer.from(`${twilioSid}:${twilioToken}`).toString("base64");
      const res = await postJsonWithTimeout(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilioSid)}/Messages.json`,
        { Authorization: `Basic ${basicAuth}` },
        form
      );
      if (res.ok) {
        return {
          success: true,
          provider: "TWILIO_SMS",
          messageId: res.json?.sid ? String(res.json.sid) : undefined,
          smsUrl,
          formattedPhone,
        };
      }
      errors.push(`Twilio HTTP ${res.status}: ${res.rawText.slice(0, 180)}`);
    } catch (err: unknown) {
      errors.push(`Twilio error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    success: false,
    smsUrl,
    formattedPhone,
    error:
      errors.length > 0
        ? errors.join(" | ")
        : "SMS gateway credentials (TERMII_API_KEY or TWILIO_ACCOUNT_SID) are not configured.",
  };
}

export function buildOtpSmsAndWhatsAppMessage(params: {
  purpose: "REGISTRATION_CLAIM" | "PASSWORD_RESET" | "STAFF_ONBOARDING";
  otpCode: string;
  studentName?: string;
  admissionNo?: string;
}): string {
  const safeStudent = sanitizeEmailHeader(params.studentName || "", 80);
  const safeId = sanitizeEmailHeader(params.admissionNo || "", 40);
  if (params.purpose === "PASSWORD_RESET") {
    return `Word of Faith Schools: Your 6-digit password reset OTP is ${params.otpCode}. Valid for 15 minutes. Do not share this code with anyone.`;
  }
  if (params.purpose === "STAFF_ONBOARDING") {
    return `Word of Faith Schools: Your 6-digit staff portal verification code is ${params.otpCode}. Valid for 15 minutes. Do not share this code.`;
  }
  const target = [safeStudent, safeId ? `(${safeId})` : ""].filter(Boolean).join(" ");
  return `Word of Faith Schools: Your 6-digit portal verification OTP${target ? ` for ${target}` : ""} is ${params.otpCode}. Expires in 15 mins. Never share this code.`;
}
