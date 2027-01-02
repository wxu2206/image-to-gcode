import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyticsConsentKey } from '../posthog';
import { SitePrivacy } from './SitePrivacy';

let footerHost: HTMLDivElement;
let bannerHost: HTMLDivElement;
const mount = () => render(<SitePrivacy footerHost={footerHost} bannerHost={bannerHost} />);

beforeEach(() => {
  localStorage.clear();
  footerHost = document.createElement('div');
  bannerHost = document.createElement('div');
  document.body.append(footerHost, bannerHost);
});

afterEach(() => {
  footerHost.remove();
  bannerHost.remove();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('site privacy controls', () => {
  it('offers all three banner actions and remembers a first-time rejection across reloads', () => {
    const app = mount();
    const banner = within(screen.getByRole('region', { name: 'Optional analytics' }));
    expect(banner.getByRole('link', { name: 'Privacy Policy' }).getAttribute('href')).toBe('/privacy/');
    expect(banner.getByRole('button', { name: 'Accept analytics' })).toBeTruthy();
    expect(banner.getByRole('button', { name: 'Cookie settings' })).toBeTruthy();
    fireEvent.click(banner.getByRole('button', { name: 'Reject optional analytics' }));
    expect(screen.queryByRole('region', { name: 'Optional analytics' })).toBeNull();
    expect(localStorage.getItem(analyticsConsentKey)).toBe('rejected');
    app.unmount();
    mount();
    expect(screen.queryByRole('region', { name: 'Optional analytics' })).toBeNull();
  });

  it('opens preferences from the footer and shows changes and withdrawal immediately', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Accept analytics' }));
    const footer = within(screen.getByRole('navigation', { name: 'Legal and privacy' }));
    const settings = footer.getByRole('link', { name: 'Cookie Settings' });
    fireEvent.click(settings);

    const panel = within(screen.getByRole('region', { name: 'Cookie settings' }));
    expect(document.activeElement).toBe(panel.getByRole('heading'));
    expect(panel.getByRole('status').textContent).toBe('Analytics allowed');
    fireEvent.click(panel.getByRole('button', { name: 'Reject optional analytics' }));
    expect(panel.getByRole('status').textContent).toBe('Analytics rejected');
    expect(localStorage.getItem(analyticsConsentKey)).toBe('rejected');
    fireEvent.keyDown(panel.getByRole('button', { name: 'Reject optional analytics' }), { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Cookie settings' })).toBeNull();
    expect(document.activeElement).toBe(settings);
    for (const [label, route] of [['Privacy Policy', '/privacy/'], ['Terms of Service', '/terms/'], ['MIT License', '/license/']]) {
      expect(footer.getByRole('link', { name: label }).getAttribute('href')).toBe(route);
    }
  });

  it('opens preferences from the legal pages and syncs a choice made in another tab', () => {
    window.history.replaceState(null, '', '/?cookie-settings=1');
    mount();
    expect(screen.getByRole('status').textContent).toBe('No decision saved');
    expect(window.location.search).toBe('');
    localStorage.setItem(analyticsConsentKey, 'accepted');
    fireEvent(window, new StorageEvent('storage', { key: analyticsConsentKey }));
    expect(screen.getByRole('status').textContent).toBe('Analytics allowed');
  });

  it('explains that analytics stays off if saving fails', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Access denied'); });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Accept analytics' }));
    expect(screen.getByRole('alert').textContent).toContain('Analytics is off');
    expect(localStorage.getItem(analyticsConsentKey)).toBeNull();
  });
});
