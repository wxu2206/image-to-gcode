import type { PostHog } from 'posthog-js';

export const analyticsConsentKey = 'image-to-gcode.analytics-consent.v1';
export type AnalyticsConsent = 'accepted' | 'rejected';

export function readAnalyticsConsent(): AnalyticsConsent | null {
  try {
    const choice = localStorage.getItem(analyticsConsentKey);
    return choice === 'accepted' || choice === 'rejected' ? choice : null;
  } catch {
    return null;
  }
}

export function saveAnalyticsConsent(choice: AnalyticsConsent): AnalyticsConsent | null {
  try {
    localStorage.setItem(analyticsConsentKey, choice);
  } catch {
    // A failed write must not leave an earlier acceptance in effect if it can be removed.
    try { localStorage.removeItem(analyticsConsentKey); } catch { /* Storage is unavailable. */ }
    return null;
  }
  return readAnalyticsConsent() === choice ? choice : null;
}

let sdk: PostHog | undefined;
let loading: Promise<void> | undefined;
let consent: AnalyticsConsent | null = null;
let capturing = false;
let pageviewCaptured = false;

const canCapture = () => consent === 'accepted' && readAnalyticsConsent() === 'accepted';

function enableAnalytics() {
  if (!sdk || capturing || !canCapture()) return;
  sdk.opt_in_capturing({ captureEventName: false });
  capturing = true;
  if (!pageviewCaptured) {
    pageviewCaptured = true;
    sdk.capture('$pageview');
  }
}

export async function applyAnalyticsConsent(choice: AnalyticsConsent | null): Promise<void> {
  consent = choice;
  if (!canCapture()) {
    if (sdk && capturing) {
      capturing = false;
      sdk.opt_out_capturing();
      // Reset the old anonymous session and device ID, then restore the SDK opt-out
      // flag that reset() clears. Our separate consent preference remains intact.
      try { sdk.reset(true); } finally { sdk.opt_out_capturing(); }
    }
    return;
  }

  const token = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN?.trim();
  const rawHost = import.meta.env.VITE_POSTHOG_HOST?.trim();
  if (import.meta.env.MODE === 'test' || !token || !rawHost) return;
  let host: string;
  try {
    const parsed = new URL(rawHost);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) return;
    host = parsed.origin;
  } catch {
    return;
  }
  if (sdk) {
    enableAnalytics();
    return;
  }

  loading ??= import('posthog-js').then(({ default: posthog }) => {
    if (!canCapture()) return;
    sdk = posthog.init(token, {
      api_host: host,
      defaults: '2026-08-30',
      opt_out_capturing_by_default: true,
      opt_out_persistence_by_default: true,
      capture_pageview: false,
      capture_pageleave: false,
      autocapture: false,
      capture_dead_clicks: false,
      enable_heatmaps: false,
      capture_performance: false,
      disable_session_recording: true,
      disable_surveys: true,
      disable_conversations: true,
      disable_product_tours: true,
      disable_external_dependency_loading: true,
      advanced_disable_flags: true,
      capture_exceptions: true,
      before_send: (event) => {
        if (!event || !canCapture()) return null;
        // Exception text and raw stack data can contain filenames or input fragments.
        if (event.event === '$exception') {
          const properties = event.properties ?? (event.properties = {});
          for (const key of Object.keys(properties)) {
            if (key.startsWith('$exception_')) delete properties[key];
          }
          properties.$exception_list = [{ type: 'Error', value: 'Unhandled converter exception' }];
        }
        return event;
      },
      logs: {
        serviceName: 'image-to-gcode-web',
        environment: import.meta.env.MODE,
      },
    });
    enableAnalytics();
  }).catch(() => {
    // The converter stays available if the optional SDK fails to load.
  }).finally(() => { loading = undefined; });
  return loading;
}

const analytics = {
  capture(event: string, properties: Record<string, unknown>) {
    if (capturing && canCapture()) sdk?.capture(event, properties);
  },
  logger: {
    info(message: string, properties: Record<string, string | number>) {
      if (capturing && canCapture()) sdk?.logger.info(message, properties);
    },
  },
};

export default analytics;
