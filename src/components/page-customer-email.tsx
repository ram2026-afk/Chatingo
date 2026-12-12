"use client";

import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/loading";
import { LIMITS } from "@/lib/constants";
import { api } from "@/lib/http";

type EmailInfo = {
  recipientCount: number;
  emailConfigured: boolean;
};

type EmailResult = {
  total: number;
  sent: number;
  failed: number;
};

const ACCEPT =
  ".pdf,.png,.jpg,.jpeg,.webp,.gif,.txt,.csv,.doc,.docx,.xls,.xlsx,.zip,application/pdf,image/*,text/plain,text/csv,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/zip";

export function PageCustomerEmail({
  pageId,
  pageName,
}: {
  pageId: string;
  pageName: string;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [info, setInfo] = useState<EmailInfo | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<EmailResult | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const next = await api<EmailInfo>(`/api/pages/${pageId}/email`);
        if (!cancelled) {
          setInfo(next);
          setError("");
        }
      } catch (caught) {
        if (cancelled) return;
        setError(
          caught instanceof Error
            ? caught.message
            : "Could not load customers.",
        );
        setInfo({ recipientCount: 0, emailConfigured: false });
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [pageId]);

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
      const next = await api<EmailResult>(`/api/pages/${pageId}/email`, {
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
      setError("This page has no customers with email yet.");
      return;
    }
    setConfirming(true);
  }

  const count = info?.recipientCount ?? 0;

  return (
    <div className="mt-2 rounded-xl bg-soft px-2.5 py-2">
      <p className="text-[11px] font-semibold leading-tight">
        Email customers
      </p>
      <p className="mt-0.5 text-[11px] leading-4 text-muted">
        Send one message to everyone who joined {pageName}
        {info ? (
          <>
            {" "}
            (<span className="font-semibold text-ink">{count}</span>{" "}
            {count === 1 ? "customer" : "customers"})
          </>
        ) : null}
        . Each email includes a link to open this page’s chat.
      </p>
      {!info && !error ? (
        <p className="mt-2 text-[11px] text-muted">Loading…</p>
      ) : (
        <form className="mt-2 space-y-2" onSubmit={onSubmit}>
          {!info?.emailConfigured ? (
            <Alert>
              Email is not configured. Add RESEND_API_KEY and EMAIL_FROM.
            </Alert>
          ) : null}
          <input
            className="field text-sm"
            value={subject}
            maxLength={LIMITS.emailSubject}
            placeholder="Subject"
            onChange={(event) => {
              setSubject(event.target.value);
              setConfirming(false);
              setResult(null);
            }}
            required
          />
          <textarea
            className="field min-h-24 resize-y py-2 text-sm"
            value={body}
            maxLength={LIMITS.emailBody}
            placeholder="Message for this page’s customers"
            onChange={(event) => {
              setBody(event.target.value);
              setConfirming(false);
              setResult(null);
            }}
            required
          />
          <input
            ref={fileRef}
            className="hidden"
            type="file"
            accept={ACCEPT}
            onChange={onFile}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => fileRef.current?.click()}
            >
              {attachment ? "Change file" : "Add file"}
            </button>
            {attachment ? (
              <>
                <span className="min-w-0 truncate text-[11px] text-muted">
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
              <span className="text-[11px] text-muted">Optional</span>
            )}
          </div>
          <Alert>{error}</Alert>
          {result ? (
            <p className="rounded-lg bg-card px-2.5 py-2 text-[11px] text-ink">
              Sent to {result.sent} of {result.total}
              {result.failed > 0
                ? ` · ${result.failed} failed. Check Resend.`
                : "."}
            </p>
          ) : null}
          {confirming ? (
            <div className="rounded-lg bg-card px-2.5 py-2">
              <p className="text-[12px] font-semibold">
                Send to {count} {count === 1 ? "customer" : "customers"}?
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={sending}
                  onClick={() => void send()}
                >
                  {sending ? "Sending…" : "Send now"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-text"
                  disabled={sending}
                  onClick={() => setConfirming(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="submit"
              className="btn btn-sm w-full"
              disabled={sending || !info?.emailConfigured || count < 1}
            >
              Email all customers
            </button>
          )}
        </form>
      )}
    </div>
  );
}
