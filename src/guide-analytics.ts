const token = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN as string | undefined;
const host = import.meta.env.VITE_POSTHOG_HOST as string | undefined;

// Guide content and links must work with or without analytics. Load only the
// slim SDK when configured; it shares the converter's project and identity.
if (import.meta.env.MODE !== 'test' && token && host) {
  void import('posthog-js/dist/module.slim.no-external.js').then(({ default: posthog }) => {
    posthog.init(token, {
      api_host: host,
      defaults: '2026-08-30',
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
      before_send: (event) => event.event === '$pageview' ? event : null,
    });
  }).catch(() => {
    // An unavailable or blocked SDK must not interrupt the static guide.
  });
}
