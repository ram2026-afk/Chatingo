"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { BackButton } from "@/components/back-button";
import { Alert } from "@/components/loading";
import { LIMITS } from "@/lib/constants";
import { api, isForbidden, isUnauthorized } from "@/lib/http";
import type { SessionInfo } from "@/lib/types";

type BroadcastInfo = {
  recipientCount: number;
  emailConfigured: boolean;
};

type BroadcastResult = {
  total: number;
  sent: number;
  failed: number;
};

const ACCEPT =
  ".pdf,.png,.jpg,.jpeg,.webp,.gif,.txt,.csv,.doc,.docx,.xls,.xlsx,.zip,application/pdf,image/*,text/plain,text/csv,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/zip";

export function BroadcastEmailForm() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [info, setInfo] = useState<BroadcastInfo | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<BroadcastResult | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const session = await api<SessionInfo>("/api/auth/session");
        if (cancelled) return;
        if (session.role !== "admin") {
          router.replace("/pages");
          return;
        }
        const next = await api<BroadcastInfo>("/api/admin/broadcast");
        if (!cancelled) setInfo(next);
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
          caught instanceof Error ? caught.message : "Could not load users.",
        );
        setInfo({ recipientCount: 0, emailConfigured: false });
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [router]);

  function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (!file) return;
    if (file.size > LIMITS.emailAttachmentBytes) {
      setError(
        `Attachment must be ${Math.round(LIMITS.emailAttachmentBytes / (1024 * 1024))} MB or smaller.`,
      );
      return;
    }
    setError("");
    setAttachment(file);
    setConfirming(false);
    setResult(null);
  }

  async function send() {
    setError("");
    setSending(true);
    setResult(null);
    try {
      const form = new FormData();
      form.set("subject", subject);
      form.set("body", body);
      if (attachment) form.set("attachment", attachment);
      const next = await api<BroadcastResult>("/api/admin/broadcast", {
        method: "POST",
        body: form,
      });
      setResult(next);
      setConfirming(false);
      if (next.failed === 0) {
        setSubject("");
        setBody("");
        setAttachment(null);
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not send the email.",
      );
      setConfirming(false);
    } finally {
      setSending(false);
    }
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setResult(null);
    if (subject.trim().length < 1) {
      setError("Enter a subject.");
      return;
    }
    if (body.trim().length < 1) {
      setError("Enter a message.");
      return;
    }
    if (!info?.emailConfigured) {
      setError("Email is not configured. Add RESEND_API_KEY and EMAIL_FROM.");
      return;
    }
    if ((info?.recipientCount ?? 0) < 1) {
      setError("There are no users to email yet.");
      return;
    }
    setConfirming(true);
  }

  if (!info && !error) {
    return (
      <main
        className="card min-h-0 flex-1"
        role="status"
        aria-live="polite"
        aria-label="Loading email form"
      />
    );
  }

  const count = info?.recipientCount ?? 0;

  return (
    <main className="card flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line px-3 py-3 sm:px-4">
        <BackButton href="/pages" label="Back to pages" />
        <h1 className="min-w-0 truncate text-lg font-semibold tracking-tight">
          Email all users
        </h1>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        <div className="mx-auto w-full max-w-xl">
          <p className="text-sm leading-6 text-muted">
            Write one message and send it to every account in Chat-in-go
            {count > 0 ? (
              <>
                {" "}
                (<span className="font-semibold text-ink">{count}</span>{" "}
                {count === 1 ? "user" : "users"})
              </>
            ) : null}
            . You can attach one file.
          </p>
          {!info?.emailConfigured ? (
            <div className="mt-3">
              <Alert>
                Email is not configured. Add RESEND_API_KEY and EMAIL_FROM in
                your environment.
              </Alert>
            </div>
          ) : null}
          <form className="mt-5 space-y-4" onSubmit={onSubmit}>
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold">Subject</span>
              <input
                className="field"
                value={subject}
                maxLength={LIMITS.emailSubject}
                placeholder="Announcement"
                onChange={(event) => {
                  setSubject(event.target.value);
                  setConfirming(false);
                  setResult(null);
                }}
                required
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold">Message</span>
              <textarea
                className="field min-h-40 resize-y py-3"
                value={body}
                maxLength={LIMITS.emailBody}
                placeholder="Write the email everyone should receive."
                onChange={(event) => {
                  setBody(event.target.value);
                  setConfirming(false);
                  setResult(null);
                }}
                required
              />
            </label>
            <div>
              <span className="mb-1.5 block text-sm font-semibold">
                Attachment
              </span>
              <input
                ref={fileRef}
                className="hidden"
                type="file"
                accept={ACCEPT}
                onChange={onFile}
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => fileRef.current?.click()}
                >
                  {attachment ? "Change file" : "Add file"}
                </button>
                {attachment ? (
                  <>
                    <span className="min-w-0 truncate text-sm text-muted">
                      {attachment.name}
                    </span>
                    <button
                      type="button"
                      className="btn btn-text btn-sm"
                      onClick={() => {
                        setAttachment(null);
                        setConfirming(false);
                        setResult(null);
                      }}
                    >
                      Remove
                    </button>
                  </>
                ) : (
                  <span className="text-sm text-muted">
                    Optional · PDF, image, Word, Excel, CSV, text, or ZIP · up to{" "}
                    {Math.round(LIMITS.emailAttachmentBytes / (1024 * 1024))} MB
                  </span>
                )}
              </div>
            </div>
            <div className="pt-1">
              <Alert>{error}</Alert>
            </div>
            {result ? (
              <p className="rounded-xl bg-soft px-3 py-2.5 text-sm text-ink">
                Sent to {result.sent} of {result.total}
                {result.failed > 0
                  ? ` · ${result.failed} failed. Check the server log and Resend.`
                  : "."}
              </p>
            ) : null}
            {confirming ? (
              <div className="rounded-2xl bg-soft p-4">
                <p className="text-sm font-semibold">
                  Send this email to {count}{" "}
                  {count === 1 ? "user" : "users"}?
                </p>
                <p className="mt-1 text-sm leading-5 text-muted">
                  This cannot be undone. Everyone with an account will get it
                  {attachment ? ", with your attachment" : ""}.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn"
                    disabled={sending}
                    onClick={() => void send()}
                  >
                    {sending ? "Sending…" : "Send to everyone"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-text"
                    disabled={sending}
                    onClick={() => setConfirming(false)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="btn"
                  disabled={
                    sending || !info?.emailConfigured || count < 1
                  }
                >
                  Review and send
                </button>
                <Link href="/pages" className="btn btn-text">
                  Back to pages
                </Link>
              </div>
            )}
          </form>
        </div>
      </div>
    </main>
  );
}
