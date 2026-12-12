"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Brand } from "@/components/brand";
import { Composer, MessageList } from "@/components/chat-ui";
import { Alert, Loading } from "@/components/loading";
import {
  ChatFrame,
  ConversationItem,
  EmptyThread,
  JoinPendingNotice,
  ThreadHeader,
} from "@/components/messenger";
import { InstallPrompt } from "@/components/install-prompt";
import { TopBar } from "@/components/top-bar";
import { useChatThread } from "@/components/use-chat-thread";
import { NOTIFICATIONS_CHANGED } from "@/components/use-live-thread";
import { useOrigin } from "@/components/use-origin";
import { api, isForbidden, isNotFound, isUnauthorized } from "@/lib/http";
import { cleanReferralCode, readClientReferral } from "@/lib/referral";
import type { JoinResult, SessionInfo, UserChatSummary } from "@/lib/types";

function parsePageLink(value: string) {
  const text = value.trim();
  try {
    const url = new URL(text, "https://chat-in-go.local");
    const parts = url.pathname.split("/").filter(Boolean);
    const ref = cleanReferralCode(url.searchParams.get("ref"));
    if (parts[0] === "p" && parts[1]) return { slug: parts[1], ref };
    if (/^[a-z0-9-]+$/i.test(text)) return { slug: text, ref };
  } catch {
    if (text.startsWith("/p/")) {
      const slug = text.slice(3).split(/[/?#]/)[0] || null;
      return { slug, ref: "" };
    }
    if (/^[a-z0-9-]+$/i.test(text)) return { slug: text, ref: "" };
  }
  return { slug: null as string | null, ref: "" };
}

export function UserInbox() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedChat = searchParams.get("chat") ?? "";
  const [chats, setChats] = useState<UserChatSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [joining, setJoining] = useState(false);
  const [canManagePages, setCanManagePages] = useState(false);
  const [referralCode, setReferralCode] = useState("");
  const [copiedRef, setCopiedRef] = useState(false);
  const origin = useOrigin();
  const listOnly = useRef(false);
  const requestedChatRef = useRef(requestedChat);
  const activeId = requestedChat || selectedId;

  useEffect(() => {
    requestedChatRef.current = requestedChat;
  }, [requestedChat]);

  useEffect(() => {
    let cancelled = false;
    let sessionReady = false;

    async function load(includeSession: boolean) {
      try {
        const chatsRequest = api<{
          chats: UserChatSummary[];
          referralCode?: string | null;
        }>("/api/me/chats");
        let session: SessionInfo | null = null;
        let data: {
          chats: UserChatSummary[];
          referralCode?: string | null;
        };
        if (includeSession || !sessionReady) {
          const [chats, nextSession] = await Promise.all([
            chatsRequest,
            api<SessionInfo>("/api/auth/session"),
          ]);
          data = chats;
          session = nextSession;
          sessionReady = true;
        } else {
          data = await chatsRequest;
        }
        if (cancelled) return;
        setChats(data.chats);
        setReferralCode(data.referralCode ?? "");
        if (session) setCanManagePages(session.canManagePages);
        setSelectedId((current) => {
          if (listOnly.current) return "";
          const fromUrl = requestedChatRef.current;
          if (
            fromUrl &&
            data.chats.some((chat) => chat.conversationId === fromUrl)
          ) {
            return fromUrl;
          }
          if (
            current &&
            data.chats.some((chat) => chat.conversationId === current)
          ) {
            return current;
          }
          return "";
        });
      } catch (caught) {
        if (cancelled) return;
        if (isUnauthorized(caught)) {
          router.replace("/login");
          return;
        }
        if (isForbidden(caught)) {
          router.replace("/pages");
          return;
        }
        setError(
          caught instanceof Error ? caught.message : "Could not load chats.",
        );
        setChats([]);
      }
    }
    void load(true);
    return () => {
      cancelled = true;
    };
  }, [router]);

  const {
    thread,
    setThread,
    replyTo,
    setReplyTo,
    sendError,
    setSendError,
    send,
    act,
  } = useChatThread({
    conversationId: activeId,
    sender: "visitor",
    onLiveError: (caught) => {
      if (isUnauthorized(caught)) router.replace("/login");
      if (isForbidden(caught)) router.replace("/pages");
      if (isNotFound(caught)) {
        listOnly.current = true;
        setSelectedId("");
        setThread(null);
        router.replace("/inbox");
      }
    },
  });

  useEffect(() => {
    function clearUnread(conversationId: string) {
      if (!conversationId) return;
      setChats((current) =>
        current
          ? current.map((chat) =>
              chat.conversationId === conversationId &&
              chat.joinStatus !== "pending"
                ? { ...chat, unreadCount: 0 }
                : chat,
            )
          : current,
      );
    }
    if (activeId) clearUnread(activeId);
    function onNotificationsChanged(event: Event) {
      const conversationId = (event as CustomEvent<{ conversationId?: string }>)
        .detail?.conversationId;
      if (conversationId) clearUnread(conversationId);
    }
    window.addEventListener(NOTIFICATIONS_CHANGED, onNotificationsChanged);
    return () => {
      window.removeEventListener(NOTIFICATIONS_CHANGED, onNotificationsChanged);
    };
  }, [activeId]);

  useEffect(() => {
    if (!thread || thread.conversation.id !== activeId) return;
    const last = [...thread.messages].reverse().find((item) => !item.pending);
    if (!last) return;
    setChats((current) => {
      if (!current) return current;
      let changed = false;
      const next = current.map((chat) => {
        if (chat.conversationId !== thread.conversation.id) return chat;
        const body = last.body || (last.imageUrl ? "Photo" : "");
        if (
          chat.unreadCount === 0 &&
          chat.lastMessage?.createdAt === last.createdAt &&
          chat.lastMessage?.body === body
        ) {
          return chat;
        }
        changed = true;
        return {
          ...chat,
          unreadCount: 0,
          updatedAt: last.createdAt,
          lastMessage: {
            body,
            sender: last.sender,
            createdAt: last.createdAt,
          },
        };
      });
      return changed ? next : current;
    });
  }, [thread, activeId]);

  const visibleChats = useMemo(() => {
    const list = chats ?? [];
    const text = query.trim().toLowerCase();
    if (!text) return list;
    return list.filter(
      (chat) =>
        chat.pageName.toLowerCase().includes(text) ||
        chat.lastMessage?.body.toLowerCase().includes(text),
    );
  }, [chats, query]);

  function openConversation(conversationId: string) {
    listOnly.current = false;
    setSendError("");
    setReplyTo(null);
    setSelectedId(conversationId);
    if (conversationId !== activeId) setThread(null);
    router.replace(`/inbox?chat=${conversationId}`);
  }

  async function copyReferral(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedRef(true);
      window.setTimeout(() => setCopiedRef(false), 2000);
    } catch {
      setError("Could not copy the referral link.");
    }
  }

  async function openLink(event: React.FormEvent) {
    event.preventDefault();
    const parsed = parsePageLink(link);
    if (!parsed.slug) {
      setError("Paste a page link or slug, such as /p/northside-studio.");
      return;
    }
    setError("");
    setJoining(true);
    try {
      const result = await api<JoinResult>(`/api/p/${parsed.slug}/join`, {
        method: "POST",
        body: JSON.stringify({
          ref: parsed.ref || readClientReferral() || undefined,
        }),
      });
      setLink("");
      openConversation(result.conversationId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not open that page.",
      );
    } finally {
      setJoining(false);
    }
  }

  if (!chats && !error) return <Loading label="Loading chats" />;

  const active =
    chats?.find((chat) => chat.conversationId === activeId) ?? null;
  const referralChat = active ?? chats?.[0] ?? null;
  const referralUrl =
    origin && referralCode && referralChat
      ? `${origin}/p/${referralChat.pageSlug}?ref=${referralCode}`
      : "";

  return (
    <div className="flex h-dvh flex-col bg-canvas">
      <TopBar
        variant="canvas"
        leading={
          <Link href="/inbox" className="min-w-0" aria-label="Chat-in-go">
            <Brand size="sm" wordmark={false} />
          </Link>
        }
      >
        {canManagePages ? (
          <Link href="/pages" className="btn btn-sm shrink-0">
            Switch to pages view
          </Link>
        ) : null}
      </TopBar>
      <div className="flex min-h-0 min-w-0 flex-1 px-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:pl-[max(0.5rem,env(safe-area-inset-left))] sm:pr-[max(0.5rem,env(safe-area-inset-right))] sm:pb-2">
        <ChatFrame
          showThread={Boolean(activeId)}
          sidebar={
            <div className="chat-side flex h-full min-h-0 flex-col">
              <div className="px-2.5 pt-2.5 pb-1.5 sm:px-3 sm:pt-3">
                <h1 className="text-base font-semibold tracking-tight sm:text-lg">
                  Chats
                </h1>
                <label className="field-chip mt-2">
                  <svg
                    className="field-chip-icon"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                  >
                    <circle
                      cx="7"
                      cy="7"
                      r="4.25"
                      stroke="currentColor"
                      strokeWidth="1.6"
                    />
                    <path
                      d="m10.2 10.2 3.3 3.3"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  </svg>
                  <input
                    className="field"
                    value={query}
                    placeholder="Search chats"
                    onChange={(event) => setQuery(event.target.value)}
                    aria-label="Search chats"
                  />
                </label>
                <form
                  className="field-chip mt-1.5"
                  onSubmit={(event) => void openLink(event)}
                >
                  <svg
                    className="field-chip-icon"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M6.6 9.4a2.8 2.8 0 0 0 4 0l1.5-1.5a2.8 2.8 0 1 0-4-4L7.4 4.6"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                    <path
                      d="M9.4 6.6a2.8 2.8 0 0 0-4 0L3.9 8.1a2.8 2.8 0 1 0 4 4l.7-.7"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  </svg>
                  <input
                    className="field"
                    value={link}
                    placeholder="Paste a page link"
                    onChange={(event) => setLink(event.target.value)}
                    aria-label="Page link"
                  />
                  <button
                    className="btn btn-sm shrink-0 rounded-full px-3"
                    type="submit"
                    disabled={joining}
                  >
                    {joining ? "Opening" : "Join"}
                  </button>
                </form>
                <div className="mt-1.5 flex items-center gap-1.5 rounded-xl bg-soft px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold leading-tight">
                      Referral link
                    </p>
                    <p className="mt-0.5 truncate text-[11px] leading-4 text-muted">
                      {referralUrl ||
                        "Join a page, then share a referral link for that chat."}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm shrink-0 rounded-full px-2.5"
                    disabled={!referralUrl}
                    onClick={() => void copyReferral(referralUrl)}
                  >
                    {copiedRef ? "Copied" : "Copy"}
                  </button>
                </div>
                {error ? (
                  <div className="mt-2">
                    <Alert>{error}</Alert>
                  </div>
                ) : null}
              </div>
              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 py-1.5 sm:px-3">
                {visibleChats.length === 0 ? (
                  <p className="px-2 py-4 text-xs leading-5 text-muted">
                    {chats && chats.length === 0
                      ? "Paste a page link or scan a QR code to start messaging."
                      : "No chats match that search."}
                  </p>
                ) : (
                  visibleChats.map((chat) => (
                    <ConversationItem
                      key={chat.conversationId}
                      name={chat.pageName}
                      imageUrl={chat.pageImageUrl}
                      kind="page"
                      preview={
                        chat.joinStatus === "pending"
                          ? "Request pending"
                          : chat.lastMessage
                            ? chat.lastMessage.body
                            : "Joined, no message yet"
                      }
                      time={chat.updatedAt}
                      selected={chat.conversationId === activeId}
                      unreadCount={
                        chat.conversationId === activeId ? 0 : chat.unreadCount
                      }
                      pending={chat.joinStatus === "pending"}
                      onClick={() => openConversation(chat.conversationId)}
                    />
                  ))
                )}
              </div>
              <div className="shrink-0 border-t border-[var(--line)] bg-card px-2.5 py-2 sm:px-3 md:hidden">
                <InstallPrompt />
              </div>
            </div>
          }
          thread={
            active &&
            thread &&
            thread.conversation.id === active.conversationId ? (
              <>
                <ThreadHeader
                  name={thread.conversation.pageName}
                  imageUrl={thread.conversation.pageImageUrl}
                  kind="page"
                  subtitle={
                    thread.conversation.joinStatus === "pending"
                      ? "Request pending"
                      : `Joined as ${thread.conversation.visitorName}`
                  }
                  onBack={() => {
                    listOnly.current = true;
                    setSelectedId("");
                    router.replace("/inbox");
                  }}
                />
                <MessageList
                  messages={thread.messages}
                  viewer="visitor"
                  pageName={thread.conversation.pageName}
                  visitorName={thread.conversation.visitorName}
                  pageImageUrl={thread.conversation.pageImageUrl}
                  visitorImageUrl={thread.conversation.visitorImageUrl}
                  pageReadAt={thread.conversation.pageReadAt}
                  visitorReadAt={thread.conversation.visitorReadAt}
                  empty={
                    thread.conversation.joinStatus === "pending"
                      ? "Your request is pending. You can chat once this page accepts you."
                      : thread.conversation.welcome ||
                        "You're in. Send a message whenever you're ready."
                  }
                  retention={
                    thread.conversation.joinStatus === "pending"
                      ? null
                      : thread.retention
                  }
                  onReply={
                    thread.conversation.joinStatus === "pending"
                      ? undefined
                      : setReplyTo
                  }
                  onAct={
                    thread.conversation.joinStatus === "pending" ? undefined : act
                  }
                />
                {sendError ? (
                  <div className="bg-card px-3 pb-1 sm:px-4">
                    <Alert>{sendError}</Alert>
                  </div>
                ) : null}
                {thread.conversation.joinStatus === "pending" ? (
                  <JoinPendingNotice
                    title="Request pending"
                    body={`You can chat with ${thread.conversation.pageName} once they accept your request.`}
                  />
                ) : (
                  <Composer
                    placeholder={`Message ${thread.conversation.pageName}`}
                    replyTo={replyTo}
                    replyName={
                      replyTo
                        ? replyTo.sender === "visitor"
                          ? "You"
                          : thread.conversation.pageName
                        : undefined
                    }
                    onCancelReply={() => setReplyTo(null)}
                    onError={setSendError}
                    onSend={async (payload) => {
                      setSendError("");
                      await send(payload);
                    }}
                  />
                )}
              </>
            ) : (
              <EmptyThread
                title={activeId ? "Loading conversation" : "Select a chat"}
                body="Pick a conversation on the left, or join a page with its link."
              />
            )
          }
        />
      </div>
    </div>
  );
}
