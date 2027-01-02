import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inflateSync } from 'node:zlib';
import { Buffer } from 'node:buffer';
import { parseSvgText } from './src/vector/parseSvg';
import { flattenVectorDocument } from './src/vector/flatten';
import { validateRasterHeader } from './src/image/rasterHeader';
import { validateImageFile } from './src/image/loadImage';
import { processImage } from './src/core/image';
import { contour, raster } from './src/core/conversion';
import { defaults } from './src/core/machine';
import { layoutText } from './src/text/layout';
import { defaultTextLayout } from './src/text/types';

const base = 'https://imagetogcode.ca';
const routes = ['/', '/workspace/', '/svg-to-gcode/', '/png-to-gcode/', '/text-to-gcode/'];
const examples = ['/examples/curves-and-lines.svg', '/examples/shapes-and-tones.png', '/examples/LICENSE.txt'];
const read = (file) => readFileSync(file, 'utf8');
const parseHtml = (source) => new DOMParser().parseFromString(source, 'text/html');
const guideRoutes = routes.slice(2);
const pages = routes.map((route) => {
  const file = route === '/' ? 'index.html' : `${route.slice(1)}index.html`;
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

  it('provides separate landing and workspace documents and retains the static converter guides', () => {
    const home = pages[0].doc;
    const workspace = pages[1].doc;
    expect(home.querySelector('script[type="module"]')?.getAttribute('src')).toBe('/src/site/landing.tsx');
    expect(home.querySelector('noscript a[href="/svg-to-gcode/"]')).not.toBeNull();
    const root = workspace.querySelector('#root');
    const about = workspace.querySelector('#about-converter');
    expect(root?.nextElementSibling).toBe(about);
    expect(about?.hasAttribute('hidden')).toBe(false);
    expect(about?.getAttribute('aria-hidden')).toBeNull();
    expect(workspace.querySelector('script[type="module"]')?.getAttribute('src')).toBe('/src/main.tsx');
    expect(about?.textContent).toMatch(/PNG, JPEG, WebP and SVG/);
    expect(about?.textContent).toMatch(/DOCX files and text-based PDFs/);
    expect(about?.textContent).toMatch(/locally in your browser/);
    for (const route of guideRoutes) {
      const link = about?.querySelector(`a[href="${route}"]`);
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toContain('noopener');
    }
  });

  it('ships useful standalone guides with working internal links and only the shared analytics module', () => {
    for (const { route, doc } of pages.slice(2)) {
      expect(doc.querySelector('head script[src="/theme-init.js"]')).not.toBeNull();
      const scripts = doc.querySelectorAll('script[type="module"]');
      expect(scripts).toHaveLength(1);
      expect(scripts[0].getAttribute('type')).toBe('module');
      expect(scripts[0].getAttribute('src')).toBe('/src/guide-analytics.ts');
      expect(scripts[0].textContent.trim()).toBe('');
      expect(doc.querySelector('main')?.textContent?.length).toBeGreaterThan(1000);
      expect(doc.querySelector('main a[href="/workspace/"]')).not.toBeNull();
      expect(doc.querySelector('main')?.textContent).toContain('Never run unreviewed output');
      expect(doc.querySelector('link[rel="stylesheet"][href="/guides.css"]')).not.toBeNull();
      const internalLinks = [...doc.querySelectorAll('a[href^="/"]')].map((link) => link.getAttribute('href')?.split('#')[0].split('?')[0]);
      expect(internalLinks).toContain('/');
      for (const other of guideRoutes.filter((candidate) => candidate !== route)) expect(internalLinks).toContain(other);
      for (const link of internalLinks) expect([...routes, ...examples, '/privacy/', '/terms/', '/license/']).toContain(link);
    }
  });
});

describe('Guide sample inputs', () => {
  it('links accessible, downloadable sample artwork and the MIT notice', () => {
    for (const [route, imagePath] of [
      ['/svg-to-gcode/', examples[0]], ['/png-to-gcode/', examples[1]],
    ]) {
      const doc = pages.find((page) => page.route === route).doc;
      const link = doc.querySelector(`a[download][href="${imagePath}"]`);
      expect(link.textContent).toMatch(/Download sample/);
      const image = doc.querySelector(`img[src="${imagePath}"]`);
      expect(image.getAttribute('alt').length).toBeGreaterThan(20);
      expect(Number(image.getAttribute('width'))).toBeGreaterThan(0);
      expect(Number(image.getAttribute('height'))).toBeGreaterThan(0);
      expect(doc.querySelector('a[href="/examples/LICENSE.txt"]')).not.toBeNull();
      expect(doc.querySelector('section[aria-labelledby]')?.textContent).toContain('preview/export test input only');
    }
    expect(read('public/examples/LICENSE.txt')).toBe(read('LICENSE'));
  });

  it('accepts the exact sample SVG and flattens six visible vector paths at multiple detail levels', () => {
    const svg = read('public' + examples[0]);
    expect(svg.length).toBeLessThan(1024);
    const file = new File([svg], 'curves-and-lines.svg', { type: 'image/svg+xml' });
    expect(() => validateImageFile(file)).not.toThrow();
    const doc = parseSvgText(svg);
    expect(doc.warnings).toEqual([]);
    expect(doc.width / doc.height).toBeCloseTo(100 / 70);
    expect(doc.paths).toHaveLength(6);
    const settings = { ...defaults, outputWidth: 100, outputHeight: 70 };
    const regular = flattenVectorDocument(doc, settings);
    const finer = flattenVectorDocument(doc, { ...settings, toolpathDetail: 0.05 });
    expect(regular.toolpath.paths).toHaveLength(6);
    expect(finer.flattenedPoints).toBeGreaterThan(regular.flattenedPoints);
  });

  it('accepts the exact sample PNG header and decodes the fixture for real raster modes', () => {
    const png = readFileSync('public' + examples[1]);
    expect(png.length).toBeLessThan(5 * 1024);
    expect(() => validateImageFile(new File([png], 'shapes-and-tones.png', { type: 'image/png' }))).not.toThrow();
    expect(() => validateRasterHeader(new Uint8Array(png))).not.toThrow();
    expect(png.readUInt32BE(16)).toBe(640);
    expect(png.readUInt32BE(20)).toBe(448);
    expect([...png.subarray(24, 29)]).toEqual([8, 0, 0, 0, 0]); // 8-bit grayscale, noninterlaced.
    const compressed = [];
    for (let offset = 8; offset < png.length;) {
      const size = png.readUInt32BE(offset);
      const type = png.toString('ascii', offset + 4, offset + 8);
      if (type === 'IDAT') compressed.push(png.subarray(offset + 8, offset + 8 + size));
      offset += size + 12;
    }
    // Decode the fixture's deliberately unfiltered grayscale rows without a new image library.
    const bytes = inflateSync(Buffer.concat(compressed));
    const width = 640, height = 448;
    expect(bytes.length).toBe((width + 1) * height);
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      expect(bytes[y * (width + 1)]).toBe(0);
      for (let x = 0; x < width; x++) {
        const value = bytes[y * (width + 1) + 1 + x];
        data.set([value, value, value, 255], (y * width + x) * 4);
      }
    }
    const settings = { ...defaults, outputWidth: 100, outputHeight: 70 };
    const processed = processImage({ width, height, data }, settings);
    for (const value of [24, 82, 143, 205, 255]) expect(processed.data).toContain(value);
    expect(contour(processed, settings).paths.length).toBeGreaterThan(0);
    expect(raster(processed, settings).paths.length).toBeGreaterThan(0);
    expect(raster(processed, settings, 'grayscale').paths.length).toBeGreaterThan(0);
  });

  it('lays out the actual plain-text sample using bundled stroke fonts', () => {
    const doc = pages.find((page) => page.route === '/text-to-gcode/').doc;
    const text = doc.querySelector('.guide-text-example').textContent;
    expect(text).toMatch(/^[ -~\n]+$/);
    expect(doc.querySelector('a[href="/examples/LICENSE.txt"]')).not.toBeNull();
    const result = layoutText({ text, page: 0, layout: { ...defaultTextLayout } });
    expect(result.info.pageCount).toBe(1);
    expect(result.toolpath.paths.length).toBeGreaterThan(0);
  });
});

describe('Legal pages', () => {
  it.each([
    ['/privacy/', 'Privacy Policy'],
    ['/terms/', 'Terms of Service'],
    ['/license/', 'MIT License'],
  ])('serves a standalone %s document with working navigation', (route, heading) => {
    const doc = parseHtml(read(`.${route}index.html`));
    expect(doc.querySelector('h1')?.textContent).toBe(heading);
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(base + route);
    expect(doc.querySelector('link[rel="stylesheet"][href="/guides.css"]')).not.toBeNull();
    expect(doc.querySelector('nav a[href="/"]')?.textContent).toBe('Image to G-code');
    expect(doc.querySelector('footer a[href="/?cookie-settings=1"]')?.textContent).toBe('Cookie Settings');
    expect([...doc.querySelectorAll('script')].map((node) => node.getAttribute('src'))).toEqual(['/theme-init.js']);
  });

  it('displays the repository license verbatim', () => {
    const doc = parseHtml(read('license/index.html'));
    expect(doc.querySelector('pre')?.textContent).toBe(read('LICENSE'));
  });
});
