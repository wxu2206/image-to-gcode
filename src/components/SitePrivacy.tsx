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
    const trigger = opener.current;
    opener.current = null;
    if (trigger && footerHost.contains(trigger)) {
      trigger.focus({ preventScroll: true });
      return;
    }
    window.requestAnimationFrame(() => {
      const target = bannerHost.querySelector<HTMLButtonElement>('.cookie-dock:not([hidden]) .cookie-preferences, .consent-link');
      (target ?? document.getElementById('root'))?.focus({ preventScroll: true });
    });
  }

  function choose(next: AnalyticsConsent) {
    const saved = saveAnalyticsConsent(next);
    setChoice(saved);
    setSaveFailed(saved === null);
    void applyAnalyticsConsent(saved);
    closeSettings();
  }

  const showPanel = settingsOpen || (!choice && !saveFailed);
  const status = saveFailed ? 'Analytics is off. This browser couldn’t save your choice.'
    : choice === 'accepted' ? 'Analytics allowed'
      : choice === 'rejected' ? 'Analytics rejected' : 'No decision saved';

  return <>
    {createPortal(<footer className="site-footer">
      <small>© 2026 William Xu</small>
      <nav aria-label="Legal and privacy">
        <a href="/privacy/">Privacy Policy</a>
        <a href="/terms/">Terms of Service</a>
        <a href="/license/">MIT License</a>
        <a href="/?cookie-settings=1" aria-expanded={settingsOpen} onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openSettings(event.currentTarget);
        }}>Cookie Settings</a>
        <a href="https://github.com/wxu2206/image-to-gcode" target="_blank" rel="noopener">GitHub</a>
      </nav>
    </footer>, footerHost)}
    {createPortal(
      <div className="cookie-dock" hidden={showPanel}>
        <button className="cookie-preferences" type="button" aria-describedby="cookie-feedback" onClick={(event) => openSettings(event.currentTarget)}><Cookie size={15} /> Cookie preferences</button>
        <span id="cookie-feedback" role="status">{showPanel ? '' : status}</span>
      </div>,
      bannerHost,
    )}
    {showPanel && createPortal(<section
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
      </div>
      <div className="consent-actions">
        <button type="button" aria-pressed={settingsOpen ? choice === 'rejected' : undefined} onClick={() => choose('rejected')}>Reject optional analytics</button>
        <button type="button" aria-pressed={settingsOpen ? choice === 'accepted' : undefined} onClick={() => choose('accepted')}>Accept analytics</button>
      </div>
    </section>, bannerHost)}
  </>;
}
