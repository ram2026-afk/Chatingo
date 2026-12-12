import { after } from "next/server";
import { sendNotification, setVapidDetails } from "web-push";
import { HttpError } from "@/lib/errors";
import { supabaseAdmin } from "@/lib/supabase";
import type {
  NotificationFeed,
  NotificationItem,
  NotificationKind,
  PageActor,
} from "@/lib/types";

export const ADMIN_RECIPIENT = "admin";

const EMAIL_KINDS: NotificationKind[] = ["page_message"];
const FEED_LIMIT = 30;
const BODY_LIMIT = 280;

type NotificationRow = {
  id: string;
  recipient: string;
  kind: NotificationKind;
  conversation_id: string | null;
  title: string;
  body: string;
  url: string;
  count: number;
  read_at: string | null;
  emailed_at: string | null;
  created_at: string;
  updated_at: string;
};

type SettingsRow = {
  recipient: string;
  email_enabled: boolean;
};

type PushRow = {
  endpoint: string;
  recipient: string;
  p256dh: string;
  auth: string;
};

export type NotifyEvent = {
  kind: NotificationKind;
  recipients: string[];
  conversationId: string;
  title: string;
  body: string;
  url: string;
};

type DbError = { message?: string; code?: string } | null;

function db() {
  return supabaseAdmin();
}

function missingTables(error: DbError) {
  const text = `${error?.code ?? ""} ${error?.message ?? ""}`.toLowerCase();
  return (
    text.includes("pgrst205") ||
    text.includes("schema cache") ||
    text.includes("notification") ||
    text.includes("push_subscriptions")
  );
}

function throwIf(error: DbError) {
  if (!error) return;
  if (missingTables(error)) {
    throw new HttpError(
      503,
      "Notification tables are missing. Run supabase/notifications.sql in the Supabase SQL editor.",
    );
  }
  console.error(error);
  throw new HttpError(500, "Something went wrong.");
}

export function recipientFor(actor: PageActor) {
  if (actor.role === "admin") return ADMIN_RECIPIENT;
  if (!actor.accountId) throw new HttpError(401, "Sign in required.");
  return actor.accountId;
}

function clip(text: string) {
  const flat = text.trim().replace(/\s+/g, " ");
  return flat.length > BODY_LIMIT ? `${flat.slice(0, BODY_LIMIT - 1)}…` : flat;
}

function appUrl(path: string) {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  const base = configured || (vercel ? `https://${vercel}` : "");
  return base ? new URL(path, base).toString() : path;
}

function itemDto(row: NotificationRow): NotificationItem {
  return {
    id: row.id,
    kind: row.kind,
    conversationId: row.conversation_id,
    title: row.title,
    body: row.body,
    url: row.url,
    count: row.count,
    read: Boolean(row.read_at),
    updatedAt: row.updated_at,
  };
}

export function notifyAfterResponse(build: () => Promise<NotifyEvent | null>) {
  after(async () => {
    try {
      const event = await build();
      if (event) await deliver(event);
    } catch (error) {
      console.error("Could not send notifications.", error);
    }
  });
}

async function deliver(event: NotifyEvent) {
  const recipients = [...new Set(event.recipients.filter(Boolean))];
  const clipped = { ...event, body: clip(event.body) };
  await Promise.all(
    recipients.map(async (recipient) => {
      const row = await saveNotification(recipient, clipped);
      await Promise.all([
        sendPush(recipient, clipped).catch((error) =>
          console.error("Push failed.", error),
        ),
        sendEmailOnce(recipient, row, clipped).catch((error) =>
          console.error("Email failed.", error),
        ),
      ]);
    }),
  );
}

async function saveNotification(recipient: string, event: NotifyEvent) {
  const now = new Date().toISOString();
  const { data: existing, error } = await db()
    .from("notifications")
    .select("*")
    .eq("recipient", recipient)
    .eq("kind", event.kind)
    .eq("conversation_id", event.conversationId)
    .is("read_at", null)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  throwIf(error);
  if (existing) {
    const row = existing as NotificationRow;
    const { data, error: updateError } = await db()
      .from("notifications")
      .update({
        title: event.title,
        body: event.body,
        url: event.url,
        count: row.count + 1,
        updated_at: now,
      })
      .eq("id", row.id)
      .select("*")
      .single();
    throwIf(updateError);
    return data as NotificationRow;
  }
  const { data, error: insertError } = await db()
    .from("notifications")
    .insert({
      recipient,
      kind: event.kind,
      conversation_id: event.conversationId,
      title: event.title,
      body: event.body,
      url: event.url,
      created_at: now,
      updated_at: now,
    })
    .select("*")
    .single();
  throwIf(insertError);
  return data as NotificationRow;
}

async function readSettings(recipient: string): Promise<SettingsRow> {
  const fallback = { recipient, email_enabled: true };
  const { data, error } = await db()
    .from("notification_settings")
    .select("*")
    .eq("recipient", recipient)
    .maybeSingle();
  if (error && missingTables(error)) return fallback;
  throwIf(error);
  return (data as SettingsRow | null) ?? fallback;
}

async function emailFor(recipient: string) {
  if (recipient === ADMIN_RECIPIENT) {
    return process.env.ADMIN_EMAIL?.trim() || null;
  }
  const { data, error } = await db()
    .from("profiles")
    .select("email")
    .eq("id", recipient)
    .maybeSingle();
  throwIf(error);
  return (data?.email as string | undefined) ?? null;
}

function emailConfig() {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  const templateId = process.env.RESEND_TEMPLATE_ID?.trim() || null;
  return apiKey && from ? { apiKey, from, templateId } : null;
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function emailContent(event: NotifyEvent) {
  const link = appUrl(event.url);
  const footer =
    "You got this because a page replied to you on Chat-in-go. Turn these emails off from the bell menu.";
  const text = `${event.title}\n\n${event.body}\n\nOpen chat: ${link}\n\n${footer}`;
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111111">
<p style="margin:0 0 8px;font-size:13px;color:#5a5a5a">Chat-in-go</p>
<h1 style="margin:0 0 12px;font-size:18px;line-height:1.35">${escapeHtml(event.title)}</h1>
<p style="margin:0 0 20px;font-size:15px;line-height:1.5;white-space:pre-wrap">${escapeHtml(event.body)}</p>
<a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:#1b4332;color:#ffffff;font-weight:600;text-decoration:none">Open chat</a>
<p style="margin:24px 0 0;font-size:12px;color:#5a5a5a">${escapeHtml(footer)}</p>
</div>`;
  return { subject: event.title, text, html };
}

async function sendEmail(to: string, event: NotifyEvent) {
  const config = emailConfig();
  if (!config) return false;
  const { subject, text, html } = emailContent(event);
  // Resend inserts template variables with {{{ }}}, which does not escape HTML.
  const content = config.templateId
    ? {
        template: {
          id: config.templateId,
          variables: {
            PAGE_NAME: escapeHtml(event.title),
            MESSAGE: escapeHtml(event.body),
            CHAT_URL: escapeHtml(appUrl(event.url)),
          },
        },
      }
    : { text, html };
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: config.from, to: [to], subject, ...content }),
  });
  if (!response.ok) {
    console.error("Resend rejected the email.", response.status, await response.text());
    return false;
  }
  return true;
}

async function sendEmailOnce(
  recipient: string,
  row: NotificationRow,
  event: NotifyEvent,
) {
  if (!EMAIL_KINDS.includes(event.kind)) return;
  if (row.emailed_at || !emailConfig()) return;
  const settings = await readSettings(recipient);
  if (!settings.email_enabled) return;
  const to = await emailFor(recipient);
  if (!to) return;
  const { data: claimed, error } = await db()
    .from("notifications")
    .update({ emailed_at: new Date().toISOString() })
    .eq("id", row.id)
    .is("emailed_at", null)
    .select("id");
  throwIf(error);
  if (!claimed?.length) return;
  if (await sendEmail(to, event)) return;
  await db().from("notifications").update({ emailed_at: null }).eq("id", row.id);
}

let pushReady: boolean | null = null;

function pushKeys() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  const admin = process.env.ADMIN_EMAIL?.trim();
  const subject =
    process.env.VAPID_SUBJECT?.trim() ||
    (admin ? `mailto:${admin}` : appUrl("/"));
  return { publicKey, privateKey, subject };
}

function configurePush() {
  if (pushReady !== null) return pushReady;
  const keys = pushKeys();
  if (!keys) return (pushReady = false);
  try {
    setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);
    pushReady = true;
  } catch (error) {
    console.error("Push keys are invalid.", error);
    pushReady = false;
  }
  return pushReady;
}

async function sendPush(recipient: string, event: NotifyEvent) {
  if (!configurePush()) return;
  const { data, error } = await db()
    .from("push_subscriptions")
    .select("*")
    .eq("recipient", recipient);
  throwIf(error);
  const payload = JSON.stringify({
    title: event.title,
    body: event.body,
    url: event.url,
    tag: event.conversationId,
  });
  await Promise.all(
    ((data ?? []) as PushRow[]).map(async (row) => {
      try {
        await sendNotification(
          { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
          payload,
          { TTL: 60 * 60 * 24, urgency: "high" },
        );
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await db().from("push_subscriptions").delete().eq("endpoint", row.endpoint);
          return;
        }
        console.error("Push delivery failed.", error);
      }
    }),
  );
}

export async function notificationFeed(recipient: string): Promise<NotificationFeed> {
  const base = {
    emailAvailable: Boolean(emailConfig()) && recipient !== ADMIN_RECIPIENT,
    pushKey: pushKeys()?.publicKey ?? null,
  };
  const [list, unread] = await Promise.all([
    db()
      .from("notifications")
      .select("*")
      .eq("recipient", recipient)
      .order("updated_at", { ascending: false })
      .limit(FEED_LIMIT),
    db()
      .from("notifications")
      .select("*", { count: "exact", head: true })
      .eq("recipient", recipient)
      .is("read_at", null),
  ]);
  const error = list.error ?? unread.error;
  if (error && missingTables(error)) {
    return {
      ...base,
      items: [],
      unreadCount: 0,
      emailEnabled: true,
      needsSetup: true,
    };
  }
  throwIf(error);
  const settings = await readSettings(recipient);
  return {
    ...base,
    items: ((list.data ?? []) as NotificationRow[]).map(itemDto),
    unreadCount: unread.count ?? 0,
    emailEnabled: settings.email_enabled,
    needsSetup: false,
  };
}

export async function markNotificationsRead(recipient: string, ids: string[] | null) {
  let query = db()
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("recipient", recipient)
    .is("read_at", null);
  if (ids) {
    if (ids.length === 0) return;
    query = query.in("id", ids);
  }
  const { error } = await query;
  throwIf(error);
}

export async function markConversationNotificationsRead(
  conversationId: string,
  kinds: NotificationKind[],
  recipient?: string,
) {
  let query = db()
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("conversation_id", conversationId)
    .in("kind", kinds)
    .is("read_at", null);
  if (recipient) query = query.eq("recipient", recipient);
  const { error } = await query;
  if (error && missingTables(error)) return;
  throwIf(error);
}

export async function setEmailEnabled(recipient: string, enabled: boolean) {
  const { error } = await db()
    .from("notification_settings")
    .upsert({ recipient, email_enabled: enabled }, { onConflict: "recipient" });
  throwIf(error);
}

function readSubscription(value: unknown) {
  const input = value as {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  } | null;
  const endpoint = input?.endpoint;
  const p256dh = input?.keys?.p256dh;
  const auth = input?.keys?.auth;
  if (
    typeof endpoint !== "string" ||
    !endpoint.startsWith("https://") ||
    endpoint.length > 1000 ||
    typeof p256dh !== "string" ||
    typeof auth !== "string" ||
    p256dh.length > 200 ||
    auth.length > 100
  ) {
    throw new HttpError(400, "This device could not be registered.");
  }
  return { endpoint, p256dh, auth };
}

export async function savePushSubscription(recipient: string, value: unknown) {
  const subscription = readSubscription(value);
  const { error } = await db()
    .from("push_subscriptions")
    .upsert({ ...subscription, recipient }, { onConflict: "endpoint" });
  throwIf(error);
}

export async function deletePushSubscription(recipient: string, endpoint: unknown) {
  if (typeof endpoint !== "string" || !endpoint) return;
  const { error } = await db()
    .from("push_subscriptions")
    .delete()
    .eq("recipient", recipient)
    .eq("endpoint", endpoint);
  throwIf(error);
}

export async function pruneNotifications(cutoff: string) {
  const { error } = await db()
    .from("notifications")
    .delete()
    .lt("updated_at", cutoff);
  if (error && !missingTables(error)) console.error(error);
}
