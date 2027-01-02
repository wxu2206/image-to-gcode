import { describe, expect, it } from 'vitest';
import { sanitizeError } from './monitoring';
import type { ErrorEvent } from '@sentry/react';

describe('privacy-limited error reporting', () => {
  it('keeps only app stack positions and rejects private content', () => {
    const origin = 'https://example.test';
    const event: ErrorEvent = {
      type: undefined,
      event_id: 'event-id',
      release: 'bad-private-release',
      request: { url: origin + '/?private=secret', headers: { authorization: 'secret' }, data: 'private text' },
      user: { email: 'private@example.test' },
      breadcrumbs: [{ message: 'uploaded document' }],
      extra: { text: 'user document contents' },
      exception: { values: [{ type: 'TypeError', value: 'private filename', stacktrace: { frames: [
        { filename: origin + '/assets/app-a1.js?token=secret', lineno: 12, colno: 3, vars: { user: 'secret' } },
        { filename: 'file:///home/user/private.txt' },
        { filename: 'https://external.test/assets/script.js' },
        { filename: origin + '/user-upload.png' },
      ] } }] },
    };
    const sanitized = sanitizeError(event, origin);
    expect(sanitized?.exception?.values?.[0].stacktrace?.frames).toEqual([
      { filename: origin + '/assets/app-a1.js', lineno: 12, colno: 3, in_app: true },
    ]);
    expect(sanitized?.exception?.values?.[0].type).toBe('TypeError');
    const serialized = JSON.stringify(sanitized);
    for (const value of ['secret', 'private', 'uploaded', 'external.test', 'user-upload', 'request', 'breadcrumbs']) {
      expect(serialized).not.toContain(value);
    }
  });
  it('drops non-exception payloads and unrecognized exception names', () => {
    expect(sanitizeError({ type: undefined, message: 'user text' }, 'https://example.test')).toBeNull();
    expect(sanitizeError({ type: undefined, exception: { values: [{ type: 'private file' }] } }, 'https://example.test')?.exception?.values?.[0].type).toBe('Error');
  });
});
