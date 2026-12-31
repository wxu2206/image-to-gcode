import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const base = 'https://imagetogcode.ca';
const routes = ['/', '/svg-to-gcode/', '/png-to-gcode/', '/text-to-gcode/'];
const read = (file) => readFileSync(file, 'utf8');
const parseHtml = (source) => new DOMParser().parseFromString(source, 'text/html');
const pages = routes.map((route) => {
  const file = route === '/' ? 'index.html' : `public${route}index.html`;
  return { route, doc: parseHtml(read(file)) };
});

describe('Public SEO documents', () => {
  it('lists all real canonical pages, and only those pages, in the sitemap', () => {
    const sitemap = new DOMParser().parseFromString(read('public/sitemap.xml'), 'application/xml');
    expect(sitemap.querySelector('parsererror')).toBeNull();
    expect(sitemap.documentElement.namespaceURI).toBe('http://www.sitemaps.org/schemas/sitemap/0.9');
    const locations = [...sitemap.querySelectorAll('loc')].map((node) => node.textContent);
    expect(locations).toEqual(routes.map((route) => base + route));
    expect(read('public/robots.txt')).toMatch(/^Sitemap: https:\/\/imagetogcode\.ca\/sitemap\.xml$/m);
    expect(read('public/robots.txt')).not.toMatch(/^Disallow:\s*\/$/m);
  });

  it('provides distinct titles, descriptions, headings and consistent canonical/social URLs', () => {
    const titles = new Set();
    const descriptions = new Set();
    const headings = new Set();
    for (const { route, doc } of pages) {
      expect(doc.documentElement.lang).toBe('en');
      expect(doc.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
      expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(base + route);
      expect(doc.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(base + route);
      expect(doc.querySelectorAll('h1')).toHaveLength(1);
      expect(doc.title.length).toBeGreaterThan(15);
      const description = doc.querySelector('meta[name="description"]')?.getAttribute('content') || '';
      expect(description.length).toBeGreaterThan(50);
      titles.add(doc.title);
      descriptions.add(description);
      headings.add(doc.querySelector('h1')?.textContent || '');
    }
    expect(titles.size).toBe(routes.length);
    expect(descriptions.size).toBe(routes.length);
    expect(headings.size).toBe(routes.length);
  });

  it('makes static home content discoverable without replacing the converter or hiding content', () => {
    const home = pages[0].doc;
    const root = home.querySelector('#root');
    const about = home.querySelector('#about-converter');
    expect(root?.nextElementSibling).toBe(about);
    expect(about?.hasAttribute('hidden')).toBe(false);
    expect(about?.getAttribute('aria-hidden')).toBeNull();
    expect(home.querySelector('script[type="module"]')?.getAttribute('src')).toBe('/src/main.tsx');
    expect(about?.textContent).toMatch(/PNG, JPEG, WebP and SVG/);
    expect(about?.textContent).toMatch(/DOCX files and text-based PDFs/);
    expect(about?.textContent).toMatch(/locally in your browser/);
    for (const route of routes.slice(1)) {
      const link = about?.querySelector(`a[href="${route}"]`);
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toContain('noopener');
    }
  });

  it('ships useful standalone guides with working internal links and no executable scripts', () => {
    for (const { route, doc } of pages.slice(1)) {
      expect(doc.querySelectorAll('script')).toHaveLength(0);
      expect(doc.querySelector('main')?.textContent?.length).toBeGreaterThan(1000);
      expect(doc.querySelector('main a[href="/"]')).not.toBeNull();
      expect(doc.querySelector('main')?.textContent).toContain('Never run unreviewed output');
      expect(doc.querySelector('link[rel="stylesheet"]')?.getAttribute('href')).toBe('/guides.css');
      const internalLinks = [...doc.querySelectorAll('a[href^="/"]')].map((link) => link.getAttribute('href')?.split('#')[0]);
      expect(internalLinks).toContain('/');
      for (const other of routes.filter((candidate) => candidate !== route)) expect(internalLinks).toContain(other);
      for (const link of internalLinks) expect(routes).toContain(link);
    }
  });
});
