import posthog from 'posthog-js';

const token = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN as string | undefined;
const host = import.meta.env.VITE_POSTHOG_HOST as string | undefined;

// Initialised once, as a side effect of importing this module from src/main.tsx.
// Call sites import the same instance with `import posthog from 'posthog-js'`.
if (import.meta.env.MODE !== 'test') {
  if (token && host) {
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
  } else if (import.meta.env.DEV) {
    const missing = !token ? 'VITE_POSTHOG_PROJECT_TOKEN' : 'VITE_POSTHOG_HOST';
    throw new Error(`${missing} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${missing} is configured`);
  }
}

export default posthog;
