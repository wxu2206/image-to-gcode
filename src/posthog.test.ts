// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { init } = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock('posthog-js', () => ({ default: { init } }));

describe('optional converter analytics', () => {
  beforeEach(() => {
    vi.resetModules();
    init.mockReset();
    vi.stubEnv('MODE', 'development');
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_POSTHOG_PROJECT_TOKEN', 'test-token');
    vi.stubEnv('VITE_POSTHOG_HOST', 'https://example.invalid');
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([
    { token: undefined, host: undefined },
    { token: '', host: '' },
    { token: 'test-token', host: undefined },
    { token: undefined, host: 'https://example.invalid' },
  ])('loads in development without complete credentials ($token, $host)', async ({ token, host }) => {
    vi.stubEnv('VITE_POSTHOG_PROJECT_TOKEN', token);
    vi.stubEnv('VITE_POSTHOG_HOST', host);
    await expect(import('./posthog')).resolves.toBeDefined();
    expect(init).not.toHaveBeenCalled();
  });

  it('initializes once when both credentials are configured', async () => {
    await import('./posthog');
    await import('./posthog');
    expect(init).toHaveBeenCalledTimes(1);
    expect(init).toHaveBeenCalledWith('test-token', expect.objectContaining({
      api_host: 'https://example.invalid',
      capture_exceptions: true,
    }));
  });

  it('does not initialize in test mode even with credentials', async () => {
    vi.stubEnv('MODE', 'test');
    await import('./posthog');
    expect(init).not.toHaveBeenCalled();
  });

  it('loads in production without credentials', async () => {
    vi.stubEnv('MODE', 'production');
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_POSTHOG_PROJECT_TOKEN', undefined);
    vi.stubEnv('VITE_POSTHOG_HOST', undefined);
    await expect(import('./posthog')).resolves.toBeDefined();
    expect(init).not.toHaveBeenCalled();
  });
});
