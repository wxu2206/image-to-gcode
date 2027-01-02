// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptureResult, PostHogConfig } from 'posthog-js';
import viteConfig from '../vite.config';

const { init, optIn } = vi.hoisted(() => ({
  init: vi.fn<(token: string, config: Partial<PostHogConfig>) => { opt_in_capturing: ReturnType<typeof vi.fn> }>(),
  optIn: vi.fn(),
}));
vi.mock('posthog-js/dist/module.slim.no-external.js', () => ({ default: { init } }));

let consent: string | null;

const load = async () => {
  await import('./guide-analytics');
  await vi.dynamicImportSettled();
};

describe('guide-only analytics', () => {
  beforeEach(() => {
    vi.resetModules();
    init.mockReset().mockReturnValue({ opt_in_capturing: optIn });
    optIn.mockClear();
    consent = 'accepted';
    vi.stubGlobal('localStorage', { getItem: () => consent });
    vi.stubEnv('MODE', 'production');
    vi.stubEnv('VITE_POSTHOG_PROJECT_TOKEN', 'test-token');
    vi.stubEnv('VITE_POSTHOG_HOST', 'https://example.invalid');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('includes the converter, guides, and legal pages in the Vite build', () => {
    expect(viteConfig.build?.rollupOptions?.input).toEqual([
      'index.html',
      'workspace/index.html',
      'png-to-gcode/index.html',
      'svg-to-gcode/index.html',
      'text-to-gcode/index.html',
      'privacy/index.html',
      'terms/index.html',
      'license/index.html',
    ]);
  });

  it('initializes once with the converter project and initial pageview only', async () => {
    await load();
    await load();
    expect(init).toHaveBeenCalledTimes(1);
    expect(optIn).toHaveBeenCalledExactlyOnceWith({ captureEventName: false });
    expect(init).toHaveBeenCalledWith('test-token', expect.objectContaining({
      api_host: 'https://example.invalid',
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
    }));
    const filter = init.mock.calls[0][1].before_send;
    if (typeof filter !== 'function') throw new Error('Expected a pageview-only event filter');
    for (const pathname of ['/png-to-gcode/', '/svg-to-gcode/', '/text-to-gcode/']) {
      const pageview: CaptureResult = { uuid: 'test', event: '$pageview', properties: { $pathname: pathname } };
      expect(filter(pageview)).toBe(pageview);
    }
    for (const event of ['$autocapture', '$pageleave', '$exception', '$snapshot', '$web_vitals', '$copy_autocapture']) {
      expect(filter({ uuid: 'test', event, properties: {} })).toBeNull();
    }
    consent = 'rejected';
    expect(filter({ uuid: 'test', event: '$pageview', properties: {} })).toBeNull();
  });

  it.each([null, 'rejected'])('does not initialize without acceptance (%s)', async (choice) => {
    consent = choice;
    await load();
    expect(init).not.toHaveBeenCalled();
  });

  it.each(['VITE_POSTHOG_PROJECT_TOKEN', 'VITE_POSTHOG_HOST'])('does not initialize without %s', async (key) => {
    vi.stubEnv(key, '');
    await load();
    expect(init).not.toHaveBeenCalled();
  });

  it('does not initialize in test mode', async () => {
    vi.stubEnv('MODE', 'test');
    await load();
    expect(init).not.toHaveBeenCalled();
  });

  it('does not interrupt the guide if SDK initialization fails', async () => {
    init.mockImplementation(() => { throw new Error('analytics blocked'); });
    await expect(load()).resolves.toBeUndefined();
  });
});
