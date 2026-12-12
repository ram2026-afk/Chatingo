"use client";

import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { PageAccessPanel } from "@/components/page-access";
import { BackButton } from "@/components/back-button";
import { PageAvatar } from "@/components/brand";
import { Composer, MessageList } from "@/components/chat-ui";
import { Alert, Loading } from "@/components/loading";
import { compressImage } from "@/lib/compress-image";
import {
  ChatFrame,
  ConversationItem,
  EmptyThread,
  JoinPendingNotice,
  ThreadHeader,
} from "@/components/messenger";
import { InstallPrompt } from "@/components/install-prompt";
import { PageCustomerEmail } from "@/components/page-customer-email";
import { useOrigin } from "@/components/use-origin";
import { useChatThread } from "@/components/use-chat-thread";
import { NOTIFICATIONS_CHANGED } from "@/components/use-live-thread";
import { api, isForbidden, isNotFound, isUnauthorized } from "@/lib/http";
import type { PageDetail, SessionInfo, Thread } from "@/lib/types";
import dynamic from "next/dynamic";

const QrCode = dynamic(
  () => import("@/components/qr-code").then((mod) => mod.QrCode),
  { ssr: false },
);

export function Inbox() {
  const params = useParams<{ id: string }>();
  const requestedChat = useSearchParams().get("chat") ?? "";
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  if (!id) return <Loading compact label="Loading page" />;
  return <InboxView key={id} id={id} requestedChat={requestedChat} />;
}

function InboxView({ id, requestedChat }: { id: string; requestedChat: string }) {
  const router = useRouter();
  const [detail, setDetail] = useState<PageDetail | null>(null);
  const [activeId, setActiveId] = useState(requestedChat);
  const [handledChat, setHandledChat] = useState(requestedChat);
  if (requestedChat !== handledChat) {
    setHandledChat(requestedChat);
    if (requestedChat) setActiveId(requestedChat);
  }
  const [query, setQuery] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const [error, setError] = useState("");
  const origin = useOrigin();
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [photoSaving, setPhotoSaving] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removingCustomer, setRemovingCustomer] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const listOnly = useRef(false);
  const photoRef = useRef<HTMLInputElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    api<SessionInfo>("/api/auth/session")
      .then((session) => {
        if (!cancelled) setIsAdmin(session.role === "admin");
      })
      .catch(() => {
        if (!cancelled) setIsAdmin(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    function closeSettings() {
      setSettingsOpen(false);
      setDeleteOpen(false);
    }
    function onPointer(event: MouseEvent) {
      if (!settingsRef.current?.contains(event.target as Node)) {
        closeSettings();
      }
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") closeSettings();
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [settingsOpen]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const next = await api<PageDetail>(`/api/pages/${id}`);
        if (cancelled) return;
        setDetail(next);
        setFailed(false);
        setActiveId((current) => {
          if (listOnly.current) return "";
          if (
            current &&
            next.conversations.some((item) => item.id === current)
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
        setFailed(true);
        setError(
          caught instanceof Error
            ? caught.message
            : "Could not load this page.",
        );
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [id, router]);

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
    sender: "page",
    onLiveError: (caught) => {
      if (isUnauthorized(caught)) router.replace("/login");
      if (isForbidden(caught)) router.replace("/pages");
      if (isNotFound(caught)) {
        listOnly.current = true;
        setActiveId("");
        setThread(null);
      }
    },
  });

  useEffect(() => {
    function clearUnread(conversationId: string) {
      if (!conversationId) return;
      setDetail((current) => {
        if (!current) return current;
        return {
          ...current,
          conversations: current.conversations.map((item) =>
            item.id === conversationId && item.joinStatus !== "pending"
              ? { ...item, unreadCount: 0 }
              : item,
          ),
        };
      });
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
    setDetail((current) => {
      if (!current) return current;
      let changed = false;
      const conversations = current.conversations.map((item) => {
        if (item.id !== thread.conversation.id) return item;
        if (
          item.unreadCount === 0 &&
          item.lastMessage?.createdAt === last.createdAt &&
          item.lastMessage?.body === (last.body || (last.imageUrl ? "Photo" : ""))
        ) {
          return item;
        }
        changed = true;
        return {
          ...item,
          unreadCount: 0,
          updatedAt: last.createdAt,
          lastMessage: {
            body: last.body || (last.imageUrl ? "Photo" : ""),
            sender: last.sender,
            createdAt: last.createdAt,
          },
        };
      });
      return changed ? { ...current, conversations } : current;
    });
  }, [thread, activeId]);

  const conversations = useMemo(() => {
    const list = detail?.conversations ?? [];
    const text = query.trim().toLowerCase();
    if (!text) return list;
    return list.filter(
      (conversation) =>
        conversation.visitorName.toLowerCase().includes(text) ||
        conversation.lastMessage?.body.toLowerCase().includes(text),
    );
  }, [detail, query]);

  function openConversation(conversationId: string) {
    listOnly.current = false;
    setSendError("");
    setReplyTo(null);
    setActiveId(conversationId);
    if (conversationId !== activeId) setThread(null);
  }

  function applyPageImage(imageUrl: string | null) {
    setDetail((current) =>
      current ? { ...current, page: { ...current.page, imageUrl } } : current,
    );
    setThread((current) =>
      current
        ? {
            ...current,
            conversation: { ...current.conversation, pageImageUrl: imageUrl },
          }
        : current,
    );
  }

  async function onPagePhoto(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !detail) return;
    if (!file.type.startsWith("image/")) {
      setError("Use a JPG, PNG, WebP, or GIF image.");
      return;
    }
    setError("");
    setPhotoSaving(true);
    try {
      const form = new FormData();
      form.set("image", await compressImage(file));
      const data = await api<{ page: { imageUrl: string | null } }>(
        `/api/pages/${detail.page.id}`,
        { method: "PATCH", body: form },
      );
      applyPageImage(data.page.imageUrl);
    } catch (caught) {
      if (isUnauthorized(caught)) {
        router.replace("/login");
        return;
      }
      setError(
        caught instanceof Error ? caught.message : "Could not save the photo.",
      );
    } finally {
      setPhotoSaving(false);
    }
  }

  async function removePagePhoto() {
    if (!detail) return;
    setError("");
    setPhotoSaving(true);
    try {
      const data = await api<{ page: { imageUrl: string | null } }>(
        `/api/pages/${detail.page.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ image: null }),
        },
      );
      applyPageImage(data.page.imageUrl);
    } catch (caught) {
      if (isUnauthorized(caught)) {
        router.replace("/login");
        return;
      }
      setError(
        caught instanceof Error ? caught.message : "Could not remove the photo.",
      );
    } finally {
      setPhotoSaving(false);
    }
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy the link.");
    }
  }

  async function removeCustomer() {
    if (!activeId) return;
    setError("");
    setRemovingCustomer(true);
    try {
      const removedId = activeId;
      await api(`/api/conversations/${removedId}`, { method: "DELETE" });
      listOnly.current = true;
      setActiveId("");
      setThread(null);
      setReplyTo(null);
      setDetail((current) =>
        current
          ? {
              ...current,
              conversations: current.conversations.filter(
                (item) => item.id !== removedId,
              ),
            }
          : current,
      );
    } catch (caught) {
      if (isUnauthorized(caught)) {
        router.replace("/login");
        return;
      }
      if (isForbidden(caught)) {
        router.replace("/pages");
        return;
      }
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not remove this customer.",
      );
    } finally {
      setRemovingCustomer(false);
    }
  }

  async function acceptCustomer() {
    if (!activeId) return;
    setError("");
    setAccepting(true);
    try {
      const next = await api<Thread>(`/api/conversations/${activeId}`, {
        method: "PATCH",
        body: JSON.stringify({ accept: true }),
      });
      setThread(next);
      setDetail((current) =>
        current
          ? {
              ...current,
              conversations: current.conversations.map((item) =>
                item.id === activeId
                  ? { ...item, joinStatus: "accepted", unreadCount: 0 }
                  : item,
              ),
            }
          : current,
      );
    } catch (caught) {
      if (isUnauthorized(caught)) {
        router.replace("/login");
        return;
      }
      if (isForbidden(caught)) {
        router.replace("/pages");
        return;
      }
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not accept this request.",
      );
    } finally {
      setAccepting(false);
    }
  }

  async function removePage() {
    if (!detail) return;
    setError("");
    setDeleting(true);
    try {
      await api(`/api/pages/${detail.page.id}`, { method: "DELETE" });
      router.replace("/pages");
      router.refresh();
    } catch (caught) {
      if (isUnauthorized(caught)) {
        router.replace("/login");
        return;
      }
      if (isForbidden(caught)) {
        router.replace("/pages");
        return;
      }
      setError(
        caught instanceof Error ? caught.message : "Could not delete the page.",
      );
      setDeleting(false);
    }
  }

  if (!detail && !failed) return <Loading compact label="Loading page" />;

  if (!detail) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-4">
        <Alert>{error || "Page not found."}</Alert>
        <button
          type="button"
          className="btn"
          onClick={() => router.push("/pages")}
        >
          All pages
        </button>
      </div>
    );
  }

  const url = origin ? `${origin}/p/${detail.page.slug}` : "";
  const active =
    detail.conversations.find((item) => item.id === activeId) ?? null;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ChatFrame
        showThread={Boolean(activeId)}
        sidebar={
          <div className="chat-side flex h-full min-h-0 flex-col">
            <div className="px-2.5 pt-2.5 pb-1.5 sm:px-3 sm:pt-3">
              <div className="flex items-start gap-1.5">
                <BackButton
                  href="/pages"
                  label="Back to pages"
                  className="mt-0.5 lg:hidden"
                />
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <PageAvatar
                    name={detail.page.name}
                    imageUrl={detail.page.imageUrl}
                    size="sm"
                    kind="page"
                  />
                  <div className="min-w-0 flex-1">
                    <div
                      className="relative flex min-w-0 items-center gap-1"
                      ref={settingsRef}
                    >
                      <h1 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight sm:text-lg">
                        {detail.page.name}
                      </h1>
                      {isAdmin ? (
                        <button
                          type="button"
                          className="settings-btn"
                          aria-label="Page settings"
                          aria-haspopup="menu"
                          aria-expanded={settingsOpen}
                          onClick={() => {
                            setSettingsOpen((open) => !open);
                            setShareOpen(false);
                            setEmailOpen(false);
                            setAccessOpen(false);
                            setDeleteOpen(false);
                          }}
                        >
                          <svg
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <circle cx="12" cy="12" r="3" />
                            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09A1.65 1.65 0 0 0 15 4.6a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                          </svg>
                        </button>
                      ) : null}
                      {isAdmin && settingsOpen ? (
                        <div className="profile-panel" role="menu">
                          <div className="flex items-start justify-between gap-2">
                            <p className="min-w-0 text-[15px] font-semibold">
                              Page photo
                            </p>
                            <button
                              type="button"
                              className="settings-btn"
                              aria-label="Close"
                              onClick={() => {
                                setSettingsOpen(false);
                                setDeleteOpen(false);
                              }}
                            >
                              <svg
                                viewBox="0 0 16 16"
                                fill="none"
                                aria-hidden="true"
                              >
                                <path
                                  d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8"
                                  stroke="currentColor"
                                  strokeWidth="1.7"
                                  strokeLinecap="round"
                                />
                              </svg>
                            </button>
                          </div>
                          <p className="mt-0.5 text-xs text-muted">
                            Shown on the page, link, and inbox.
                          </p>
                          <input
                            ref={photoRef}
                            className="hidden"
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/gif"
                            onChange={(event) => void onPagePhoto(event)}
                          />
                          <button
                            type="button"
                            className="btn mt-3 w-full"
                            disabled={photoSaving}
                            onClick={() => photoRef.current?.click()}
                          >
                            {photoSaving
                              ? "Saving"
                              : detail.page.imageUrl
                                ? "Change photo"
                                : "Add photo"}
                          </button>
                          {detail.page.imageUrl ? (
                            <button
                              type="button"
                              className="btn btn-text mt-1 w-full"
                              disabled={photoSaving}
                              onClick={() => void removePagePhoto()}
                            >
                              Remove
                            </button>
                          ) : null}
                          {deleteOpen ? (
                            <div className="mt-3">
                              <p className="text-sm font-semibold">
                                Delete this page?
                              </p>
                              <p className="mt-1 text-xs leading-5 text-muted">
                                {detail.page.name} and its conversations will
                                be removed. This cannot be undone.
                              </p>
                              <div className="mt-3 grid grid-cols-2 gap-2">
                                <button
                                  type="button"
                                  className="btn btn-secondary w-full"
                                  disabled={deleting}
                                  onClick={() => setDeleteOpen(false)}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-danger w-full"
                                  disabled={deleting}
                                  onClick={() => void removePage()}
                                >
                                  {deleting ? "Deleting" : "Delete"}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-danger mt-3 w-full"
                              disabled={photoSaving}
                              onClick={() => setDeleteOpen(true)}
                            >
                              Delete page
                            </button>
                          )}
                          <div className="mt-2">
                            <Alert>{error}</Alert>
                          </div>
                        </div>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      {detail.conversations.length === 0
                        ? "No conversations yet"
                        : `${detail.conversations.length} conversation${
                            detail.conversations.length === 1 ? "" : "s"
                          }`}
                    </p>
                  </div>
                </div>
              </div>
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
              <div
                className={`mt-2 grid gap-1 ${isAdmin ? "grid-cols-3" : "grid-cols-2"}`}
              >
                <button
                  type="button"
                  className={`btn btn-sm w-full px-2 ${shareOpen ? "" : "btn-secondary"}`}
                  onClick={() => {
                    setShareOpen((open) => !open);
                    setEmailOpen(false);
                    setAccessOpen(false);
                    setSettingsOpen(false);
                    setDeleteOpen(false);
                  }}
                >
                  Share
                </button>
                <button
                  type="button"
                  className={`btn btn-sm w-full px-2 ${emailOpen ? "" : "btn-secondary"}`}
                  onClick={() => {
                    setEmailOpen((open) => !open);
                    setShareOpen(false);
                    setAccessOpen(false);
                    setSettingsOpen(false);
                    setDeleteOpen(false);
                  }}
                >
                  Email
                </button>
                {isAdmin ? (
                  <button
                    type="button"
                    className={`btn btn-sm w-full px-2 ${accessOpen ? "" : "btn-secondary"}`}
                    onClick={() => {
                      setAccessOpen((open) => !open);
                      setShareOpen(false);
                      setEmailOpen(false);
                      setSettingsOpen(false);
                      setDeleteOpen(false);
                    }}
                  >
                    Access
                  </button>
                ) : null}
              </div>
              {shareOpen ? (
                <div className="mt-2 rounded-xl bg-soft px-2.5 py-2">
                  <p className="break-all text-xs leading-5 text-muted">
                    {url || "Preparing link"}
                  </p>
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                    <button
                      type="button"
                      className="btn w-full sm:w-auto"
                      onClick={() => void copyLink(url)}
                      disabled={!url}
                    >
                      {copied ? "Copied" : "Copy link"}
                    </button>
                    {url ? (
                      <a
                        className="btn btn-secondary w-full sm:w-auto"
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open
                      </a>
                    ) : null}
                  </div>
                  <div className="mt-3 flex justify-center">
                    {url ? (
                      <QrCode
                        value={url}
                        label={`QR code for ${detail.page.name}`}
                      />
                    ) : null}
                  </div>
                </div>
              ) : null}
              {emailOpen ? (
                <PageCustomerEmail
                  pageId={detail.page.id}
                  pageName={detail.page.name}
                />
              ) : null}
              {isAdmin && accessOpen ? (
                <PageAccessPanel pageId={detail.page.id} />
              ) : null}
              {error ? (
                <div className="mt-2">
                  <Alert>{error}</Alert>
                </div>
              ) : null}
            </div>
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 py-1.5 sm:px-3">
              {conversations.length === 0 ? (
                <p className="px-2 py-4 text-xs leading-5 text-muted">
                  {detail.conversations.length === 0
                    ? "No one has joined yet. Share the page to start chatting."
                    : "No chats match that search."}
                </p>
              ) : (
                conversations.map((conversation) => (
                  <ConversationItem
                    key={conversation.id}
                    name={conversation.visitorName}
                    imageUrl={conversation.visitorImageUrl}
                    kind="person"
                    preview={
                      conversation.joinStatus === "pending"
                        ? "Wants to join"
                        : conversation.lastMessage
                          ? conversation.lastMessage.body
                          : "Joined, no message yet"
                    }
                    time={conversation.updatedAt}
                    selected={conversation.id === activeId}
                    unreadCount={
                      conversation.joinStatus === "pending"
                        ? 1
                        : conversation.id === activeId
                          ? 0
                          : conversation.unreadCount
                    }
                    pending={conversation.joinStatus === "pending"}
                    onClick={() => openConversation(conversation.id)}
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
          active && thread && thread.conversation.id === active.id ? (
            <>
              <ThreadHeader
                name={thread.conversation.visitorName}
                imageUrl={thread.conversation.visitorImageUrl}
                kind="person"
                subtitle={
                  thread.conversation.joinStatus === "pending"
                    ? "Wants to join this page"
                    : `Messaging ${thread.conversation.pageName}`
                }
                onBack={() => {
                  listOnly.current = true;
                  setActiveId("");
                }}
                onRemoveCustomer={removeCustomer}
                removingCustomer={removingCustomer}
              />
              <MessageList
                messages={thread.messages}
                viewer="page"
                pageName={thread.conversation.pageName}
                visitorName={thread.conversation.visitorName}
                pageImageUrl={thread.conversation.pageImageUrl}
                visitorImageUrl={thread.conversation.visitorImageUrl}
                pageReadAt={thread.conversation.pageReadAt}
                visitorReadAt={thread.conversation.visitorReadAt}
                empty={
                  thread.conversation.joinStatus === "pending"
                    ? `${thread.conversation.visitorName} asked to join. Accept to start chatting.`
                    : "No messages yet. Reply when they write in."
                }
                retention={
                  thread.conversation.joinStatus === "pending"
                    ? null
                    : thread.retention
                }
                referredBy={thread.conversation.referredByName}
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
                  title="Join request"
                  body={`${thread.conversation.visitorName} wants to chat with this page.`}
                  action={
                    <button
                      type="button"
                      className="btn mt-3 w-full"
                      disabled={accepting}
                      onClick={() => void acceptCustomer()}
                    >
                      {accepting ? "Accepting" : "Accept"}
                    </button>
                  }
                />
              ) : (
                <Composer
                  placeholder={`Message ${thread.conversation.visitorName}`}
                  replyTo={replyTo}
                  replyName={
                    replyTo
                      ? replyTo.sender === "page"
                        ? "You"
                        : thread.conversation.visitorName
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
              body="Choose someone from the sidebar to see the message history."
              name={detail.page.name}
              imageUrl={detail.page.imageUrl}
              kind="page"
            />
          )
        }
      />
    </div>
  );
}
