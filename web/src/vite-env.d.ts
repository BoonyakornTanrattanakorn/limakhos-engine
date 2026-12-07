/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the game server (empty: same origin). */
  readonly VITE_API_BASE?: string;
  /** Google OAuth web client ID for sign-in (empty: sign-in disabled). */
  readonly VITE_GOOGLE_CLIENT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
