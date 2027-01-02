import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowDownRight, ArrowRight, ArrowUpRight, Cable, Menu, X } from 'lucide-react';
import { SitePrivacy } from '../components/SitePrivacy';
import { ThemeToggle } from './ThemeToggle';
import { PlotHero } from './PlotHero';

const ExampleGallery = lazy(() => import('./ExampleGallery'));

const guides = [
  { href: '/png-to-gcode/', title: 'Raster images', text: 'Compare scanlines, outlines and grayscale engraving.' },
  { href: '/svg-to-gcode/', title: 'SVG geometry', text: 'Learn which shapes, curves and transforms are supported.' },
  { href: '/text-to-gcode/', title: 'Text and documents', text: 'Set writing area, font, margins, alignment and page breaks.' },
];
const features = [
  ['Raster conversion', 'Turn PNG, JPEG and WebP artwork into scanlines, outlines or grayscale engraving.'],
  ['Native SVG', 'Follow stroke centerlines and flatten curves to a tolerance you choose.'],
  ['Text and documents', 'Use single-line writing fonts with editable text from DOCX or text-based PDF files.'],
  ['Paper and placement', 'Set sheet size and margins, then scale, align or rotate your drawing.'],
  ['Machine setup', 'Configure work bounds, feeds and a controller profile for the equipment you use.'],
  ['Toolpath preview', 'Follow working and travel moves, check placement and replay the job.'],
  ['G-code inspection', 'Review preflight results, then search and inspect the generated commands.'],
  ['Export', 'Copy or download G-code for the current job or text output page.'],
];
const steps = [
  ['Import', 'Add an image or document, open an SVG, or type your text.'],
  ['Configure', 'Choose the conversion mode, output size and machine profile.'],
  ['Inspect', 'Preview movement, check bounds and read preflight results.'],
  ['Export', 'Save the generated G-code after reviewing it for your machine.'],
];

function StartLink({ label = 'Get started' }: { label?: string }) {
  return <a className="start-link" href="/workspace/">{label} <ArrowUpRight size={17} /></a>;
}

function GallerySlot() {
  const slot = useRef<HTMLDivElement>(null);
  const [activate, setActivate] = useState(false);
  useEffect(() => {
    const element = slot.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setActivate(true);
        observer.disconnect();
      }
    }, { rootMargin: '240px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const fallback = <div className="gallery-shell gallery-placeholder" role="status">
    <h3>Loading examples</h3><div className="gallery-pair"><div className="skeleton-lines" /><div className="skeleton-lines" /></div>
  </div>;
  return <div ref={slot}>{activate ? <Suspense fallback={fallback}><ExampleGallery /></Suspense> : fallback}</div>;
}

export function Home() {
  const [menu, setMenu] = useState(false);
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !main.current) return;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry, index) => {
        if (!entry.isIntersecting) return;
        entry.target.animate([{ opacity: .35, transform: 'translateY(9px)' }, { opacity: 1, transform: 'translateY(0)' }],
          { duration: 440, delay: Math.min(140, index * 30), easing: 'cubic-bezier(.2,.75,.25,1)' });
        observer.unobserve(entry.target);
      });
    }, { threshold: .2 });
    main.current.querySelectorAll('[data-reveal]').forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);

  return <>
    <header className="home-nav">
      <div className="site-width nav-inner">
        <a className="skip-link" href="#content">Skip to content</a>
        <a className="home-brand" href="/"><Cable size={23} /> <span>Image to G-code</span></a>
        <nav aria-label="Main navigation" id="home-menu" className={menu ? 'menu-open' : ''} onKeyDown={(event) => { if (event.key === 'Escape') setMenu(false); }}>
          <a href="/" aria-current="page">Home</a>
          <a href="#features" onClick={() => setMenu(false)}>Features</a>
          <a href="#documentation" onClick={() => setMenu(false)}>Documentation</a>
          <a href="#about-converter" onClick={() => setMenu(false)}>About</a>
        </nav>
        <div className="nav-actions"><ThemeToggle /><StartLink />
          <button className="menu-trigger" type="button" aria-controls="home-menu" aria-expanded={menu} aria-label={menu ? 'Close menu' : 'Open menu'} onClick={() => setMenu((value) => !value)}>{menu ? <X size={21} /> : <Menu size={21} />}</button>
        </div>
      </div>
    </header>
    <main id="content" ref={main}>
      <section className="hero site-width site-grid">
        <div className="hero-copy">
          <h1>Image to<br />G-code<span>.</span></h1>
          <p>Convert images, SVG and documents into toolpaths. Set up your paper and machine, inspect the moves, and export G-code from your browser.</p>
          <div className="hero-actions"><StartLink /><a className="explore-link" href="#features">Explore features <ArrowDown size={16} /></a></div>
        </div>
        <div className="hero-visual"><PlotHero /></div>
        <div className="hero-bottom"><span>For CNC routers, pen plotters and supported laser controllers</span><a href="#examples">See what it makes <ArrowDownRight size={17} /></a></div>
      </section>
      <section className="landing-section showcase" id="features">
        <div className="site-width">
          <div className="section-intro" data-reveal>
            <h2>Inside the workspace</h2>
            <p>Import a source and check the complete job in one view, from the drawing to individual machine moves.</p>
          </div>
          <div className="showcase-grid site-grid">
            <div className="feature-list" data-reveal>
              {features.map(([title, text]) => <div key={title}><h3>{title}</h3><p>{text}</p></div>)}
            </div>
            <div className="showcase-visual" data-reveal>
              <img src="/examples/workspace-preview.webp" alt="Image to G-code workspace showing the canvas, paper bounds, playback and G-code inspector" width="1440" height="900" loading="lazy" />
              <a className="explore-link" href="/workspace/">Open the workspace <ArrowUpRight size={17} /></a>
            </div>
          </div>
        </div>
      </section>
      <section className="landing-section examples-section site-width" id="examples">
        <div className="section-intro" data-reveal><h2>Explore real examples</h2><p>Compare each source with a toolpath and G-code generated by the same worker the workspace uses.</p></div>
        <GallerySlot />
      </section>
      <section className="landing-section workflow-section">
        <div className="site-width">
          <div className="section-intro" data-reveal><h2>How it works</h2></div>
          <ol className="workflow-list">
            {steps.map(([title, text]) => <li key={title} data-reveal><h3>{title}</h3><p>{text}</p><ArrowRight size={18} aria-hidden="true" /></li>)}
          </ol>
        </div>
      </section>
      <section className="landing-section site-width site-grid documentation" id="documentation">
        <div className="section-intro" data-reveal><h2>Documentation</h2><p>Choose a guide for your source format, settings and export workflow.</p></div>
        <nav className="docs-list" aria-label="Conversion guides">
          {guides.map(({ title, text, href }) => <a href={href} key={href}><div><h3>{title}</h3><p>{text}</p></div><ArrowUpRight size={20} /></a>)}
        </nav>
        <div className="faq">
          <h3>Common questions</h3>
          <details><summary>Which inputs can I use?</summary><p>PNG, JPEG, WebP, supported SVG geometry, typed text, DOCX and text-based PDFs. Scan or image-only documents need OCR before import.</p></details>
          <details><summary>How do I pick a conversion mode?</summary><p>Use contour mode for outlines, scanlines for filled raster shapes and grayscale for tonal depth. Native SVG keeps supported vector paths separate from raster processing.</p></details>
          <details><summary>Why is my job blocked in preflight?</summary><p>Check the reported condition, machine bounds, active profile and controller commands. Adjust the job or profile before exporting.</p></details>
        </div>
      </section>
      <section className="landing-section last-section" id="about-converter">
        <div className="site-width site-grid">
          <div data-reveal><h2>Open Image to G-code</h2><p>A free, open-source converter. Your artwork and documents are processed locally in your browser.</p><StartLink label="Open workspace" /></div>
          <a href="https://github.com/wxu2206/image-to-gcode" className="repo-link">View the project on GitHub <ArrowUpRight size={18} /></a>
        </div>
      </section>
      <p className="site-width visual-credit">Astronaut photograph by NASA, via <a href="https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.astronaut">scikit-image</a>. Public domain.</p>
    </main>
    <SitePrivacy footerHost={document.getElementById('site-footer')!} bannerHost={document.getElementById('cookie-consent')!} />
  </>;
}
