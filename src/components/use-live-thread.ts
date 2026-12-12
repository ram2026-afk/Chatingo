"use client";

import { useEffect, useRef } from "react";
import { api } from "@/lib/http";
import { mergeMessages } from "@/lib/time";
import type { Thread } from "@/lib/types";

export function mergeLiveThread(current: Thread | null, next: Thread): Thread {
  if (!current || current.conversation.id !== next.conversation.id) return next;
  return {
    conversation: next.conversation,
    messages: mergeMessages(current.messages, next.messages),
    retention: next.retention,
  };
}

/** Loads a conversation once when selected. No background polling. */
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

    async function load() {
      try {
        const next = await api<Thread>(
          `/api/conversations/${conversationId}?markRead=1`,
        );
        if (!cancelled) onThreadRef.current(next);
      } catch (error) {
        if (!cancelled) onErrorRef.current?.(error);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [conversationId]);
}
