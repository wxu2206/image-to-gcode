import { analyticsConsentKey, readAnalyticsConsent } from './posthog';

const token = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN as string | undefined;
const host = import.meta.env.VITE_POSTHOG_HOST as string | undefined;

// Guide content and links must work with or without analytics. Load only the
// slim SDK when configured; it shares the converter's project and identity.
const hasConsent = () => readAnalyticsConsent() === 'accepted';
if (import.meta.env.MODE !== 'test' && token?.trim() && host?.trim() && hasConsent()) {
  void import('posthog-js/dist/module.slim.no-external.js').then(({ default: posthog }) => {
    if (!hasConsent()) return;
    const sdk = posthog.init(token.trim(), {
      api_host: host.trim(),
      defaults: '2026-08-30',
      opt_out_capturing_by_default: true,
      opt_out_persistence_by_default: true,
      capture_pageview: true,
      capture_pageleave: false,
      autocapture: false,
      disable_session_recording: true,
      capture_exceptions: false,
      capture_performance: false,
      capture_heatmaps: false,
      capture_dead_clicks: false,
      disable_surveys: true,
      disable_external_dependency_loading: true,
      advanced_disable_flags: true,
      request_batching: false,
      before_send: (event) => event?.event === '$pageview' && hasConsent() ? event : null,
    });
    sdk.opt_in_capturing({ captureEventName: false });
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (event) => {
        if ((event.key === analyticsConsentKey || event.key === null) && !hasConsent()) {
          sdk.opt_out_capturing?.();
          try { sdk.reset?.(true); } finally { sdk.opt_out_capturing?.(); }
        }
      });
    }
  }).catch(() => {
    // An unavailable or blocked SDK must not interrupt the static guide.
  });
}
