/** Lazy loader for Google Identity Services (https://accounts.google.com/gsi/client). */

export const GSI_SRC = "https://accounts.google.com/gsi/client";

interface GsiCredentialResponse {
  credential?: string;
}

interface GsiButtonConfig {
  type?: "standard" | "icon";
  theme?: "outline" | "filled_blue" | "filled_black";
  size?: "large" | "medium" | "small";
  text?: "signin_with" | "signup_with" | "continue_with" | "signin";
  shape?: "rectangular" | "pill";
  logo_alignment?: "left" | "center";
  width?: number;
  locale?: string;
}

interface GsiId {
  initialize: (config: {
    client_id: string;
    callback: (res: GsiCredentialResponse) => void;
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
    use_fedcm_for_prompt?: boolean;
  }) => void;
  renderButton: (parent: HTMLElement, config: GsiButtonConfig) => void;
  disableAutoSelect: () => void;
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GsiId } };
  }
}

export function googleClientId(): string {
  return (import.meta.env?.VITE_GOOGLE_CLIENT_ID ?? "").trim();
}

let loading: Promise<GsiId> | null = null;

/** Inject the GSI script on first use only; a failed load can be retried. */
export function loadGoogleIdentity(): Promise<GsiId> {
  const existing = window.google?.accounts?.id;
  if (existing) return Promise.resolve(existing);
  if (loading) return loading;
  loading = new Promise<GsiId>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = GSI_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      const id = window.google?.accounts?.id;
      if (id) resolve(id);
      else reject(new Error("Google sign-in unavailable"));
    };
    script.onerror = () => reject(new Error("Google sign-in failed to load"));
    document.head.appendChild(script);
  }).catch((err) => {
    loading = null;
    document.querySelector(`script[src="${GSI_SRC}"]`)?.remove();
    throw err;
  });
  return loading;
}

let initializedFor: string | null = null;
let credentialHandler: ((credential: string) => void) | null = null;

/**
 * Render the official Google button into `parent`. `onCredential` receives the ID token;
 * GSI is initialised once, so the latest handler wins.
 */
export async function renderGoogleButton(
  parent: HTMLElement,
  opts: { clientId: string; locale: string; onCredential: (credential: string) => void },
): Promise<void> {
  const gsi = await loadGoogleIdentity();
  credentialHandler = opts.onCredential;
  if (initializedFor !== opts.clientId) {
    gsi.initialize({
      client_id: opts.clientId,
      callback: (res) => {
        if (res.credential) credentialHandler?.(res.credential);
      },
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    initializedFor = opts.clientId;
  }
  if (!parent.isConnected) return;
  parent.textContent = "";
  gsi.renderButton(parent, {
    type: "standard",
    theme: "outline",
    size: "large",
    text: "signin_with",
    shape: "rectangular",
    locale: opts.locale,
    width: Math.min(280, Math.max(200, Math.floor(parent.clientWidth) || 280)),
  });
}

/** Stop Google from silently re-selecting the previous account after sign-out. */
export function disableGoogleAutoSelect(): void {
  window.google?.accounts?.id?.disableAutoSelect();
}
