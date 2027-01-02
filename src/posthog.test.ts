import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  init: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  reset: vi.fn(),
  capture: vi.fn(),
  logger: { info: vi.fn() },
}));
vi.mock('posthog-js', () => ({ default: sdk }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv('MODE', 'production');
  vi.stubEnv('VITE_POSTHOG_PROJECT_TOKEN', 'test-project');
  vi.stubEnv('VITE_POSTHOG_HOST', 'https://analytics.example');
  localStorage.clear();
  sdk.init.mockReturnValue(sdk);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('PostHog consent lifecycle', () => {
  it('keeps first visits and subsequent rejections free of analytics', async () => {
    const { default: analytics, applyAnalyticsConsent, saveAnalyticsConsent } = await import('./posthog');
    await applyAnalyticsConsent(null);
    analytics.capture('source_imported', { source_kind: 'svg' });
    analytics.logger.info('source imported', { source_kind: 'svg' });
    await applyAnalyticsConsent(saveAnalyticsConsent('rejected'));
    analytics.capture('workflow_selected', { workflow: 'document' });
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.capture).not.toHaveBeenCalled();
    expect(sdk.logger.info).not.toHaveBeenCalled();
  });

  it('initializes once with the configured SDK and sends one initial pageview and later events', async () => {
    const { default: analytics, applyAnalyticsConsent, saveAnalyticsConsent } = await import('./posthog');
    const next = saveAnalyticsConsent('accepted');
    await Promise.all([applyAnalyticsConsent(next), applyAnalyticsConsent(next)]);
    analytics.capture('source_imported', { source_kind: 'svg' });
    analytics.logger.info('source imported', { source_kind: 'svg' });
    expect(sdk.init).toHaveBeenCalledExactlyOnceWith('test-project', expect.objectContaining({
      api_host: 'https://analytics.example',
      defaults: '2026-08-30',
      capture_pageview: false,
      capture_pageleave: false,
      opt_out_capturing_by_default: true,
      opt_out_persistence_by_default: true,
      disable_session_recording: true,
    }));
    expect(sdk.opt_in_capturing).toHaveBeenCalledExactlyOnceWith({ captureEventName: false });
    expect(sdk.capture.mock.calls).toEqual([['$pageview'], ['source_imported', { source_kind: 'svg' }]]);
    expect(sdk.logger.info).toHaveBeenCalledExactlyOnceWith('source imported', { source_kind: 'svg' });

    const beforeSend = sdk.init.mock.calls[0][1].before_send;
    const error = { event: '$exception', properties: { $exception_list: [{ value: 'private.svg' }], $browser: 'Chromium' } };
    expect(beforeSend(error)).toEqual({
      event: '$exception',
      properties: { $browser: 'Chromium', $exception_list: [{ type: 'Error', value: 'Unhandled converter exception' }] },
    });
    saveAnalyticsConsent('rejected');
    expect(beforeSend({ event: 'source_imported', properties: {} })).toBeNull();
  });

  it('restores acceptance after reload and starts a pageview for the new document', async () => {
    const first = await import('./posthog');
    await first.applyAnalyticsConsent(first.saveAnalyticsConsent('accepted'));
    vi.resetModules();
    const refreshed = await import('./posthog');
    await refreshed.applyAnalyticsConsent(refreshed.readAnalyticsConsent());
    expect(sdk.init).toHaveBeenCalledTimes(2);
    expect(sdk.capture.mock.calls).toEqual([['$pageview'], ['$pageview']]);
  });

  it('withdraws, clears SDK identity, and can re-enable without duplicating the pageview', async () => {
    const { default: analytics, applyAnalyticsConsent, saveAnalyticsConsent, readAnalyticsConsent } = await import('./posthog');
    await applyAnalyticsConsent(saveAnalyticsConsent('accepted'));
    await applyAnalyticsConsent(saveAnalyticsConsent('rejected'));
    analytics.capture('preflight_opened', {});
    analytics.logger.info('export rejected', {});
    expect(sdk.opt_out_capturing).toHaveBeenCalledTimes(2);
    expect(sdk.reset).toHaveBeenCalledExactlyOnceWith(true);
    expect(sdk.opt_out_capturing.mock.invocationCallOrder[0]).toBeLessThan(sdk.reset.mock.invocationCallOrder[0]);
    expect(sdk.opt_out_capturing.mock.invocationCallOrder[1]).toBeGreaterThan(sdk.reset.mock.invocationCallOrder[0]);
    expect(readAnalyticsConsent()).toBe('rejected');
    expect(sdk.logger.info).not.toHaveBeenCalled();
    await applyAnalyticsConsent(saveAnalyticsConsent('accepted'));
    analytics.capture('workflow_selected', { workflow: 'document' });
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.opt_in_capturing).toHaveBeenCalledTimes(2);
    expect(sdk.capture.mock.calls).toEqual([['$pageview'], ['workflow_selected', { workflow: 'document' }]]);
  });

  it('does not initialize when consent is withdrawn while the SDK is loading', async () => {
    const { applyAnalyticsConsent, saveAnalyticsConsent } = await import('./posthog');
    const pending = applyAnalyticsConsent(saveAnalyticsConsent('accepted'));
    await applyAnalyticsConsent(saveAnalyticsConsent('rejected'));
    await pending;
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('fails closed when a visitor cannot persist consent', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Access denied'); });
    const { applyAnalyticsConsent, readAnalyticsConsent, saveAnalyticsConsent } = await import('./posthog');
    await applyAnalyticsConsent(saveAnalyticsConsent('accepted'));
    expect(readAnalyticsConsent()).toBeNull();
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('does not initialize in test mode even with accepted consent', async () => {
    vi.stubEnv('MODE', 'test');
    const { applyAnalyticsConsent, saveAnalyticsConsent } = await import('./posthog');
    await applyAnalyticsConsent(saveAnalyticsConsent('accepted'));
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it.each(['VITE_POSTHOG_PROJECT_TOKEN', 'VITE_POSTHOG_HOST'])('allows production use without %s', async (name) => {
    vi.stubEnv(name, '');
    const { default: analytics, applyAnalyticsConsent, saveAnalyticsConsent } = await import('./posthog');
    await applyAnalyticsConsent(saveAnalyticsConsent('accepted'));
    expect(() => analytics.capture('source_imported', {})).not.toThrow();
    expect(sdk.init).not.toHaveBeenCalled();
  });
});
