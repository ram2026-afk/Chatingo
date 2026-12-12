"use client";

import { useEffect, useRef } from "react";
import { api } from "@/lib/http";
import { mergeMessages } from "@/lib/time";
import type { Thread } from "@/lib/types";

const POLL_MS = 4000;

export function mergeLiveThread(current: Thread | null, next: Thread): Thread {
  if (!current || current.conversation.id !== next.conversation.id) return next;
  return {
    conversation: next.conversation,
    messages: mergeMessages(current.messages, next.messages),
    retention: next.retention,
  };
}

export const NOTIFICATIONS_CHANGED = "chatingo:notifications-changed";

export function notifyNotificationsChanged(conversationId?: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(NOTIFICATIONS_CHANGED, {
      detail: { conversationId: conversationId ?? null },
    }),
  );
}

function threadFingerprint(thread: Thread) {
  const last = thread.messages[thread.messages.length - 1];
  return [
    thread.messages.length,
    last?.id ?? "",
    last?.body ?? "",
    thread.conversation.pageReadAt ?? "",
    thread.conversation.visitorReadAt ?? "",
    thread.conversation.joinStatus,
  ].join("|");
}

/** Loads the open conversation, then lightly polls for new messages while visible. */
export function useLiveThread({
  conversationId,
  onThread,
  onError,
}: {
  conversationId?: string;
  onThread: (thread: Thread) => void;
  onError?: (error: unknown) => void;
}) {
  const onThreadRef = useRef(onThread);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onThreadRef.current = onThread;
    onErrorRef.current = onError;
  });

  useEffect(() => {
    if (!conversationId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let fingerprint = "";
    let firstLoad = true;

    function clearTimer() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }

    function schedule(delay = POLL_MS) {
      clearTimer();
      if (cancelled) return;
      timer = setTimeout(() => {
        void tick();
      }, delay);
    }

    async function load(markRead: boolean) {
      const next = await api<Thread>(
        `/api/conversations/${conversationId}${markRead ? "?markRead=1" : ""}`,
      );
      if (cancelled) return null;
      const nextFingerprint = threadFingerprint(next);
      const changed = nextFingerprint !== fingerprint;
      fingerprint = nextFingerprint;
      onThreadRef.current(next);
      return { next, changed };
    }

    async function tick() {
      if (cancelled || inFlight) {
        schedule();
        return;
      }
      if (document.visibilityState === "hidden") {
        schedule();
        return;
      }

      inFlight = true;
      try {
        const markRead = firstLoad;
        const result = await load(markRead);
        if (!result || cancelled) return;

        if (firstLoad) {
          firstLoad = false;
          notifyNotificationsChanged(conversationId);
          void api("/api/notifications", {
            method: "PATCH",
            body: JSON.stringify({ conversationId }),
          })
            .catch(() => undefined)
            .finally(() => notifyNotificationsChanged(conversationId));
        } else if (result.changed) {
          // New activity while this chat is open: mark read + refresh badges.
          void load(true)
            .then(() => notifyNotificationsChanged(conversationId))
            .catch(() => undefined);
        }
      } catch (error) {
        if (!cancelled) onErrorRef.current?.(error);
      } finally {
        inFlight = false;
        schedule();
      }
    }

    function onVisibility() {
      if (cancelled) return;
      if (document.visibilityState === "visible") {
        schedule(0);
      } else {
        clearTimer();
      }
    }

    void tick();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [conversationId]);
}
