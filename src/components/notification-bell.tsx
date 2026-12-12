"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/loading";
import { NOTIFICATIONS_CHANGED } from "@/components/use-live-thread";
import { api, isForbidden, isUnauthorized } from "@/lib/http";
import { formatChatTime } from "@/lib/time";
import type { NotificationFeed, NotificationItem } from "@/lib/types";

const TITLE_COUNT = /^\(\d+\+?\)\s+/;

type PushState = "unsupported" | "blocked" | "off" | "on";

function pushSupported() {
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

function keyBytes(base64: string) {
  const padded = `${base64}${"=".repeat((4 - (base64.length % 4)) % 4)}`
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const raw = window.atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index);
  }
  return bytes;
}

function countLabel(count: number) {
  return count > 99 ? "99+" : String(count);
}

function showCountInTitle(count: number) {
  const base = document.title.replace(TITLE_COUNT, "");
  const next = count > 0 ? `(${countLabel(count)}) ${base}` : base;
  if (document.title !== next) document.title = next;
}

function playChime() {
  const AudioCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtor) return;
  try {
    const context = new AudioCtor();
    const gain = context.createGain();
    gain.connect(context.destination);
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.5);
    [880, 1320].forEach((frequency, index) => {
      const tone = context.createOscillator();
      tone.type = "sine";
      tone.frequency.value = frequency;
      tone.connect(gain);
      tone.start(context.currentTime + index * 0.12);
      tone.stop(context.currentTime + 0.5);
    });
    window.setTimeout(() => void context.close(), 800);
  } catch {
    return;
  }
}

export async function forgetThisDevice() {
  if (typeof window === "undefined" || !pushSupported()) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await api("/api/notifications/push", {
    method: "DELETE",
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).catch(() => undefined);
  await subscription.unsubscribe().catch(() => false);
}

export function NotificationBell() {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const lastUnread = useRef<number | null>(null);
  const [feed, setFeed] = useState<NotificationFeed | null>(null);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pushState, setPushState] = useState<PushState>("unsupported");
  const [iosHint, setIosHint] = useState(false);
  const [busy, setBusy] = useState(false);
  const refresh = useRef<() => void>(() => undefined);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const next = await api<NotificationFeed>("/api/notifications");
        if (cancelled) return;
        if (lastUnread.current !== null && next.unreadCount > lastUnread.current) {
          playChime();
        }
        lastUnread.current = next.unreadCount;
        setFeed(next);
        setHidden(false);
      } catch (caught) {
        if (cancelled) return;
        if (isUnauthorized(caught) || isForbidden(caught)) setHidden(true);
      }
    }
    refresh.current = () => void load();
    void load();
    function onWorkerMessage(event: MessageEvent) {
      if (event.data?.type === "chatingo:notification") void load();
    }
    function onNotificationsChanged(event: Event) {
      const conversationId = (event as CustomEvent<{ conversationId?: string }>)
        .detail?.conversationId;
      if (conversationId) {
        setFeed((current) => {
          if (!current) return current;
          let cleared = 0;
          const items = current.items.map((item) => {
            if (item.read || item.conversationId !== conversationId) return item;
            cleared += 1;
            return { ...item, read: true };
          });
          if (cleared === 0) return current;
          const unreadCount = Math.max(0, current.unreadCount - cleared);
          lastUnread.current = unreadCount;
          return { ...current, items, unreadCount };
        });
      }
      void load();
    }
    navigator.serviceWorker?.addEventListener("message", onWorkerMessage);
    window.addEventListener(NOTIFICATIONS_CHANGED, onNotificationsChanged);
    return () => {
      cancelled = true;
      navigator.serviceWorker?.removeEventListener("message", onWorkerMessage);
      window.removeEventListener(NOTIFICATIONS_CHANGED, onNotificationsChanged);
    };
  }, []);

  const unread = feed?.unreadCount ?? 0;

  useEffect(() => {
    showCountInTitle(unread);
    const observer = new MutationObserver(() => showCountInTitle(unread));
    observer.observe(document.head, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      showCountInTitle(0);
    };
  }, [unread]);

  useEffect(() => {
    let cancelled = false;
    async function setup() {
      const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
      const standalone = window.matchMedia("(display-mode: standalone)").matches;
      if (!pushSupported()) {
        if (!cancelled) setIosHint(ios && !standalone);
        return;
      }
      const registration = await navigator.serviceWorker.register("/sw.js", {
        scope: "/",
        updateViaCache: "none",
      });
      const subscription = await registration.pushManager.getSubscription();
      if (cancelled) return;
      if (Notification.permission === "denied") {
        setPushState("blocked");
        return;
      }
      setPushState(subscription ? "on" : "off");
      if (subscription) {
        await api("/api/notifications/push", {
          method: "POST",
          body: JSON.stringify({ subscription: subscription.toJSON() }),
        }).catch(() => undefined);
      }
    }
    void setup().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function markLocallyRead(ids: string[] | null) {
    setFeed((current) => {
      if (!current) return current;
      const items = current.items.map((item) =>
        !ids || ids.includes(item.id) ? { ...item, read: true } : item,
      );
      const cleared = current.items.filter(
        (item) => !item.read && (!ids || ids.includes(item.id)),
      ).length;
      const unreadCount = ids ? Math.max(0, current.unreadCount - cleared) : 0;
      lastUnread.current = unreadCount;
      return { ...current, items, unreadCount };
    });
  }

  function openItem(item: NotificationItem) {
    setOpen(false);
    if (!item.read) {
      markLocallyRead([item.id]);
      void api("/api/notifications", {
        method: "PATCH",
        body: JSON.stringify({ ids: [item.id] }),
      }).catch(() => undefined);
    }
    router.push(item.url);
  }

  async function markAllRead() {
    setError("");
    markLocallyRead(null);
    try {
      await api("/api/notifications", {
        method: "PATCH",
        body: JSON.stringify({ all: true }),
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update.");
      refresh.current();
    }
  }

  async function setEmail(enabled: boolean) {
    setError("");
    setFeed((current) =>
      current ? { ...current, emailEnabled: enabled } : current,
    );
    try {
      await api("/api/notifications/settings", {
        method: "PATCH",
        body: JSON.stringify({ emailEnabled: enabled }),
      });
    } catch (caught) {
      setFeed((current) =>
        current ? { ...current, emailEnabled: !enabled } : current,
      );
      setError(caught instanceof Error ? caught.message : "Could not save.");
    }
  }

  async function enablePush() {
    if (!feed?.pushKey) return;
    setError("");
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setPushState(permission === "denied" ? "blocked" : "off");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(feed.pushKey),
        }));
      await api("/api/notifications/push", {
        method: "POST",
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
      setPushState("on");
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not turn on notifications.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function disablePush() {
    setError("");
    setBusy(true);
    try {
      await forgetThisDevice();
      setPushState("off");
    } finally {
      setBusy(false);
    }
  }

  if (hidden) return null;

  const items = feed?.items ?? [];

  return (
    <div className="profile-menu" ref={rootRef}>
      <button
        type="button"
        className="bell-btn"
        aria-label={
          unread > 0 ? `Notifications, ${unread} unread` : "Notifications"
        }
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => {
            const next = !value;
            if (next) refresh.current();
            return next;
          });
          setError("");
        }}
      >
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M5 8.2a5 5 0 0 1 10 0v2.6l1.4 2.6H3.6L5 10.8V8.2Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path
            d="M8.2 15.6a1.9 1.9 0 0 0 3.6 0"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
        {unread > 0 ? <span className="bell-count">{countLabel(unread)}</span> : null}
      </button>
      {open ? (
        <div className="profile-panel notify-panel" role="menu">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[15px] font-semibold">Notifications</p>
            {unread > 0 ? (
              <button
                type="button"
                className="btn btn-text btn-sm"
                onClick={() => void markAllRead()}
              >
                Mark all read
              </button>
            ) : null}
          </div>
          {feed?.needsSetup ? (
            <p className="mt-2 text-xs leading-5 text-muted">
              Notifications need a database update. Run
              supabase/notifications.sql in the Supabase SQL editor.
            </p>
          ) : null}
          <div className="notify-list">
            {items.length === 0 ? (
              <p className="px-2 py-6 text-center text-sm text-muted">
                You&apos;re all caught up.
              </p>
            ) : (
              items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  className={`notify-item ${item.read ? "" : "notify-item-unread"}`}
                  onClick={() => openItem(item)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-[14px] font-semibold">
                        {item.title}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted">
                        {formatChatTime(item.updatedAt)}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-[13px] text-muted">
                      {item.count > 1
                        ? `${item.count} new messages · ${item.body}`
                        : item.body}
                    </span>
                  </span>
                  {item.read ? null : (
                    <span className="notify-dot" aria-label="Unread" />
                  )}
                </button>
              ))
            )}
          </div>
          <div className="notify-settings">
            {feed?.emailAvailable ? (
              <label className="notify-toggle">
                <input
                  type="checkbox"
                  checked={feed.emailEnabled}
                  onChange={(event) => void setEmail(event.target.checked)}
                />
                <span>Email me when a page replies</span>
              </label>
            ) : null}
            {feed?.pushKey ? (
              pushState === "on" ? (
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px]">Device notifications are on.</p>
                  <button
                    type="button"
                    className="btn btn-text btn-sm"
                    disabled={busy}
                    onClick={() => void disablePush()}
                  >
                    Turn off
                  </button>
                </div>
              ) : pushState === "off" ? (
                <button
                  type="button"
                  className="btn w-full"
                  disabled={busy}
                  onClick={() => void enablePush()}
                >
                  {busy ? "Turning on" : "Turn on device notifications"}
                </button>
              ) : pushState === "blocked" ? (
                <p className="text-xs leading-5 text-muted">
                  Notifications are blocked for this site. Allow them in your
                  browser settings, then reload.
                </p>
              ) : iosHint ? (
                <p className="text-xs leading-5 text-muted">
                  On iPhone, open Chat-in-go from your Home Screen icon first.
                  Use Share → Add to Home Screen in Safari, then turn
                  notifications on here.
                </p>
              ) : null
            ) : null}
          </div>
          <div className="mt-2">
            <Alert>{error}</Alert>
          </div>
        </div>
      ) : null}
    </div>
  );
}
