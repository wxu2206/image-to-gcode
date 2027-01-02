import * as Sentry from '@sentry/react';

const errorTypes = new Set(['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError', 'EvalError']);

// An allowlist rather than a redaction list: user artwork, text, filenames,
// URLs, headers, component stacks, console output and local variables never
// enter the outgoing error payload.
export function sanitizeError(event: Sentry.ErrorEvent, origin: string): Sentry.ErrorEvent | null {
  const exception = event.exception?.values?.[0];
  if (!exception) return null;
  const frames = (exception.stacktrace?.frames ?? []).flatMap(frame => {
    if (!frame.filename) return [];
    try {
      const url = new URL(frame.filename, origin);
      if (url.origin !== origin || !/^\/assets\/[\w.-]+\.js$/.test(url.pathname)) return [];
      return [{ filename: origin + url.pathname, lineno: frame.lineno, colno: frame.colno, in_app: true }];
    } catch {
      return [];
    }
  }).slice(-30);
  const type = exception.type && errorTypes.has(exception.type) ? exception.type : 'Error';
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: 'javascript',
    level: 'error',
    environment: 'production',
    release: event.release && /^[a-f0-9]{7,40}$/.test(event.release) ? event.release : undefined,
    exception: { values: [{ type, value: 'Application error (details withheld)', stacktrace: { frames } }] },
  };
}

let initialized = false;
export function initializeMonitoring(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
  if (initialized || !import.meta.env.PROD || !dsn) return;
  // Only the provisioned Sentry organization's ingestion host is permitted.
  try {
    const url = new URL(dsn);
    if (url.protocol !== 'https:' || url.hostname !== 'o4512698173685760.ingest.us.sentry.io' || url.port || url.password) return;
    Sentry.init({
      dsn,
      environment: 'production',
      release: import.meta.env.VITE_SENTRY_RELEASE,
      defaultIntegrations: false,
      integrations: [Sentry.globalHandlersIntegration()],
      sendClientReports: false,
      maxBreadcrumbs: 0,
      tracePropagationTargets: [],
      dataCollection: {
        userInfo: false, cookies: false, httpHeaders: false, httpBodies: [],
        urlQueryParams: false, graphQL: { document: false, variables: false },
        genAI: { inputs: false, outputs: false }, mcp: { inputs: false, outputs: false },
        databaseQueryData: false, queues: false, hostName: false,
        stackFrameVariables: false, frameContextLines: 0,
      } satisfies Sentry.ExhaustiveDataCollection,
      beforeSend(event, hint) {
        hint.attachments = [];
        return sanitizeError(event, window.location.origin);
      },
      beforeSendLog: () => null,
      beforeSendMetric: () => null,
    });
    initialized = true;
  } catch {
    // Optional monitoring must never prevent local application startup.
  }
}

export function reportApplicationError(error: unknown): void {
  if (!initialized) return;
  try { Sentry.captureException(error); } catch { /* monitoring is best effort */ }
}
