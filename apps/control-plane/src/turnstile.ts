// Cloudflare's Turnstile widget. It usually confirms a person without showing
// anything; when it needs a click, it appears in the container.
// https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
interface Turnstile {
  remove(widgetId: string): void;
  render(container: HTMLElement, options: Record<string, unknown>): string | undefined;
}

declare global {
  interface Window { turnstile?: Turnstile }
}

// Cloudflare asks for this exact address, never a copy of the script.
const scriptUrl = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const failedMessage = "We could not check that you are a person. Turn off any ad blocker for this page and try again.";

let loading: Promise<Turnstile> | null = null;

function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      // The next attempt loads it again.
      loading = null;
      script.remove();
      reject(new Error(failedMessage));
    };
    script.async = true;
    script.src = scriptUrl;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : fail());
    script.onerror = fail;
    document.head.append(script);
  });
  return loading;
}

// A token for one sign-up request. Each works once, so a resend needs another.
export async function turnstileToken(siteKey: string, container: HTMLElement): Promise<string> {
  const turnstile = await loadTurnstile();
  return new Promise((resolve, reject) => {
    // The widget calls back after render returns, so its ID is known by then.
    let widgetId: string | undefined = undefined;
    const finish = (settle: () => void) => {
      if (widgetId) turnstile.remove(widgetId);
      container.removeAttribute("data-interactive");
      settle();
    };
    const fail = () => {
      finish(() => reject(new Error(failedMessage)));
      return true;
    };
    widgetId = turnstile.render(container, {
      action: "sign_up",
      appearance: "interaction-only",
      "before-interactive-callback": () => container.setAttribute("data-interactive", ""),
      callback: (token: string) => finish(() => resolve(token)),
      "error-callback": fail,
      retry: "never",
      sitekey: siteKey,
      size: "flexible",
      theme: document.documentElement.dataset.colorTheme === "dark" ? "dark" : "light",
      "unsupported-callback": fail,
    });
    if (!widgetId) reject(new Error(failedMessage));
  });
}
