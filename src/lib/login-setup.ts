const DISMISS_KEY = "chatingo-setup-session-dismissed";
const NEEDED_KEY = "chatingo-setup-needed";

export function markLoginSetupNeeded() {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.removeItem(DISMISS_KEY);
    sessionStorage.setItem(NEEDED_KEY, "1");
  } catch {
    // ignore
  }
}

export function dismissLoginSetup() {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(DISMISS_KEY, "1");
    sessionStorage.removeItem(NEEDED_KEY);
  } catch {
    // ignore
  }
}

export function loginSetupDismissed() {
  if (typeof window === "undefined") return true;
  try {
    return sessionStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}
