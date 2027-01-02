import { useEffect, useRef, useState } from 'react';
import { Cookie } from 'lucide-react';
import { createPortal } from 'react-dom';
import { analyticsConsentKey, applyAnalyticsConsent, readAnalyticsConsent, saveAnalyticsConsent, type AnalyticsConsent } from '../posthog';

export function SitePrivacy({ footerHost, bannerHost }: { footerHost: HTMLElement; bannerHost: HTMLElement }) {
  const [choice, setChoice] = useState(readAnalyticsConsent);
  const [settingsOpen, setSettingsOpen] = useState(() => new URLSearchParams(window.location.search).has('cookie-settings'));
  const [saveFailed, setSaveFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const settingsLink = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    function syncConsent() {
      const storedChoice = readAnalyticsConsent();
      setChoice(storedChoice);
      if (storedChoice) setSaveFailed(false);
      void applyAnalyticsConsent(storedChoice);
    }
    function storageChanged(event: StorageEvent) {
      if (event.key === analyticsConsentKey || event.key === null) syncConsent();
    }
    const url = new URL(window.location.href);
    if (url.searchParams.has('cookie-settings')) {
      url.searchParams.delete('cookie-settings');
      window.history.replaceState(window.history.state, '', url);
    }
    syncConsent();
    window.addEventListener('storage', storageChanged);
    window.addEventListener('pageshow', syncConsent);
    return () => {
      window.removeEventListener('storage', storageChanged);
      window.removeEventListener('pageshow', syncConsent);
    };
  }, []);

  useEffect(() => {
    if (settingsOpen) heading.current?.focus({ preventScroll: true });
  }, [settingsOpen]);

  function openSettings(trigger: HTMLElement) {
    opener.current = trigger;
    setSettingsOpen(true);
  }

  function closeSettings() {
    setSettingsOpen(false);
    if (opener.current?.classList.contains('cookie-preferences')) {
      window.requestAnimationFrame(() => bannerHost.querySelector<HTMLButtonElement>('.cookie-preferences')?.focus({ preventScroll: true }));
    } else if (opener.current?.isConnected) {
      opener.current?.focus({ preventScroll: true });
    } else {
      document.getElementById('root')?.focus({ preventScroll: true });
    }
  }

  function choose(next: AnalyticsConsent) {
    const saved = saveAnalyticsConsent(next);
    setChoice(saved);
    setSaveFailed(saved === null);
    void applyAnalyticsConsent(saved);
    // Keep preferences open and show the new status while the visitor is editing them.
    if (saved && !settingsOpen) document.getElementById('root')?.focus({ preventScroll: true });
  }

  const status = choice === 'accepted' ? 'Analytics allowed' : choice === 'rejected' ? 'Analytics rejected' : 'No decision saved';

  return <>
    {createPortal(<footer className="site-footer">
      <small>© 2026 William Xu</small>
      <nav aria-label="Legal and privacy">
        <a href="/privacy/">Privacy Policy</a>
        <a href="/terms/">Terms of Service</a>
        <a href="/license/">MIT License</a>
        <a ref={settingsLink} href="/?cookie-settings=1" aria-expanded={settingsOpen} onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openSettings(event.currentTarget);
        }}>Cookie Settings</a>
        <a href="https://github.com/wxu2206/image-to-gcode" target="_blank" rel="noopener">GitHub</a>
      </nav>
    </footer>, footerHost)}
    {choice && !settingsOpen && createPortal(
      <div className="cookie-dock"><button className="cookie-preferences" type="button" onClick={(event) => openSettings(event.currentTarget)}><Cookie size={15} /> Cookie preferences</button></div>,
      bannerHost,
    )}
    {(!choice || settingsOpen) && createPortal(<section
      className="consent-panel"
      aria-labelledby="consent-heading"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && settingsOpen) {
          event.preventDefault();
          closeSettings();
        }
      }}
    >
      <div className="consent-copy">
        <div className="consent-heading">
          <h2 id="consent-heading" ref={heading} tabIndex={-1}>{settingsOpen ? 'Cookie settings' : 'Optional analytics'}</h2>
          <button type="button" className="consent-link" onClick={(event) => settingsOpen ? closeSettings() : openSettings(event.currentTarget)}>
            {settingsOpen ? 'Close settings' : 'Cookie settings'}
          </button>
        </div>
        {settingsOpen && <p className="consent-status" role="status">{status}</p>}
        <p>With your permission, PostHog uses cookies to measure visits and feature use. Minimal error monitoring may run separately to catch app crashes. Your source files stay in your browser. <a href="/privacy/">Privacy Policy</a></p>
        {saveFailed && <p role="alert">Your browser couldn’t save this choice. Analytics is off.</p>}
      </div>
      <div className="consent-actions">
        <button type="button" aria-pressed={settingsOpen ? choice === 'rejected' : undefined} onClick={() => choose('rejected')}>Reject optional analytics</button>
        <button type="button" className="consent-accept" aria-pressed={settingsOpen ? choice === 'accepted' : undefined} onClick={() => choose('accepted')}>Accept analytics</button>
      </div>
    </section>, bannerHost)}
  </>;
}
