import { connection } from "next/server";
import { LIMITS } from "@/lib/constants";
import { HttpError } from "@/lib/errors";
import { supabaseAdmin } from "@/lib/supabase";

const BATCH_CONCURRENCY = 5;

export type BroadcastAttachment = {
  filename: string;
  contentType: string;
  content: string;
  size: number;
};

export type BroadcastResult = {
  total: number;
  sent: number;
  failed: number;
};

function emailConfig() {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  return apiKey && from ? { apiKey, from } : null;
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cleanSubject(value: unknown) {
  if (typeof value !== "string") {
    throw new HttpError(400, "Subject is required.");
  }
  const subject = value.trim().replace(/\s+/g, " ");
  if (subject.length < 1 || subject.length > LIMITS.emailSubject) {
    throw new HttpError(
      400,
      `Subject must be 1–${LIMITS.emailSubject} characters.`,
    );
  }
  return subject;
}

function cleanBody(value: unknown) {
  if (typeof value !== "string") {
    throw new HttpError(400, "Message is required.");
  }
  const body = value.trim();
  if (body.length < 1 || body.length > LIMITS.emailBody) {
    throw new HttpError(
      400,
      `Message must be 1–${LIMITS.emailBody} characters.`,
    );
  }
  return body;
}

function appUrl(path: string) {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  const base = configured || (vercel ? `https://${vercel}` : "");
  return base ? new URL(path, base).toString() : path;
}

function pageJoinUrl(slug: string) {
  return appUrl(`/p/${encodeURIComponent(slug)}`);
}

function pageEmailHtml(
  pageName: string,
  subject: string,
  body: string,
  joinUrl: string,
) {
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#111111">
<p style="margin:0 0 8px;font-size:13px;color:#5a5a5a">${escapeHtml(pageName)} · Chat-in-go</p>
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.35">${escapeHtml(subject)}</h1>
<p style="margin:0;font-size:15px;line-height:1.55;white-space:pre-wrap">${escapeHtml(body)}</p>
<p style="margin:24px 0 0;font-size:14px;line-height:1.5">
<a href="${escapeHtml(joinUrl)}" style="display:inline-block;padding:10px 16px;border-radius:10px;background:#1f5c45;color:#ffffff;text-decoration:none;font-weight:600">Open chat with ${escapeHtml(pageName)}</a>
</p>
<p style="margin:12px 0 0;font-size:12px;line-height:1.5;color:#5a5a5a;word-break:break-all">
Or join here: <a href="${escapeHtml(joinUrl)}" style="color:#1f5c45">${escapeHtml(joinUrl)}</a>
</p>
<p style="margin:28px 0 0;font-size:12px;color:#5a5a5a">Sent by ${escapeHtml(pageName)} on Chat-in-go.</p>
</div>`;
}

const ALLOWED_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "text/plain",
  "text/csv",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/zip",
]);

function safeFilename(name: string) {
  const cleaned = name
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return cleaned || "attachment";
}

export async function readBroadcastAttachment(
  file: File | null,
): Promise<BroadcastAttachment | null> {
  if (!file || file.size < 1) return null;
  if (file.size > LIMITS.emailAttachmentBytes) {
    throw new HttpError(
      400,
      `Attachment must be ${Math.round(LIMITS.emailAttachmentBytes / (1024 * 1024))} MB or smaller.`,
    );
  }
  const type = file.type || "application/octet-stream";
  if (!ALLOWED_TYPES.has(type)) {
    throw new HttpError(
      400,
      "Use a PDF, image, Word, Excel, CSV, text, or ZIP file.",
    );
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  return {
    filename: safeFilename(file.name),
    contentType: type,
    content: buffer.toString("base64"),
    size: file.size,
  };
}

async function requirePage(pageId: string) {
  const { data, error } = await supabaseAdmin()
    .from("pages")
    .select("id, name, slug")
    .eq("id", pageId)
    .maybeSingle();
  if (error) {
    console.error(error);
    throw new HttpError(500, "Could not load this page.");
  }
  if (!data) throw new HttpError(404, "Page not found.");
  return data as { id: string; name: string; slug: string };
}

async function listPageCustomerEmails(pageId: string) {
  const { data: conversations, error } = await supabaseAdmin()
    .from("conversations")
    .select("user_id")
    .eq("page_id", pageId)
    .not("user_id", "is", null);
  if (error) {
    console.error(error);
    throw new HttpError(500, "Could not load customers.");
  }
  const userIds = [
    ...new Set(
      (conversations ?? [])
        .map((row) => (row.user_id as string | null)?.trim() ?? "")
        .filter(Boolean),
    ),
  ];
  if (userIds.length === 0) return [];

  const emails: string[] = [];
  const chunkSize = 100;
  for (let index = 0; index < userIds.length; index += chunkSize) {
    const chunk = userIds.slice(index, index + chunkSize);
    const { data: profiles, error: profileError } = await supabaseAdmin()
      .from("profiles")
      .select("email")
      .in("id", chunk);
    if (profileError) {
      console.error(profileError);
      throw new HttpError(500, "Could not load customers.");
    }
    for (const row of profiles ?? []) {
      const email = (row.email as string | null)?.trim().toLowerCase() ?? "";
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) emails.push(email);
    }
  }

  return [...new Set(emails)];
}

export async function countPageCustomerEmails(pageId: string) {
  await connection();
  await requirePage(pageId);
  const emails = await listPageCustomerEmails(pageId);
  return {
    recipientCount: emails.length,
    emailConfigured: Boolean(emailConfig()),
  };
}

async function sendOne(
  config: { apiKey: string; from: string },
  to: string,
  pageName: string,
  joinUrl: string,
  subject: string,
  body: string,
  attachment: BroadcastAttachment | null,
) {
  const payload: Record<string, unknown> = {
    from: config.from,
    to: [to],
    subject,
    text: `${body}\n\nOpen chat with ${pageName}:\n${joinUrl}\n\n— ${pageName} on Chat-in-go`,
    html: pageEmailHtml(pageName, subject, body, joinUrl),
  };
  if (attachment) {
    payload.attachments = [
      {
        filename: attachment.filename,
        content: attachment.content,
        content_type: attachment.contentType,
      },
    ];
  }
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    console.error(
      "Page customer email failed.",
      to,
      response.status,
      await response.text(),
    );
    return false;
  }
  return true;
}

export async function sendPageCustomerEmail(input: {
  pageId: string;
  subject: unknown;
  body: unknown;
  attachment: BroadcastAttachment | null;
}): Promise<BroadcastResult> {
  await connection();
  const config = emailConfig();
  if (!config) {
    throw new HttpError(
      503,
      "Email is not configured. Add RESEND_API_KEY and EMAIL_FROM.",
    );
  }
  const page = await requirePage(input.pageId);
  const subject = cleanSubject(input.subject);
  const body = cleanBody(input.body);
  const joinUrl = pageJoinUrl(page.slug);
  const recipients = await listPageCustomerEmails(page.id);
  if (recipients.length === 0) {
    throw new HttpError(400, "This page has no customers with email yet.");
  }

  let sent = 0;
  let failed = 0;
  for (let index = 0; index < recipients.length; index += BATCH_CONCURRENCY) {
    const slice = recipients.slice(index, index + BATCH_CONCURRENCY);
    const results = await Promise.all(
      slice.map((email) =>
        sendOne(
          config,
          email,
          page.name,
          joinUrl,
          subject,
          body,
          input.attachment,
        ),
      ),
    );
    for (const ok of results) {
      if (ok) sent += 1;
      else failed += 1;
    }
  }

  return { total: recipients.length, sent, failed };
}
