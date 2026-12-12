import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { after, connection } from "next/server";
import { LIMITS, SESSION_SECONDS, type AccountRole } from "@/lib/constants";
import { HttpError } from "@/lib/errors";
import { adminCredentials, supabaseAdmin, supabaseAuthClient } from "@/lib/supabase";
import {
  decodeChatBody,
  encodeChatPayload,
  messagePreview,
  toggleReaction,
  type MessageFields,
} from "@/lib/chat-media";
import {
  ADMIN_RECIPIENT,
  markConversationNotificationsRead,
  notifyAfterResponse,
  recipientFor,
  pruneNotifications,
} from "@/lib/notify";
import {
  cleanReferralCode,
  referralCodeFromUserId,
  userIdFromReferralCode,
} from "@/lib/referral";
import {
  retainedFrom,
  retentionNotice,
  zonedDayKey,
} from "@/lib/retention";
import type {
  ChatAction,
  ChatActor,
  ChatMessage,
  JoinStatus,
  PageActor,
  PublicPage,
  SessionInfo,
  StaffMember,
} from "@/lib/types";

export { HttpError, errorResponse } from "@/lib/errors";

type PageRow = {
  id: string;
  name: string;
  slug: string;
  welcome: string;
  image_url?: string | null;
  created_at: string;
};

type ImageUpload = {
  type: string;
  size: number;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

type ConversationRow = {
  id: string;
  page_id: string;
  visitor_name: string;
  visitor_token: string;
  user_id: string | null;
  referred_by?: string | null;
  status?: JoinStatus | null;
  admin_read_at: string | null;
  user_read_at: string | null;
  created_at: string;
  updated_at: string;
};

type MessageRow = {
  id: string;
  conversation_id: string;
  sender: ChatActor;
  body: string;
  image_url?: string | null;
  created_at: string;
};

type ProfileRow = {
  id: string;
  email: string;
  name: string;
  image_url: string | null;
  created_at: string;
};

export type Session = {
  token: string;
  role: AccountRole;
  accountId: string | null;
  expiresAt: string;
};

function db() {
  return supabaseAdmin();
}

function sameSecret(left: string, right: string) {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

function throwIf(error: { message?: string; code?: string } | null) {
  if (!error) return;
  console.error(error);
  if (error.code === "PGRST205" || error.message?.includes("schema cache")) {
    throw new HttpError(
      503,
      "Database tables are missing. Run supabase/schema.sql in the Supabase SQL editor.",
    );
  }
  throw new HttpError(500, "Something went wrong.");
}

let purgedForDay = "";

function chatImagePath(url: string | null | undefined) {
  if (!url) return null;
  const marker = "/avatars/";
  const index = url.indexOf(marker);
  if (index < 0) return null;
  const path = decodeURIComponent(url.slice(index + marker.length).split("?")[0]);
  return path.startsWith("chats/") ? path : null;
}

async function removeChatImages(messages: MessageRow[]) {
  const paths = [
    ...new Set(
      messages
        .flatMap((message) => [
          chatImagePath(message.image_url),
          chatImagePath(decodeChatBody(message.body).imageUrl),
        ])
        .filter((path): path is string => Boolean(path)),
    ),
  ];
  for (let index = 0; index < paths.length; index += 100) {
    const { error } = await db()
      .storage.from("avatars")
      .remove(paths.slice(index, index + 100));
    if (error) console.error(error);
  }
}

export async function purgeDueMessages(now = new Date()) {
  const cutoff = retainedFrom(now).toISOString();
  const key = `${zonedDayKey(now)}:${cutoff}`;
  if (purgedForDay === key) return;
  const { data, error: readError } = await db()
    .from("messages")
    .select("*")
    .lt("created_at", cutoff);
  throwIf(readError);
  await removeChatImages((data ?? []) as MessageRow[]);
  const { error } = await db().from("messages").delete().lt("created_at", cutoff);
  throwIf(error);
  await pruneNotifications(cutoff);
  purgedForDay = key;
}

function cleanText(value: unknown, label: string, min: number, max: number) {
  if (typeof value !== "string") {
    throw new HttpError(400, `${label} is required.`);
  }
  const text = value.trim().replace(/\s+/g, " ");
  if (text.length < min || text.length > max) {
    throw new HttpError(400, `${label} must be ${min}–${max} characters.`);
  }
  return text;
}

function cleanWelcome(value: unknown) {
  if (value == null || value === "") return "";
  if (typeof value !== "string") {
    throw new HttpError(400, "Welcome message is invalid.");
  }
  const text = value.trim();
  if (text.length > LIMITS.welcome) {
    throw new HttpError(
      400,
      `Welcome message must be ${LIMITS.welcome} characters or fewer.`,
    );
  }
  return text;
}

function cleanEmail(value: unknown) {
  if (typeof value !== "string") {
    throw new HttpError(400, "Email is required.");
  }
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  return email;
}

function cleanMessage(value: unknown, allowEmpty = false) {
  if (value == null || value === "") {
    if (allowEmpty) return "";
    throw new HttpError(400, "Message is required.");
  }
  if (typeof value !== "string") {
    throw new HttpError(400, "Message is required.");
  }
  const text = value.trim();
  if (!text) {
    if (allowEmpty) return "";
    throw new HttpError(400, `Message must be 1–${LIMITS.message} characters.`);
  }
  if (text.length > LIMITS.message) {
    throw new HttpError(400, `Message must be 1–${LIMITS.message} characters.`);
  }
  return text;
}

function slugify(name: string) {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "page";
  return `${base}-${randomBytes(2).toString("hex")}`;
}

function publicPage(page: PageRow, imageUrl: string | null = null): PublicPage {
  return {
    name: page.name,
    slug: page.slug,
    welcome: page.welcome,
    imageUrl: page.image_url ?? imageUrl,
  };
}

async function publicPageWithImage(page: PageRow, images?: Map<string, string>) {
  if (page.image_url) return publicPage(page);
  const stored = images ?? (await pageImageMap());
  return publicPage(page, stored.get(page.id) ?? null);
}

function profileDto(profile: ProfileRow): StaffMember {
  return {
    id: profile.id,
    name: profile.name,
    email: profile.email,
    createdAt: profile.created_at,
  };
}

function fieldsFromRow(message: MessageRow): MessageFields {
  const parsed = decodeChatBody(message.body);
  if (message.image_url && !parsed.imageUrl) parsed.imageUrl = message.image_url;
  return parsed;
}

function messageDto(message: MessageRow): ChatMessage {
  const parsed = fieldsFromRow(message);
  return {
    id: message.id,
    sender: message.sender,
    body: parsed.deleted ? "" : parsed.body,
    imageUrl: parsed.deleted ? null : parsed.imageUrl,
    replyToId: parsed.replyToId,
    deleted: parsed.deleted,
    pinned: parsed.pinned,
    reactions: parsed.reactions,
    createdAt: message.created_at,
  };
}

function hydrateReplies(messages: ChatMessage[]) {
  const byId = new Map(messages.map((item) => [item.id, item]));
  return messages.map((item) => {
    if (!item.replyToId) return item;
    const parent = byId.get(item.replyToId);
    if (!parent) return item;
    return {
      ...item,
      replyTo: {
        id: parent.id,
        sender: parent.sender,
        body: parent.body,
        imageUrl: parent.imageUrl,
        deleted: parent.deleted,
      },
    };
  });
}

function lastMessageDto(message: MessageRow) {
  return {
    body: messagePreview(message),
    sender: message.sender,
    createdAt: message.created_at,
  };
}

function missingImageColumn(error: { message?: string; code?: string } | null) {
  const text = `${error?.code ?? ""} ${error?.message ?? ""}`.toLowerCase();
  return (
    text.includes("image_url") ||
    text.includes("pgrst204") ||
    text.includes("schema cache")
  );
}

function missingReferralColumn(error: { message?: string; code?: string } | null) {
  const text = `${error?.code ?? ""} ${error?.message ?? ""}`.toLowerCase();
  return (
    text.includes("referred_by") ||
    text.includes("pgrst204") ||
    text.includes("schema cache")
  );
}

function missingBlocksTable(error: { message?: string; code?: string } | null) {
  const text = `${error?.code ?? ""} ${error?.message ?? ""}`.toLowerCase();
  return text.includes("page_blocks");
}

function missingStatusColumn(error: { message?: string; code?: string } | null) {
  const text = `${error?.code ?? ""} ${error?.message ?? ""}`.toLowerCase();
  return text.includes("status") && (text.includes("column") || text.includes("schema cache"));
}

export const PENDING_JOIN_MESSAGE =
  "Your request is pending. You can chat once the page accepts you.";

function pendingPath(pageId: string, userId: string) {
  return `pending/${pageId}/${userId}`;
}

async function resolveJoinStatus(conversation: ConversationRow): Promise<JoinStatus> {
  return (await isJoinPending(conversation)) ? "pending" : "accepted";
}

async function isJoinPending(conversation: ConversationRow) {
  if (conversation.status === "pending") return true;
  if (conversation.status === "accepted") return false;
  if (!conversation.user_id) return false;
  // Legacy rows without a status column still use the storage marker.
  const { data } = await db()
    .storage.from("avatars")
    .download(pendingPath(conversation.page_id, conversation.user_id));
  return Boolean(data);
}

const PENDING_MARK = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function markJoinPending(pageId: string, userId: string) {
  const { error } = await db()
    .storage.from("avatars")
    .upload(pendingPath(pageId, userId), PENDING_MARK, {
      contentType: "image/png",
      upsert: true,
    });
  if (error) {
    console.error(error);
    return false;
  }
  return true;
}

async function clearJoinPending(pageId: string, userId: string) {
  const { error } = await db()
    .storage.from("avatars")
    .remove([pendingPath(pageId, userId)]);
  if (error) console.error(error);
}

export const BLOCKED_PAGE_MESSAGE = "You can no longer message this page.";

function blockPath(pageId: string, userId: string) {
  return `blocks/${pageId}/${userId}`;
}

async function isUserBlockedFromPage(pageId: string, userId: string) {
  const { data, error } = await db()
    .from("page_blocks")
    .select("user_id")
    .eq("page_id", pageId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!error && data) return true;
  if (error && !missingBlocksTable(error)) throwIf(error);
  const { data: file } = await db()
    .storage.from("avatars")
    .download(blockPath(pageId, userId));
  return Boolean(file);
}

async function blockUserFromPage(pageId: string, userId: string) {
  const { error } = await db().from("page_blocks").upsert(
    { page_id: pageId, user_id: userId },
    { onConflict: "page_id,user_id" },
  );
  if (error && !missingBlocksTable(error)) throwIf(error);
  const { error: uploadError } = await db()
    .storage.from("avatars")
    .upload(blockPath(pageId, userId), Buffer.from("blocked"), {
      contentType: "text/plain",
      upsert: true,
    });
  if (uploadError) console.error(uploadError);
}

export async function ensureReferralCode(userId: string) {
  await connection();
  const profile = await getProfile(userId);
  if (!profile) throw new HttpError(401, "Sign in required.");
  return referralCodeFromUserId(profile.id);
}

const REFERRAL_BUCKET = "referrals";
const conversationReferralCache = new Map<string, string | null>();

async function ensureReferralBucket() {
  const { data } = await db().storage.getBucket(REFERRAL_BUCKET);
  if (data) return;
  const { error } = await db().storage.createBucket(REFERRAL_BUCKET, {
    public: false,
    fileSizeLimit: 8192,
  });
  if (error && !error.message.toLowerCase().includes("already")) {
    console.error(error);
  }
}

async function saveConversationReferral(conversationId: string, referredBy: string) {
  conversationReferralCache.set(conversationId, referredBy);
  await ensureReferralBucket();
  const { error } = await db()
    .storage.from(REFERRAL_BUCKET)
    .upload(
      `${conversationId}.json`,
      Buffer.from(JSON.stringify({ referredBy })),
      { contentType: "application/json", upsert: true },
    );
  if (error) console.error(error);
}

async function referredByFor(conversation: ConversationRow) {
  if (conversation.referred_by) return conversation.referred_by;
  if (conversationReferralCache.has(conversation.id)) {
    return conversationReferralCache.get(conversation.id) ?? null;
  }
  const stored = await loadConversationReferral(conversation.id);
  conversationReferralCache.set(conversation.id, stored);
  return stored;
}

async function loadConversationReferral(conversationId: string) {
  const { data, error } = await db()
    .storage.from(REFERRAL_BUCKET)
    .download(`${conversationId}.json`);
  if (error || !data) return null;
  try {
    const parsed = JSON.parse(await data.text()) as { referredBy?: string };
    return typeof parsed.referredBy === "string" ? parsed.referredBy : null;
  } catch {
    return null;
  }
}

async function resolveReferrerId(code: string | null | undefined, joinerId: string) {
  const referral = cleanReferralCode(code);
  if (!referral) return null;
  const fromCode = userIdFromReferralCode(referral);
  if (!fromCode || fromCode === joinerId) return null;
  const profile = await getProfile(fromCode);
  return profile?.id ?? null;
}

function imageExt(type: string) {
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("gif")) return "gif";
  return "jpg";
}

async function requirePage(id: string) {
  const { data, error } = await db()
    .from("pages")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  throwIf(error);
  if (!data) throw new HttpError(404, "Page not found.");
  return data as PageRow;
}

async function requirePageBySlug(slug: string) {
  const { data, error } = await db()
    .from("pages")
    .select("*")
    .eq("slug", slug)
    .maybeSingle();
  throwIf(error);
  if (!data) throw new HttpError(404, "This page does not exist.");
  return data as PageRow;
}

async function userHasPage(userId: string | null, pageId: string) {
  if (!userId) return false;
  const { data, error } = await db()
    .from("page_access")
    .select("page_id")
    .eq("page_id", pageId)
    .eq("user_id", userId)
    .maybeSingle();
  throwIf(error);
  return Boolean(data);
}

async function pageRecipients(pageId: string) {
  const { data, error } = await db()
    .from("page_access")
    .select("user_id")
    .eq("page_id", pageId);
  throwIf(error);
  return [ADMIN_RECIPIENT, ...(data ?? []).map((row) => row.user_id as string)];
}

function notificationPreview(message: ChatMessage) {
  if (message.body) return message.body;
  return message.imageUrl ? "Image sent" : "New message";
}

async function assertCanManagePage(actor: PageActor, pageId: string) {
  if (actor.role === "admin") return;
  if (actor.role === "user" && (await userHasPage(actor.accountId, pageId))) {
    return;
  }
  throw new HttpError(403, "You do not have access to this page.");
}

export async function assertPageManageAccess(actor: PageActor, pageId: string) {
  await connection();
  await requirePage(pageId);
  await assertCanManagePage(actor, pageId);
}

function profileName(
  metadata: Record<string, unknown> | undefined,
  email: string,
) {
  for (const key of ["name", "full_name", "given_name"] as const) {
    const value = metadata?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return email.split("@")[0] || "User";
}

function profileImage(metadata: Record<string, unknown> | undefined) {
  for (const key of ["avatar_url", "picture"] as const) {
    const value = metadata?.[key];
    if (typeof value === "string" && /^https?:\/\//i.test(value)) return value;
  }
  return null;
}

async function getProfile(id: string) {
  const { data, error } = await db()
    .from("profiles")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  throwIf(error);
  return (data as ProfileRow | null) ?? null;
}

async function resolveProfileImage(profile: ProfileRow) {
  if (profile.image_url) return profile.image_url;
  const { data } = await db().auth.admin.getUserById(profile.id);
  const meta = data.user?.user_metadata as Record<string, unknown> | undefined;
  const fromMeta = profileImage(meta);
  if (fromMeta) return fromMeta;
  const { data: files } = await db().storage.from("avatars").list(profile.id);
  const file = files?.find((item) => item.name.startsWith("avatar."));
  if (!file) return null;
  const { data: published } = db()
    .storage.from("avatars")
    .getPublicUrl(`${profile.id}/${file.name}`);
  return `${published.publicUrl}?v=${file.updated_at ?? Date.now()}`;
}

async function visitorImageMap(conversations: ConversationRow[]) {
  const ids = [
    ...new Set(
      conversations
        .map((conversation) => conversation.user_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const images = new Map<string, string | null>();
  if (ids.length === 0) return images;
  const chunkSize = 100;
  for (let index = 0; index < ids.length; index += chunkSize) {
    const chunk = ids.slice(index, index + chunkSize);
    for (const id of chunk) images.set(id, null);
    const withImage = await db()
      .from("profiles")
      .select("id, image_url")
      .in("id", chunk);
    if (withImage.error && missingImageColumn(withImage.error)) {
      continue;
    }
    throwIf(withImage.error);
    for (const row of withImage.data ?? []) {
      images.set(row.id as string, (row.image_url as string | null) ?? null);
    }
  }
  return images;
}

async function ensureProfile(user: {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, unknown>;
}) {
  const existing = await getProfile(user.id);
  if (existing) return existing;
  const email = (user.email ?? "").trim().toLowerCase();
  if (!email) throw new HttpError(500, "Something went wrong.");
  const name = profileName(user.user_metadata, email);
  const { data, error } = await db()
    .from("profiles")
    .upsert({ id: user.id, email, name }, { onConflict: "id" })
    .select("*")
    .single();
  throwIf(error);
  const created = data as ProfileRow;
  const imageUrl = profileImage(user.user_metadata);
  if (!imageUrl || created.image_url) return created;
  const { data: withImage } = await db()
    .from("profiles")
    .update({ image_url: imageUrl })
    .eq("id", user.id)
    .select("*")
    .single();
  return (withImage as ProfileRow | null) ?? created;
}

async function conversationResult(conversation: ConversationRow) {
  return {
    conversationId: conversation.id,
    joinStatus: await resolveJoinStatus(conversation),
  };
}

async function lastMessages(conversationIds: string[]) {
  if (conversationIds.length === 0) return new Map<string, MessageRow>();
  const last = new Map<string, MessageRow>();

  const { data: rpcRows, error: rpcError } = await db().rpc("last_messages_for", {
    ids: conversationIds,
  });
  if (!rpcError && Array.isArray(rpcRows)) {
    for (const message of rpcRows as MessageRow[]) {
      last.set(message.conversation_id, message);
    }
    return last;
  }

  const chunkSize = 8;
  let selectColumns =
    "id, conversation_id, sender, body, image_url, created_at";
  for (let i = 0; i < conversationIds.length; i += chunkSize) {
    const chunk = conversationIds.slice(i, i + chunkSize);
    const rows = await Promise.all(
      chunk.map(async (id) => {
        let { data, error } = await db()
          .from("messages")
          .select(selectColumns)
          .eq("conversation_id", id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (error && missingImageColumn(error)) {
          selectColumns = "id, conversation_id, sender, body, created_at";
          ({ data, error } = await db()
            .from("messages")
            .select(selectColumns)
            .eq("conversation_id", id)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle());
        }
        throwIf(error);
        return data as MessageRow | null;
      }),
    );
    for (const message of rows) {
      if (message) last.set(message.conversation_id, message);
    }
  }
  return last;
}

function unreadFromLastMessage(
  conversation: ConversationRow,
  lastMessage: MessageRow | null | undefined,
  sender: "visitor" | "page",
) {
  if (!lastMessage || lastMessage.sender !== sender) return 0;
  const readAt =
    sender === "visitor" ? conversation.admin_read_at : conversation.user_read_at;
  if (!readAt) return 1;
  return lastMessage.created_at > readAt ? 1 : 0;
}

function listUnreadFromLast(
  conversation: ConversationRow,
  lastMessage: MessageRow | null | undefined,
) {
  if (conversation.status === "pending") return 1;
  return unreadFromLastMessage(conversation, lastMessage, "visitor");
}

async function unreadVisitorCount(
  conversation: ConversationRow,
  lastMessage?: MessageRow | null,
) {
  if (await isJoinPending(conversation)) return 1;
  // Skip the count query when the latest message is already read / from page.
  if (
    lastMessage !== undefined &&
    unreadFromLastMessage(conversation, lastMessage, "visitor") === 0
  ) {
    return 0;
  }
  let query = db()
    .from("messages")
    .select("*", { count: "exact", head: true })
    .eq("conversation_id", conversation.id)
    .eq("sender", "visitor");
  if (conversation.admin_read_at) {
    query = query.gt("created_at", conversation.admin_read_at);
  }
  const { count, error } = await query;
  throwIf(error);
  return count ?? 0;
}

async function unreadPageCount(
  conversation: ConversationRow,
  lastMessage?: MessageRow | null,
) {
  if (
    lastMessage !== undefined &&
    unreadFromLastMessage(conversation, lastMessage, "page") === 0
  ) {
    return 0;
  }
  let query = db()
    .from("messages")
    .select("*", { count: "exact", head: true })
    .eq("conversation_id", conversation.id)
    .eq("sender", "page");
  if (conversation.user_read_at) {
    query = query.gt("created_at", conversation.user_read_at);
  }
  const { count, error } = await query;
  throwIf(error);
  return count ?? 0;
}

async function pruneSessions() {
  await db().from("sessions").delete().lt("expires_at", new Date().toISOString());
}

function readPassword(value: unknown, minimum = 6) {
  if (typeof value !== "string" || !value) {
    throw new HttpError(400, "Password is required.");
  }
  if (value.length < minimum || value.length > LIMITS.password) {
    throw new HttpError(
      400,
      `Password must be ${minimum}–${LIMITS.password} characters.`,
    );
  }
  return value;
}

function personName(input: {
  name?: unknown;
  firstName?: unknown;
  lastName?: unknown;
}) {
  if (input.firstName != null || input.lastName != null) {
    const first = cleanText(input.firstName, "First name", 1, LIMITS.givenName);
    const last = cleanText(input.lastName, "Last name", 1, LIMITS.givenName);
    return `${first} ${last}`;
  }
  return cleanText(input.name, "Name", 2, LIMITS.staffName);
}

export async function signUpUser(input: {
  name?: unknown;
  firstName?: unknown;
  lastName?: unknown;
  email: unknown;
  password: unknown;
}) {
  await connection();
  const name = personName(input);
  const email = cleanEmail(input.email);
  const password = readPassword(input.password);
  try {
    if (email === adminCredentials().email) {
      throw new HttpError(400, "That email is not available.");
    }
  } catch (error) {
    if (error instanceof HttpError && error.status !== 503) throw error;
  }
  const { data, error } = await db().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { name },
  });
  if (error || !data.user) {
    if (error?.message.toLowerCase().includes("already")) {
      throw new HttpError(400, "An account with that email already exists.");
    }
    throw new HttpError(400, error?.message || "Could not create an account.");
  }
  await ensureProfile({
    id: data.user.id,
    email,
    user_metadata: { name },
  });
  return createSession("user", data.user.id);
}

export async function loginUser(emailInput: unknown, passwordInput: unknown) {
  await connection();
  const email = cleanEmail(emailInput);
  const password = readPassword(passwordInput, 1);
  try {
    if (email === adminCredentials().email) {
      throw new HttpError(403, "Use the admin sign-in page.");
    }
  } catch (error) {
    if (error instanceof HttpError && error.status === 403) throw error;
  }
  const { data, error } = await supabaseAuthClient().auth.signInWithPassword({
    email,
    password,
  });
  if (error || !data.user) {
    throw new HttpError(401, "Email or password is incorrect.");
  }
  await ensureProfile(data.user);
  return createSession("user", data.user.id);
}

export async function loginAdmin(emailInput: unknown, passwordInput: unknown) {
  await connection();
  const email = cleanEmail(emailInput);
  const password = readPassword(passwordInput, 1);
  const admin = adminCredentials();
  if (!sameSecret(email, admin.email) || !sameSecret(password, admin.password)) {
    throw new HttpError(401, "Email or password is incorrect.");
  }
  return createSession("admin", null);
}

export async function requestPasswordReset(
  emailInput: unknown,
  redirectTo: string,
) {
  await connection();
  const email = cleanEmail(emailInput);
  try {
    if (email === adminCredentials().email) return;
  } catch (error) {
    if (error instanceof HttpError && error.status !== 503) throw error;
  }
  const { error } = await supabaseAuthClient().auth.resetPasswordForEmail(
    email,
    { redirectTo },
  );
  if (!error) return;
  const message = error.message.toLowerCase();
  const code = "code" in error ? String(error.code) : "";
  const status = "status" in error ? Number(error.status) : 0;
  if (
    message.includes("not found") ||
    message.includes("unable to find") ||
    message.includes("user not found")
  ) {
    return;
  }
  if (
    status === 429 ||
    code.includes("rate_limit") ||
    message.includes("rate limit")
  ) {
    throw new HttpError(429, "Wait a minute, then try again.");
  }
  throw new HttpError(503, "Could not send a reset email. Try again in a moment.");
}

async function userIdFromRecovery(input: {
  accessToken?: unknown;
  tokenHash?: unknown;
}) {
  if (typeof input.tokenHash === "string" && input.tokenHash) {
    const { data, error } = await supabaseAuthClient().auth.verifyOtp({
      type: "recovery",
      token_hash: input.tokenHash,
    });
    if (!error && data.user) return data.user.id;
  }
  if (typeof input.accessToken === "string" && input.accessToken) {
    const { data, error } = await db().auth.getUser(input.accessToken);
    if (!error && data.user) return data.user.id;
  }
  throw new HttpError(400, "This reset link is invalid or has expired.");
}

export async function completePasswordReset(input: {
  accessToken?: unknown;
  tokenHash?: unknown;
  password: unknown;
  confirm: unknown;
}) {
  await connection();
  const password = readPassword(input.password);
  if (typeof input.confirm !== "string" || input.confirm !== password) {
    throw new HttpError(400, "Passwords do not match.");
  }
  const userId = await userIdFromRecovery(input);
  const { error } = await db().auth.admin.updateUserById(userId, { password });
  if (error) {
    throw new HttpError(400, error.message || "Could not update password.");
  }
  return createSession("user", userId);
}

export async function sessionInfo(session: Session): Promise<SessionInfo> {
  await connection();
  if (session.role === "admin") {
    const email = process.env.ADMIN_EMAIL?.trim() || "Admin";
    return {
      role: "admin",
      email,
      name: "Admin",
      canManagePages: true,
      imageUrl: null,
    };
  }
  if (!session.accountId) throw new HttpError(401, "Sign in required.");
  const profile = await getProfile(session.accountId);
  if (!profile) throw new HttpError(401, "Sign in required.");
  const { count, error } = await db()
    .from("page_access")
    .select("*", { count: "exact", head: true })
    .eq("user_id", profile.id);
  throwIf(error);
  return {
    role: "user",
    email: profile.email,
    name: profile.name,
    canManagePages: (count ?? 0) > 0,
    imageUrl: await resolveProfileImage(profile),
  };
}

async function ensureAvatarBucket() {
  const options = {
    public: true,
    fileSizeLimit: LIMITS.avatarBytes,
    allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "image/gif"],
  };
  const { data } = await db().storage.getBucket("avatars");
  if (!data) {
    const { error } = await db().storage.createBucket("avatars", options);
    if (error && !error.message.toLowerCase().includes("already")) throwIf(error);
    return;
  }
  if ((data.file_size_limit ?? 0) < LIMITS.avatarBytes) {
    const { error } = await db().storage.updateBucket("avatars", {
      public: true,
      fileSizeLimit: LIMITS.avatarBytes,
    });
    if (error && !error.message.toLowerCase().includes("already")) throwIf(error);
  }
}

function assertImageFile(file: ImageUpload) {
  const allowed = [
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
  ];
  if (!allowed.includes(file.type)) {
    throw new HttpError(400, "Use a JPG, PNG, WebP, or GIF image.");
  }
  if (file.size < 1) {
    throw new HttpError(400, "Choose an image to upload.");
  }
  if (file.size > LIMITS.avatarBytes) {
    throw new HttpError(400, "Could not process that image.");
  }
}

async function uploadPublicImage(path: string, file: ImageUpload) {
  assertImageFile(file);
  await ensureAvatarBucket();
  const body = Buffer.from(await file.arrayBuffer());
  const { error } = await db().storage.from("avatars").upload(path, body, {
    contentType: file.type,
    upsert: true,
  });
  throwIf(error);
  const { data } = db().storage.from("avatars").getPublicUrl(path);
  return `${data.publicUrl}?v=${Date.now()}`;
}

async function pageImageMap() {
  const { data, error } = await db().storage.from("avatars").list("pages");
  const map = new Map<string, string>();
  if (error || !data) return map;
  for (const file of data) {
    const { data: published } = db()
      .storage.from("avatars")
      .getPublicUrl(`pages/${file.name}`);
    map.set(file.name, `${published.publicUrl}?v=${file.updated_at ?? Date.now()}`);
  }
  return map;
}

export async function updateProfileImage(
  userId: string,
  file: { type: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> },
) {
  await connection();
  const ext =
    file.type === "image/png"
      ? "png"
      : file.type === "image/webp"
        ? "webp"
        : file.type === "image/gif"
          ? "gif"
          : "jpg";
  const imageUrl = await uploadPublicImage(`${userId}/avatar.${ext}`, file);
  const { error } = await db()
    .from("profiles")
    .update({ image_url: imageUrl })
    .eq("id", userId);
  if (error && !error.message.includes("image_url")) throwIf(error);
  const { error: metaError } = await db().auth.admin.updateUserById(userId, {
    user_metadata: { avatar_url: imageUrl },
  });
  throwIf(metaError);
  return imageUrl;
}

export async function createSession(
  role: AccountRole,
  accountId: string | null = null,
) {
  await connection();
  await pruneSessions();
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_SECONDS * 1000).toISOString();
  const { error } = await db().from("sessions").insert({
    token,
    role,
    account_id: accountId,
    expires_at: expiresAt,
  });
  throwIf(error);
  return { token, role, accountId, expiresAt };
}

export async function getSession(token: string | undefined) {
  if (!token) return null;
  await connection();
  const { data, error } = await db()
    .from("sessions")
    .select("*")
    .eq("token", token)
    .maybeSingle();
  throwIf(error);
  if (!data || Date.parse(data.expires_at) <= Date.now()) return null;
  if (data.role !== "admin" && data.role !== "user") return null;
  const session: Session = {
    token: data.token,
    role: data.role,
    accountId: data.account_id ?? null,
    expiresAt: data.expires_at,
  };
  if (session.role === "user") {
    if (!session.accountId) return null;
    const profile = await getProfile(session.accountId);
    if (!profile) return null;
  }
  return session;
}

export async function destroySession(token: string | undefined) {
  if (!token) return;
  await connection();
  await db().from("sessions").delete().eq("token", token);
}

export async function listPageStaff(pageId: string) {
  await connection();
  await requirePage(pageId);
  const { data, error } = await db()
    .from("page_access")
    .select("created_at, profiles!user_id (id, email, name, created_at)")
    .eq("page_id", pageId)
    .order("created_at", { ascending: false });
  throwIf(error);
  return (data ?? []).flatMap((row) => {
    const profile = row.profiles as ProfileRow | ProfileRow[] | null;
    const person = Array.isArray(profile) ? profile[0] : profile;
    return person ? [profileDto(person)] : [];
  });
}

export async function grantPageAccess(pageId: string, input: { email: unknown }) {
  await connection();
  const email = cleanEmail(input.email);
  try {
    if (email === adminCredentials().email) {
      throw new HttpError(400, "Admin already has access to every page.");
    }
  } catch (error) {
    if (error instanceof HttpError && error.status === 400) throw error;
  }
  await requirePage(pageId);
  const { data: profile, error: profileError } = await db()
    .from("profiles")
    .select("*")
    .eq("email", email)
    .maybeSingle();
  throwIf(profileError);
  if (!profile) {
    throw new HttpError(404, "No user with that email. They need to sign in first.");
  }
  const person = profile as ProfileRow;
  const { data: existing, error: accessError } = await db()
    .from("page_access")
    .select("page_id")
    .eq("page_id", pageId)
    .eq("user_id", person.id)
    .maybeSingle();
  throwIf(accessError);
  if (existing) {
    throw new HttpError(400, "That person already has access to this page.");
  }
  const { error } = await db().from("page_access").insert({
    page_id: pageId,
    user_id: person.id,
  });
  throwIf(error);
  return profileDto(person);
}

export async function revokePageAccess(pageId: string, userId: string) {
  await connection();
  await requirePage(pageId);
  const { data, error } = await db()
    .from("page_access")
    .delete()
    .eq("page_id", pageId)
    .eq("user_id", userId)
    .select("user_id");
  throwIf(error);
  if (!data?.length) throw new HttpError(404, "That person was not found.");
}

export async function createPage(input: {
  name: unknown;
  welcome: unknown;
  image?: ImageUpload | null;
}) {
  await connection();
  const name = cleanText(input.name, "Page name", 2, LIMITS.pageName);
  const welcome = cleanWelcome(input.welcome);
  if (input.image) assertImageFile(input.image);
  let page: PageRow | null = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data, error } = await db()
      .from("pages")
      .insert({ name, slug: slugify(name), welcome })
      .select("*")
      .single();
    if (!error && data) {
      page = data as PageRow;
      break;
    }
    if (error?.code !== "23505") throwIf(error);
  }
  if (!page) throw new HttpError(500, "Could not create the page.");
  if (!input.image) return page;
  const imageUrl = await uploadPublicImage(`pages/${page.id}`, input.image);
  const { error } = await db()
    .from("pages")
    .update({ image_url: imageUrl })
    .eq("id", page.id);
  if (error && !error.message.includes("image_url")) throwIf(error);
  return { ...page, image_url: imageUrl };
}

export async function listPages(actor: PageActor) {
  await connection();
  let pages: PageRow[] = [];
  if (actor.role === "admin") {
    const { data, error } = await db()
      .from("pages")
      .select("*")
      .order("created_at", { ascending: false });
    throwIf(error);
    pages = (data ?? []) as PageRow[];
  } else if (actor.accountId) {
    const { data: access, error: accessError } = await db()
      .from("page_access")
      .select("page_id")
      .eq("user_id", actor.accountId);
    throwIf(accessError);
    const ids = (access ?? []).map((row) => row.page_id);
    if (ids.length === 0) return [];
    const { data, error } = await db()
      .from("pages")
      .select("*")
      .in("id", ids)
      .order("created_at", { ascending: false });
    throwIf(error);
    pages = (data ?? []) as PageRow[];
  }
  if (pages.length === 0) return [];

  const images = pages.some((page) => !page.image_url)
    ? await pageImageMap()
    : new Map<string, string>();
  const pageIds = pages.map((page) => page.id);
  let conversationRows: ConversationRow[] | null = null;
  {
    const withStatus = await db()
      .from("conversations")
      .select("id, page_id, updated_at, status, admin_read_at")
      .in("page_id", pageIds);
    if (withStatus.error && missingStatusColumn(withStatus.error)) {
      const withoutStatus = await db()
        .from("conversations")
        .select("id, page_id, updated_at, admin_read_at")
        .in("page_id", pageIds);
      throwIf(withoutStatus.error);
      conversationRows = (withoutStatus.data ?? []) as ConversationRow[];
    } else {
      throwIf(withStatus.error);
      conversationRows = (withStatus.data ?? []) as ConversationRow[];
    }
  }

  const byPage = new Map<string, ConversationRow[]>();
  for (const row of conversationRows ?? []) {
    const list = byPage.get(row.page_id) ?? [];
    list.push(row);
    byPage.set(row.page_id, list);
  }

  const allConversations = conversationRows ?? [];
  const lastByConversation = await lastMessages(
    allConversations.map((row) => row.id),
  );

  return Promise.all(
    pages.map(async (page) => {
      const list = byPage.get(page.id) ?? [];
      const lastActivityAt = list.reduce<string | null>(
        (latest, conversation) =>
          !latest || conversation.updated_at > latest
            ? conversation.updated_at
            : latest,
        null,
      );
      const hasPending = list.some(
        (conversation) => conversation.status === "pending",
      );
      const unreadCount = list.reduce(
        (total, conversation) =>
          total +
          listUnreadFromLast(
            conversation,
            lastByConversation.get(conversation.id),
          ),
        0,
      );
      return {
        ...(await publicPageWithImage(page, images)),
        id: page.id,
        createdAt: page.created_at,
        conversationCount: list.length,
        lastActivityAt,
        lastPreview: hasPending ? "Wants to join" : null,
        unreadCount,
      };
    }),
  );
}

export async function getPageDetail(id: string, actor: PageActor) {
  await connection();
  const page = await requirePage(id);
  await assertCanManagePage(actor, page.id);
  const { data: conversations, error } = await db()
    .from("conversations")
    .select("*")
    .eq("page_id", page.id)
    .order("updated_at", { ascending: false });
  throwIf(error);
  const list = (conversations ?? []) as ConversationRow[];
  const last = await lastMessages(list.map((item) => item.id));
  const visitorImages = await visitorImageMap(list);
  const details = await Promise.all(
    list.map(async (conversation) => {
      const message = last.get(conversation.id);
      const joinStatus = await resolveJoinStatus(conversation);
      return {
        id: conversation.id,
        visitorName: conversation.visitor_name,
        visitorImageUrl: conversation.user_id
          ? visitorImages.get(conversation.user_id) ?? null
          : null,
        updatedAt: conversation.updated_at,
        unreadCount: await unreadVisitorCount(conversation, message),
        joinStatus,
        lastMessage:
          joinStatus === "pending"
            ? {
                body: "Wants to join",
                sender: "visitor" as const,
                createdAt: conversation.updated_at,
              }
            : message
              ? lastMessageDto(message)
              : null,
      };
    }),
  );
  return {
    page: {
      ...(await publicPageWithImage(page)),
      id: page.id,
      createdAt: page.created_at,
    },
    conversations: details.sort((a, b) => {
      if (a.joinStatus === "pending" && b.joinStatus !== "pending") return -1;
      if (b.joinStatus === "pending" && a.joinStatus !== "pending") return 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    }),
  };
}

export async function updatePageImage(id: string, file: ImageUpload | null) {
  await connection();
  const page = await requirePage(id);
  if (!file) {
    await db().storage.from("avatars").remove([`pages/${id}`]);
    const { error } = await db()
      .from("pages")
      .update({ image_url: null })
      .eq("id", id);
    if (error && !error.message.includes("image_url")) throwIf(error);
    return {
      ...publicPage({ ...page, image_url: null }),
      id: page.id,
      createdAt: page.created_at,
    };
  }
  const imageUrl = await uploadPublicImage(`pages/${id}`, file);
  const { error } = await db()
    .from("pages")
    .update({ image_url: imageUrl })
    .eq("id", id);
  if (error && !error.message.includes("image_url")) throwIf(error);
  return {
    ...publicPage({ ...page, image_url: imageUrl }),
    id: page.id,
    createdAt: page.created_at,
  };
}

export async function deletePage(id: string) {
  await connection();
  await requirePage(id);
  const { error } = await db().from("pages").delete().eq("id", id);
  throwIf(error);
  await db().storage.from("avatars").remove([`pages/${id}`]);
}

export async function getPublicPage(slug: string) {
  await connection();
  return publicPageWithImage(await requirePageBySlug(slug));
}

export async function userManagesSlug(slug: string, userId: string | null) {
  await connection();
  if (!userId) return false;
  const { data: page, error } = await db()
    .from("pages")
    .select("id")
    .eq("slug", slug)
    .maybeSingle();
  throwIf(error);
  if (!page) return false;
  return userHasPage(userId, page.id);
}

export async function joinPageAsUser(
  slug: string,
  userId: string,
  referralCode?: string | null,
) {
  await connection();
  const page = await requirePageBySlug(slug);
  const profile = await getProfile(userId);
  if (!profile) throw new HttpError(401, "Sign in required.");
  if (await isUserBlockedFromPage(page.id, userId)) {
    throw new HttpError(403, BLOCKED_PAGE_MESSAGE);
  }
  const { data: existing, error: existingError } = await db()
    .from("conversations")
    .select("*")
    .eq("page_id", page.id)
    .eq("user_id", userId)
    .maybeSingle();
  throwIf(existingError);
  if (existing) return conversationResult(existing as ConversationRow);
  const now = new Date().toISOString();
  const referredBy = await resolveReferrerId(referralCode, userId);
  const payload = {
    page_id: page.id,
    visitor_name: profile.name,
    visitor_token: randomBytes(32).toString("hex"),
    user_id: userId,
    status: "pending" as const,
    created_at: now,
    updated_at: now,
    ...(referredBy ? { referred_by: referredBy } : {}),
  };
  const insert = await db().from("conversations").insert(payload).select("*").single();
  let { data, error } = insert;
  let statusPersisted = true;
  if (error && missingStatusColumn(error)) {
    statusPersisted = false;
    const { status: _status, ...withoutStatus } = payload;
    const retry = await db()
      .from("conversations")
      .insert(withoutStatus)
      .select("*")
      .single();
    data = retry.data;
    error = retry.error;
  }
  if (error && referredBy && missingReferralColumn(error)) {
    const retry = await db()
      .from("conversations")
      .insert({
        page_id: payload.page_id,
        visitor_name: payload.visitor_name,
        visitor_token: payload.visitor_token,
        user_id: payload.user_id,
        status: payload.status,
        created_at: payload.created_at,
        updated_at: payload.updated_at,
      })
      .select("*")
      .single();
    data = retry.data;
    error = retry.error;
    if (error && missingStatusColumn(error)) {
      statusPersisted = false;
      const withoutStatus = await db()
        .from("conversations")
        .insert({
          page_id: payload.page_id,
          visitor_name: payload.visitor_name,
          visitor_token: payload.visitor_token,
          user_id: payload.user_id,
          created_at: payload.created_at,
          updated_at: payload.updated_at,
        })
        .select("*")
        .single();
      data = withoutStatus.data;
      error = withoutStatus.error;
    }
  }
  if (error?.code === "23505") {
    const { data: again, error: againError } = await db()
      .from("conversations")
      .select("*")
      .eq("page_id", page.id)
      .eq("user_id", userId)
      .maybeSingle();
    throwIf(againError);
    if (again) return conversationResult(again as ConversationRow);
  }
  throwIf(error);
  const created = { ...(data as ConversationRow), status: "pending" as const };
  const { error: statusError } = await db()
    .from("conversations")
    .update({ status: "pending" })
    .eq("id", created.id);
  if (statusError && missingStatusColumn(statusError)) {
    statusPersisted = false;
  } else if (statusError) {
    console.error(statusError);
    statusPersisted = false;
  } else {
    statusPersisted = true;
  }
  const marked = await markJoinPending(page.id, userId);
  if (!statusPersisted && !marked) {
    await db().from("conversations").delete().eq("id", created.id);
    throw new HttpError(500, "Could not send this join request.");
  }
  if (referredBy) {
    await saveConversationReferral(created.id, referredBy);
  }
  notifyAfterResponse(async () => ({
    kind: "join_request",
    recipients: await pageRecipients(page.id),
    conversationId: created.id,
    title: `${profile.name} wants to join ${page.name}`,
    body: "Accept the request to start chatting.",
    url: `/pages/${page.id}?chat=${created.id}`,
  }));
  return conversationResult(created);
}

export async function listUserChats(userId: string) {
  await connection();
  const { data: conversations, error } = await db()
    .from("conversations")
    .select("*")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false });
  throwIf(error);
  const list = (conversations ?? []) as ConversationRow[];
  if (list.length === 0) return [];
  const last = await lastMessages(list.map((item) => item.id));
  const pageIds = [...new Set(list.map((item) => item.page_id))];
  const { data: pageRows, error: pagesError } = await db()
    .from("pages")
    .select("*")
    .in("id", pageIds);
  throwIf(pagesError);
  const pagesById = new Map(
    ((pageRows ?? []) as PageRow[]).map((page) => [page.id, page]),
  );
  const images = [...pagesById.values()].some((page) => !page.image_url)
    ? await pageImageMap()
    : new Map<string, string>();
  const chats = await Promise.all(
    list.map(async (conversation) => {
      const row = pagesById.get(conversation.page_id);
      if (!row) return [];
      const message = last.get(conversation.id);
      const joinStatus = await resolveJoinStatus(conversation);
      return [
        {
          conversationId: conversation.id,
          pageName: row.name,
          pageSlug: row.slug,
          pageImageUrl: (await publicPageWithImage(row, images)).imageUrl,
          updatedAt: conversation.updated_at,
          unreadCount: await unreadPageCount(conversation, message),
          joinStatus,
          lastMessage:
            joinStatus === "pending"
              ? {
                  body: "Request pending",
                  sender: "visitor" as const,
                  createdAt: conversation.updated_at,
                }
              : message
                ? lastMessageDto(message)
                : null,
        },
      ];
    }),
  );
  return chats.flat().sort((a, b) => {
    if (a.joinStatus === "pending" && b.joinStatus !== "pending") return -1;
    if (b.joinStatus === "pending" && a.joinStatus !== "pending") return 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

async function toThread(conversation: ConversationRow) {
  const referredById = conversation.referred_by ?? null;
  const [page, messagesResult, profile, referrer, joinStatus] =
    await Promise.all([
      requirePage(conversation.page_id),
      db()
        .from("messages")
        .select("id, conversation_id, sender, body, image_url, created_at")
        .eq("conversation_id", conversation.id)
        .order("created_at", { ascending: false })
        .limit(LIMITS.threadMessages),
      conversation.user_id
        ? getProfile(conversation.user_id)
        : Promise.resolve(null),
      referredById ? getProfile(referredById) : Promise.resolve(null),
      resolveJoinStatus(conversation),
    ]);

  // Older DBs may not have messages.image_url yet.
  let rows = messagesResult.data as MessageRow[] | null;
  let messagesError = messagesResult.error;
  if (messagesError && missingImageColumn(messagesError)) {
    const fallback = await db()
      .from("messages")
      .select("id, conversation_id, sender, body, created_at")
      .eq("conversation_id", conversation.id)
      .order("created_at", { ascending: false })
      .limit(LIMITS.threadMessages);
    throwIf(fallback.error);
    rows = fallback.data as MessageRow[] | null;
    messagesError = null;
  }
  throwIf(messagesError);

  const publicInfo = publicPage(page, page.image_url ?? null);
  const chronological = [...(rows ?? [])].reverse();
  const messages = hydrateReplies(chronological.map(messageDto));
  return {
    conversation: {
      id: conversation.id,
      visitorName: conversation.visitor_name,
      pageName: page.name,
      pageSlug: page.slug,
      pageImageUrl: publicInfo.imageUrl,
      visitorImageUrl: profile?.image_url ?? null,
      pageReadAt: conversation.admin_read_at,
      visitorReadAt: conversation.user_read_at,
      welcome: page.welcome,
      referredByName: referrer?.name ?? null,
      joinStatus,
    },
    messages,
    retention: retentionNotice(),
  };
}

async function requireConversation(id: string) {
  const { data, error } = await db()
    .from("conversations")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  throwIf(error);
  if (!data) throw new HttpError(404, "Conversation not found.");
  return data as ConversationRow;
}

async function markPageRead(
  conversation: ConversationRow,
  recipient: string,
  options?: { notifications?: boolean },
) {
  // Use "now" so admin_read_at is never behind conversation.updated_at
  // (which would keep list badges stuck after opening a chat).
  const readAt = new Date().toISOString();
  await db()
    .from("conversations")
    .update({ admin_read_at: readAt })
    .eq("id", conversation.id);
  conversation.admin_read_at = readAt;
  if (options?.notifications === false) return;
  await markConversationNotificationsRead(
    conversation.id,
    ["visitor_message", "join_request"],
    recipient,
  );
}

async function markVisitorRead(conversation: ConversationRow, recipient: string) {
  const readAt = new Date().toISOString();
  await db()
    .from("conversations")
    .update({ user_read_at: readAt })
    .eq("id", conversation.id);
  conversation.user_read_at = readAt;
  await markConversationNotificationsRead(
    conversation.id,
    ["page_message", "join_accepted"],
    recipient,
  );
}

export async function getThreadForAdmin(
  conversationId: string,
  actor: PageActor,
  options?: { markRead?: boolean },
) {
  await connection();
  const conversation = await requireConversation(conversationId);
  await assertCanManagePage(actor, conversation.page_id);
  const thread = await toThread(conversation);
  if (options?.markRead) {
    const recipient = recipientFor(actor);
    const pending = thread.conversation.joinStatus === "pending";
    // Persist admin_read_at before responding so page/chat badges refresh correctly.
    if (!pending) {
      await markPageRead(conversation, recipient, {
        notifications: false,
      }).catch((error) => console.error("mark read failed.", error));
    }
    after(() => {
      void markConversationNotificationsRead(
        conversation.id,
        pending ? ["join_request"] : ["visitor_message", "join_request"],
        recipient,
      ).catch((error) => console.error("mark notifications failed.", error));
    });
  }
  return thread;
}

export async function getThreadForUser(
  conversationId: string,
  userId: string,
  options?: { markRead?: boolean },
) {
  await connection();
  const conversation = await requireConversation(conversationId);
  if (conversation.user_id !== userId) {
    throw new HttpError(403, "This conversation is not yours.");
  }
  const thread = await toThread(conversation);
  if (options?.markRead && thread.conversation.joinStatus !== "pending") {
    after(() => {
      void markVisitorRead(conversation, userId).catch((error) =>
        console.error("mark read failed.", error),
      );
    });
  }
  return thread;
}

export async function acceptCustomer(conversationId: string, actor: PageActor) {
  await connection();
  const conversation = await requireConversation(conversationId);
  await assertCanManagePage(actor, conversation.page_id);
  const wasPending = await isJoinPending(conversation);
  const now = new Date().toISOString();
  const { error } = await db()
    .from("conversations")
    .update({ status: "accepted", updated_at: now })
    .eq("id", conversation.id);
  if (error && !missingStatusColumn(error)) throwIf(error);
  conversation.status = "accepted";
  conversation.updated_at = now;
  if (conversation.user_id) {
    await clearJoinPending(conversation.page_id, conversation.user_id);
  }
  await markConversationNotificationsRead(
    conversation.id,
    ["join_request"],
    recipientFor(actor),
  );
  const visitorId = conversation.user_id;
  if (wasPending && visitorId) {
    notifyAfterResponse(async () => {
      const page = await requirePage(conversation.page_id);
      return {
        kind: "join_accepted",
        recipients: [visitorId],
        conversationId: conversation.id,
        title: `${page.name} accepted your request`,
        body: "You can start chatting now.",
        url: `/inbox?chat=${conversation.id}`,
      };
    });
  }
  return toThread(conversation);
}

export async function removeCustomer(conversationId: string, actor: PageActor) {
  await connection();
  const conversation = await requireConversation(conversationId);
  await assertCanManagePage(actor, conversation.page_id);
  if (conversation.user_id) {
    await blockUserFromPage(conversation.page_id, conversation.user_id);
    await clearJoinPending(conversation.page_id, conversation.user_id);
  }
  const { data: messages, error: readError } = await db()
    .from("messages")
    .select("*")
    .eq("conversation_id", conversation.id);
  throwIf(readError);
  await removeChatImages((messages ?? []) as MessageRow[]);
  const { error } = await db()
    .from("conversations")
    .delete()
    .eq("id", conversation.id);
  throwIf(error);
}

function readReplyToId(value: unknown) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") {
    throw new HttpError(400, "Reply is invalid.");
  }
  const id = value.trim();
  if (!/^[0-9a-f-]{16,}$/i.test(id)) {
    throw new HttpError(400, "Reply is invalid.");
  }
  return id;
}

async function appendMessage(
  conversation: ConversationRow,
  sender: ChatActor,
  body: string,
  image?: ImageUpload | null,
  replyToId?: string | null,
) {
  const now = new Date().toISOString();
  let imageUrl: string | null = null;
  if (image) {
    imageUrl = await uploadPublicImage(
      `chats/${conversation.id}/${randomBytes(12).toString("hex")}.${imageExt(image.type)}`,
      image,
    );
  }
  if (!body && !imageUrl) {
    throw new HttpError(400, "Message is required.");
  }
  let parentRow: MessageRow | null = null;
  if (replyToId) {
    const { data: parent, error } = await db()
      .from("messages")
      .select("*")
      .eq("id", replyToId)
      .eq("conversation_id", conversation.id)
      .maybeSingle();
    throwIf(error);
    if (!parent) throw new HttpError(404, "That message is gone.");
    parentRow = parent as MessageRow;
  }

  const encoded = encodeChatPayload({
    body,
    imageUrl,
    replyToId: replyToId ?? null,
    deleted: false,
    pinned: false,
    reactions: [],
  });
  const base = {
    conversation_id: conversation.id,
    sender,
    created_at: now,
    body: encoded,
  };
  let { data, error } = await db()
    .from("messages")
    .insert({
      ...base,
      ...(imageUrl ? { image_url: imageUrl } : {}),
    } as typeof base)
    .select("*")
    .single();
  if (error && imageUrl && missingImageColumn(error)) {
    const fallback = await db().from("messages").insert(base).select("*").single();
    data = fallback.data;
    error = fallback.error;
  }
  throwIf(error);
  await db()
    .from("conversations")
    .update({ updated_at: now })
    .eq("id", conversation.id);
  const dto = messageDto(data as MessageRow);
  if (!parentRow) return dto;
  const parent = messageDto(parentRow);
  dto.replyTo = {
    id: parent.id,
    sender: parent.sender,
    body: parent.body,
    imageUrl: parent.imageUrl,
    deleted: parent.deleted,
  };
  return dto;
}

export async function addUserMessage(
  conversationId: string,
  userId: string,
  bodyInput: unknown,
  image?: ImageUpload | null,
  replyToId?: unknown,
) {
  await connection();
  const body = cleanMessage(bodyInput, Boolean(image));
  const conversation = await requireConversation(conversationId);
  if (conversation.user_id !== userId) {
    throw new HttpError(403, "This conversation is not yours.");
  }
  if (await isJoinPending(conversation)) {
    throw new HttpError(403, PENDING_JOIN_MESSAGE);
  }
  const message = await appendMessage(
    conversation,
    "visitor",
    body,
    image,
    readReplyToId(replyToId),
  );
  notifyAfterResponse(async () => {
    const page = await requirePage(conversation.page_id);
    return {
      kind: "visitor_message",
      recipients: await pageRecipients(page.id),
      conversationId: conversation.id,
      title: `${conversation.visitor_name} · ${page.name}`,
      body: notificationPreview(message),
      url: `/pages/${page.id}?chat=${conversation.id}`,
    };
  });
  return message;
}

export async function addPageMessage(
  conversationId: string,
  bodyInput: unknown,
  actor: PageActor,
  image?: ImageUpload | null,
  replyToId?: unknown,
) {
  await connection();
  const body = cleanMessage(bodyInput, Boolean(image));
  const conversation = await requireConversation(conversationId);
  await assertCanManagePage(actor, conversation.page_id);
  if (await isJoinPending(conversation)) {
    throw new HttpError(403, "Accept this request before chatting.");
  }
  const message = await appendMessage(
    conversation,
    "page",
    body,
    image,
    readReplyToId(replyToId),
  );
  const visitorId = conversation.user_id;
  if (visitorId) {
    notifyAfterResponse(async () => {
      const page = await requirePage(conversation.page_id);
      return {
        kind: "page_message",
        recipients: [visitorId],
        conversationId: conversation.id,
        title: page.name,
        body: notificationPreview(message),
        url: `/inbox?chat=${conversation.id}`,
      };
    });
  }
  return message;
}

async function requireMessage(conversationId: string, messageId: string) {
  const { data, error } = await db()
    .from("messages")
    .select("*")
    .eq("id", messageId)
    .eq("conversation_id", conversationId)
    .maybeSingle();
  throwIf(error);
  if (!data) throw new HttpError(404, "Message not found.");
  return data as MessageRow;
}

async function saveFields(row: MessageRow, fields: MessageFields) {
  const body = encodeChatPayload(fields);
  const { data, error } = await db()
    .from("messages")
    .update({ body })
    .eq("id", row.id)
    .select("*")
    .single();
  throwIf(error);
  return messageDto(data as MessageRow);
}

async function unpinOthers(conversationId: string, keepId: string) {
  const { data, error } = await db()
    .from("messages")
    .select("*")
    .eq("conversation_id", conversationId);
  throwIf(error);
  for (const row of (data ?? []) as MessageRow[]) {
    if (row.id === keepId) continue;
    const fields = fieldsFromRow(row);
    if (!fields.pinned) continue;
    fields.pinned = false;
    const { error: updateError } = await db()
      .from("messages")
      .update({ body: encodeChatPayload(fields) })
      .eq("id", row.id);
    throwIf(updateError);
  }
}

async function applyMessageAction(
  conversation: ConversationRow,
  actor: ChatActor,
  messageId: string,
  action: ChatAction,
) {
  const row = await requireMessage(conversation.id, messageId);
  const fields = fieldsFromRow(row);
  if (action.remove) {
    if (actor === "visitor" && row.sender !== "visitor") {
      throw new HttpError(403, "You can only delete your messages.");
    }
    fields.body = "";
    fields.imageUrl = null;
    fields.deleted = true;
    fields.pinned = false;
    fields.reactions = [];
    return saveFields(row, fields);
  }
  if (fields.deleted) {
    throw new HttpError(400, "That message was deleted.");
  }
  if (typeof action.pin === "boolean") {
    if (action.pin) await unpinOthers(conversation.id, row.id);
    fields.pinned = action.pin;
    return saveFields(row, fields);
  }
  if (action.reaction) {
    const emoji = action.reaction.trim();
    if (!emoji || emoji.length > 8) {
      throw new HttpError(400, "Choose an emoji.");
    }
    fields.reactions = toggleReaction(fields.reactions, emoji, actor);
    return saveFields(row, fields);
  }
  throw new HttpError(400, "Choose an action.");
}

export async function actOnUserMessage(
  conversationId: string,
  userId: string,
  messageId: string,
  action: ChatAction,
) {
  await connection();
  const conversation = await requireConversation(conversationId);
  if (conversation.user_id !== userId) {
    throw new HttpError(403, "This conversation is not yours.");
  }
  return applyMessageAction(conversation, "visitor", messageId, action);
}

export async function actOnPageMessage(
  conversationId: string,
  actor: PageActor,
  messageId: string,
  action: ChatAction,
) {
  await connection();
  const conversation = await requireConversation(conversationId);
  await assertCanManagePage(actor, conversation.page_id);
  return applyMessageAction(conversation, "page", messageId, action);
}
