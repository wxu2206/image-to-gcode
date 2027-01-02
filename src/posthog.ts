import posthog from 'posthog-js';

const token = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN as string | undefined;
const host = import.meta.env.VITE_POSTHOG_HOST as string | undefined;

// Initialised once, as a side effect of importing this module from src/main.tsx.
// Call sites import the same instance with `import posthog from 'posthog-js'`.
// Analytics is optional in development as well as production.
if (import.meta.env.MODE !== 'test' && token && host) {
  posthog.init(token, {
    api_host: host,
    defaults: '2026-08-30',
    // Hooks window.onerror and window.onunhandledrejection so uncaught errors reach PostHog as $exception events.
    capture_exceptions: true,
    // Only records sent through posthog.logger are exported; console output is not captured.
    logs: {
      serviceName: 'image-to-gcode-web',
      environment: import.meta.env.MODE,
    },
  });
}

export default posthog;
