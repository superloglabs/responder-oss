/// <reference types="vite/client" />

declare module "*.css";
declare module "@fontsource-variable/inter";

interface ImportMetaEnv {
  readonly VITE_LEGACY_AUTH_ORIGIN?: string;
  readonly VITE_LEGACY_COOKIE_DOMAIN?: string;
  readonly VITE_LEGACY_PRODUCT_ORIGIN?: string;
  readonly VITE_OTEL_TRACES_SAMPLE_RATE?: string;
  readonly VITE_POSTHOG_HOST?: string;
  readonly VITE_POSTHOG_PROJECT_TOKEN?: string;
  readonly VITE_REDDIT_PIXEL_ID?: string;
  readonly VITE_SENTRY_DSN?: string;
  readonly VITE_SNITCHER_PROFILE_ID?: string;
  readonly VITE_SENTRY_ENVIRONMENT?: string;
  readonly VITE_SENTRY_RELEASE?: string;
  readonly VITE_SENTRY_TRACES_SAMPLE_RATE?: string;
  readonly VITE_SUPERLOG_INGEST_ENDPOINT?: string;
  readonly VITE_SUPERLOG_INGEST_KEY?: string;
  readonly VITE_TELEMETRY_CALL_URL?: string;
  readonly VITE_X_ADS_SIGNUP_EVENT_ID?: string;
  readonly VITE_X_ADS_SIGNUP_EVENT_IDS?: string;
}
