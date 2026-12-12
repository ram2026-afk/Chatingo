"use client";

import { useEffect, useState } from "react";
import {
  InstallCard,
  isStandaloneApp,
  shouldShowInstall,
} from "@/components/install-prompt";
import { Alert } from "@/components/loading";
import { api } from "@/lib/http";
import {
  dismissLoginSetup,
  loginSetupDismissed,
} from "@/lib/login-setup";
import type { NotificationFeed } from "@/lib/types";

type PushState = "loading" | "unsupported" | "blocked" | "off" | "on" | "ios";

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

function isIosDevice() {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/** Centered install + notifications prompt right after login. */
export function LoginSetup() {
  const [open, setOpen] = useState(false);
  const [showInstall, setShowInstall] = useState(false);
  const [pushState, setPushState] = useState<PushState>("loading");
  const [pushKey, setPushKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function setup() {
      if (loginSetupDismissed()) return;

      const install = shouldShowInstall();
      let push: PushState = "unsupported";
      let key: string | null = null;

      try {
        const feed = await api<NotificationFeed>("/api/notifications");
        key = feed.pushKey;
      } catch {
        // still show install if needed
      }

      if (cancelled) return;

      if (key && pushSupported()) {
        try {
          const registration = await navigator.serviceWorker.register("/sw.js", {
            scope: "/",
            updateViaCache: "none",
          });
          const subscription = await registration.pushManager.getSubscription();
          if (Notification.permission === "denied") {
            push = "blocked";
          } else if (subscription) {
            push = "on";
            await api("/api/notifications/push", {
              method: "POST",
              body: JSON.stringify({ subscription: subscription.toJSON() }),
            }).catch(() => undefined);
          } else {
            push = "off";
          }
        } catch {
          push = "unsupported";
        }
      } else if (key && isIosDevice() && !isStandaloneApp()) {
        push = "ios";
      }

      if (cancelled) return;
      setPushKey(key);
      setPushState(push);
      setShowInstall(install);

      const needsPush = push === "off" || push === "ios";
      if (install || needsPush) setOpen(true);
    }

    void setup();
    return () => {
      cancelled = true;
    };
  }, []);

  function close() {
    dismissLoginSetup();
    setOpen(false);
  }

  function hideInstall() {
    setShowInstall(false);
    if (pushState !== "off" && pushState !== "ios") close();
  }

  async function enablePush() {
    if (!pushKey) return;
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
          applicationServerKey: keyBytes(pushKey),
        }));
      await api("/api/notifications/push", {
        method: "POST",
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
      setPushState("on");
      if (!showInstall) close();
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

  if (!open) return null;

  const needsPush = pushState === "off" || pushState === "ios";
  if (!showInstall && !needsPush && pushState !== "blocked") return null;

  return (
    <div className="login-setup" role="dialog" aria-modal="true" aria-label="Get set up">
      <button
        type="button"
        className="login-setup-backdrop"
        aria-label="Close setup"
        onClick={close}
      />
      <div className="login-setup-panel">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[15px] font-semibold leading-tight">Welcome back</p>
            <p className="mt-1 text-[12px] leading-4 text-muted">
              Turn on alerts and add Chat-in-go so you never miss a message.
            </p>
          </div>
          <button
            type="button"
            className="install-close"
            aria-label="Not now"
            onClick={close}
          >
            <CloseIcon />
          </button>
        </div>

        {showInstall ? (
          <div className="mt-3">
            <InstallCard onDismiss={hideInstall} autoFocusInstall />
          </div>
        ) : null}

        {pushState === "off" ? (
          <div className="login-setup-notify mt-3">
            <p className="text-[13px] font-semibold leading-tight">
              Turn on notifications
            </p>
            <p className="mt-1 text-[11px] leading-4 text-muted">
              Get alerted when someone messages you, even if Chat-in-go is closed.
            </p>
            <button
              type="button"
              className="btn mt-3 w-full"
              disabled={busy}
              onClick={() => void enablePush()}
            >
              {busy ? "Turning on" : "Turn on notifications"}
            </button>
          </div>
        ) : null}

        {pushState === "ios" ? (
          <div className="login-setup-notify mt-3">
            <p className="text-[13px] font-semibold leading-tight">
              Notifications on iPhone
            </p>
            <p className="mt-1 text-[11px] leading-4 text-muted">
              Add Chat-in-go to your Home Screen first, open it from that icon,
              then turn on notifications.
            </p>
          </div>
        ) : null}

        {pushState === "blocked" ? (
          <div className="login-setup-notify mt-3">
            <p className="text-[13px] font-semibold leading-tight">
              Notifications are blocked
            </p>
            <p className="mt-1 text-[11px] leading-4 text-muted">
              Allow notifications for this site in your browser settings, then
              reload.
            </p>
          </div>
        ) : null}

        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>

        <button type="button" className="btn btn-text btn-sm mt-2 w-full" onClick={close}>
          Not now
        </button>
      </div>
    </div>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="m4 4 8 8M12 4 4 12"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}
