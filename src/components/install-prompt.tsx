"use client";

import { useEffect, useState } from "react";

const DISMISS_KEY = "chatingo-install-v3-dismissed";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type Mode = "ios" | "safari-only" | "desktop";

export function isStandaloneApp() {
  if (typeof window === "undefined") return false;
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

function detectMode(): Mode {
  if (isIos()) {
    const ua = navigator.userAgent;
    const safari =
      /Safari/i.test(ua) &&
      !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|YaBrowser/i.test(ua);
    return safari ? "ios" : "safari-only";
  }
  return "desktop";
}

export function shouldShowInstall() {
  try {
    if (localStorage.getItem(DISMISS_KEY) === "1") return false;
  } catch {
    // show if storage is blocked
  }
  return !isStandaloneApp();
}

export function dismissInstallPrompt() {
  try {
    localStorage.setItem(DISMISS_KEY, "1");
  } catch {
    // ignore
  }
}

export function InstallCard({
  onDismiss,
  autoFocusInstall = false,
}: {
  onDismiss?: () => void;
  autoFocusInstall?: boolean;
}) {
  const [mode, setMode] = useState<Mode>("desktop");
  const [deferred, setDeferred] = useState<InstallPromptEvent | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setMode(detectMode());
    function onPrompt(event: Event) {
      event.preventDefault();
      setDeferred(event as InstallPromptEvent);
    }
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
    };
  }, []);

  function dismiss() {
    dismissInstallPrompt();
    onDismiss?.();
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

  return (
    <div className="install-prompt-card">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold leading-tight">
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
            <p className="mt-1 text-[11px] leading-4 text-muted">
              Open this site in <strong>Safari</strong>, then tap Share and
              choose Add to Home Screen.
            </p>
          ) : (
            <p className="mt-1 text-[11px] leading-4 text-muted">
              On your phone, open this site in Safari or Chrome, then choose{" "}
              <strong>Add to Home Screen</strong> or{" "}
              <strong>Install app</strong>.
            </p>
          )}
        </div>
        <button
          type="button"
          className="install-close"
          aria-label="Dismiss install tip"
          onClick={dismiss}
        >
          <CloseIcon />
        </button>
      </div>
      {deferred ? (
        <button
          type="button"
          className="btn mt-3 w-full"
          disabled={busy}
          autoFocus={autoFocusInstall}
          onClick={() => void installAndroid()}
        >
          {busy ? "Opening" : "Install app"}
        </button>
      ) : null}
    </div>
  );
}

/** Compact inline install tip (footer / sidebar). */
export function InstallPrompt() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (shouldShowInstall()) setVisible(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  if (!visible) return null;

  return (
    <div className="install-prompt" role="region" aria-label="Install Chat-in-go">
      <InstallCard onDismiss={() => setVisible(false)} />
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
