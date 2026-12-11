"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

const DISMISS_KEY = "chatingo-install-dismissed";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type DeviceHint = "hidden" | "ios" | "safari-only" | "installable";

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator &&
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone))
  );
}

function isIos() {
  const ua = navigator.userAgent;
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function isIosSafari() {
  if (!isIos()) return false;
  const ua = navigator.userAgent;
  return (
    /Safari/i.test(ua) &&
    !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|YaBrowser/i.test(ua)
  );
}

function readDeviceHint(): DeviceHint {
  if (typeof window === "undefined") return "hidden";
  if (isStandalone()) return "hidden";
  try {
    if (localStorage.getItem(DISMISS_KEY) === "1") return "hidden";
  } catch {
    return "hidden";
  }
  if (isIosSafari()) return "ios";
  if (isIos()) return "safari-only";
  return "installable";
}

function subscribeNever() {
  return () => undefined;
}

export function InstallPrompt() {
  const hint = useSyncExternalStore(
    subscribeNever,
    readDeviceHint,
    () => "hidden" as DeviceHint,
  );
  const [dismissed, setDismissed] = useState(false);
  const [deferred, setDeferred] = useState<InstallPromptEvent | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (hint !== "installable") return;
    function onPrompt(event: Event) {
      event.preventDefault();
      setDeferred(event as InstallPromptEvent);
    }
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, [hint]);

  function dismiss() {
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // ignore
    }
    setDismissed(true);
  }

  async function installAndroid() {
    if (!deferred) return;
    setBusy(true);
    try {
      await deferred.prompt();
      await deferred.userChoice;
      setDeferred(null);
      dismiss();
    } finally {
      setBusy(false);
    }
  }

  if (dismissed || hint === "hidden") return null;
  if (hint === "installable" && !deferred) return null;

  const mode = hint === "installable" ? "android" : hint;

  return (
    <div className="install-prompt" role="dialog" aria-label="Install Chat-in-go">
      <div className="install-prompt-card">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[15px] font-semibold">
              Add Chat-in-go to your Home Screen
            </p>
            {mode === "ios" ? (
              <ol className="install-steps">
                <li>
                  Tap{" "}
                  <span className="install-share" aria-label="Share">
                    <ShareIcon />
                  </span>{" "}
                  Share at the bottom of Safari
                </li>
                <li>
                  Scroll and tap <strong>Add to Home Screen</strong>
                </li>
                <li>
                  Tap <strong>Add</strong>, then open the Chat-in-go icon
                </li>
              </ol>
            ) : mode === "safari-only" ? (
              <p className="mt-1.5 text-[13px] leading-5 text-muted">
                Open this site in <strong>Safari</strong>, then tap Share and
                choose Add to Home Screen. Other browsers on iPhone cannot
                install it.
              </p>
            ) : (
              <p className="mt-1.5 text-[13px] leading-5 text-muted">
                Install Chat-in-go like an app for faster access and device
                notifications.
              </p>
            )}
          </div>
          <button
            type="button"
            className="install-close"
            aria-label="Dismiss"
            onClick={dismiss}
          >
            <CloseIcon />
          </button>
        </div>
        {mode === "android" ? (
          <button
            type="button"
            className="btn mt-3 w-full"
            disabled={busy}
            onClick={() => void installAndroid()}
          >
            {busy ? "Opening" : "Install app"}
          </button>
        ) : null}
        {mode === "ios" || mode === "safari-only" ? (
          <p className="mt-3 text-[11px] leading-4 text-muted">
            Apple does not allow websites to install themselves. Once it is on
            your Home Screen, it opens full screen like an app, and you can
            turn on notifications from the bell.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function ShareIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M10 12.5V3.5M10 3.5 7 6.5M10 3.5l3 3"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4.5 10.5v4a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2v-4"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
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
