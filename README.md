# image-to-gcode

> **Beta:** The main features are working, but bugs, incomplete areas, and performance issues should still be expected.

A browser-based image/vector/document-to-G-code utility for CNC routers, pen plotters, and generic XY laser-style machines. Source files stay in the browser. The converter requires no account or application backend. Optional PostHog analytics runs only after consent.

Try it online: https://imagetogcode.ca/

## Features

* PNG, JPEG, WebP, and native SVG import with drag/drop
* Dedicated Text / Document workflow with direct typing and local DOCX or text-PDF extraction
* Editable extracted text, explicit imported-page markers, word wrapping, alignment, and separately exported output pages
* Shared paper setup, drawable-area fit, and local setup presets for raster, SVG, and text jobs
* Three bundled MIT-licensed, true single-line stroke fonts with direct vector writing paths and unsupported-character warnings
* Raster scanline, contour/outline, grayscale engraving, and SVG centerline conversion
* Interactive 2D toolpath preview with work-area boundary, travel vs working moves, zoom, and playback
* Configurable dimensions, origins, offsets, axis inversion, feeds, Z depths, passes, scan spacing, and image filters
* Capability-driven machine profiles with Generic, GRBL pen, GRBL/FluidNC laser, Marlin pen, and Generic CNC post-processors
* G-code inspector with line numbers, search, copy, and `.gcode` download
* Bounds and configuration warnings plus generated movement/time statistics

## Getting started

```bash
npm install
npm run dev
```

Run quality checks with `npm test`, `npm run typecheck`, and `npm run lint`. Create an optimized bundle with `npm run build`.

The redesigned homepage includes worker-generated conversion examples. For the browser regression checks, serve the build with `npm exec vite -- preview --host 127.0.0.1 --strictPort`, then run `node scripts/workspace-smoke.mjs` in another terminal. Set `CHROMIUM` to the browser executable if it is installed under a different name.

## Architecture

`src/core/image.ts` processes raster pixels and `conversion.ts` converts them to typed geometry. Native SVG follows a separate secure path: `src/vector/parseSvg.ts` copies supported XML geometry into a DOM-free typed model, then `flatten.ts` adaptively converts curves using the physical Toolpath Detail tolerance in the worker. Text and documents are reduced to bounded plain text in `document.worker.ts`; `src/text/layout.ts` lays out locally bundled stroke-font geometry in the toolpath worker. All sources then share coordinate transforms, packed canonical movements, statistics, preview, safety validation, and post-processing. Text intentionally bypasses path reordering/reversal so character order and authored stroke direction remain intact. Trusted modules in `src/postprocessors/` validate the selected machine capabilities and translate canonical movements into controller-specific G-code on demand in the worker. React UI code orchestrates state and rendering; uploaded source data is not persisted.

### Paper setup and placement

Choose A4 (210 × 297 mm), Letter (215.9 × 279.4 mm), or Custom, then set the orientation. **Margins and paper position** controls the four margins and the location of the paper's lower-left corner in machine XY. Paper dimensions are independent of the machine's travel limits. The drawable area is the portion of the inner margins that the machine can reach. Changing paper settings preserves the drawing's size, position, and text layout.

**Fit to drawable area** proposes a physical output size and a uniform scale before applying the fit. It accounts for rotation and leaves smaller output at its current scale. **Centre on paper** moves the working paths to the centre of the sheet and preserves their dimensions. **Undo paper placement** reverses the latest drawing placement action while keeping the source and other settings. The preview's fit button frames the sheet, machine work area, and drawing together.

In the Toolpath preview, amber shows working segments crossing the paper or margins. Red shows out-of-machine working segments, and dashed red shows out-of-machine travel or parking. Paper overflow is advisory. Machine-bound violations continue to block export through preflight.

**Setup presets** saves the paper settings, a reference to an existing output profile, and optional drawing position, rotation, and aspect lock. Review the values displayed before applying a preset. Applying a setup preserves drawing dimensions and wrapping. Presets are stored in this browser and contain only setup settings.

### Text and document support

Choose **Text / document** under Source workflow, then type into the editor or import one `.docx` or text-based `.pdf`. Import and decompression happen in a cancellable browser worker; the document is never uploaded. Extracted content is plain text only—document HTML and embedded content are neither rendered nor executed. PDF source-page boundaries appear as `--- DOCUMENT PAGE BREAK ---` markers in the editor and force a new output page.

The selected plotter font replaces fonts from the source document. Exact typography, columns, tables, images, headers/footers, and rich formatting are not preserved. Text and paper measurements are stored in millimetres and shown in the selected units. **Reflow text to drawable area** updates wrapping and pagination at the current text size and sets rotation to 0°. The existing line and page breaks are preserved when you apply **Fit to drawable area**; its confirmation shows the resulting text size before scaling the laid-out page. Reflow retains explicit line and page breaks and creates additional pages for vertical overflow. Select, preview, preflight, and export each output page separately so paper can be changed between jobs. Preview and export are generated from the same canonical movements.

The bundled Plotter Simplex, Plotter Script, and Plotter Technical faces are original single-line centerline fonts, not outline fonts labeled as handwriting. Their MIT notice is retained in `public/fonts/LICENSE.txt`. Unsupported characters are reported visibly and occupy their normal advance rather than disappearing and collapsing the surrounding text.

DOCX support extracts the main document body and practical paragraph, tab, line-break, and page-break structure. PDF support handles common text content streams, Unicode maps, inherited resources, and PDF object streams, but it is deliberately not a complete PDF renderer. Scanned/image-only pages require OCR before import. Encrypted documents are rejected, legacy `.doc` files must first be converted to `.docx`, and corrupt, oversized, unsupported-compression, or excessively complex files produce explicit errors. Split documents that exceed the advertised limits.

### Native SVG support

SVG import supports paths (`M/L/H/V/C/S/Q/T/A/Z`, absolute and relative), lines, polylines, polygons, rectangles including rounded corners, circles, ellipses, groups, nested transforms, common `viewBox`/`preserveAspectRatio` behavior, and unitless/px/mm/cm/in/pt/pc dimensions. Stroke geometry is plotted as its centerline. Fill-only geometry is imported as an outline with a visible warning; fills are not hatched.

SVG is treated as untrusted input. Markup is never injected into the page. Scripts, event handlers, external resources and URLs, stylesheets, images, `foreignObject`, text, `use`/`symbol`, clipping, masks, filters, patterns, and gradients are ignored with deduplicated warnings where encountered. File, XML-node, nesting, path-command, parsed-segment, and flattened-point limits bound processing. SVG support is intentionally a practical geometry subset, not full SVG specification compatibility.

Transform order is SVG local geometry → nested SVG/group affine transforms → root `viewBox` mapping → physical output scaling → app placement/rotation → machine origin and axis inversion. For SVG, Toolpath Detail is the maximum adaptive curve-flattening deviation in millimetres; it does not invoke raster resampling.

## Development

This project was built using a combination of human-written code and AI-assisted coding tools. AI-generated or AI-assisted changes were reviewed by a human

## Machine profiles and export

A post-processor defines controller syntax and capabilities. An output profile selects that processor, its controller command blocks, and CNC pass depth; separately persisted job settings supply work area, feeds, placement, and Z limits. Built-in processors are trusted bundled code—saved data cannot inject executable plugins. Older custom profiles migrate to the conservative Generic processor while retaining their command strings. Custom profiles and settings persist in localStorage. Exports use `source-name-mode.gcode`. See [Machine output and post-processors](docs/machine-output.md).

Pen and laser processors require explicit user-configured on/off commands. Generic CNC always generates standalone safe-Z retraction before XY rapid travel, but never silently starts a spindle. No processor assumes homing has occurred.

## Safety

**Generated G-code must be inspected and machine configuration verified before use.** Machine-aware post-processing and preflight improve controller-specific output and validation but do not guarantee safe real-machine operation. Toolpath visualization cannot account for workholding, fixtures, firmware behavior, tool selection, or machine limits. Incorrect commands can damage equipment or cause injury. Never run unreviewed output on a real machine.

## Limitations and roadmap

SVG text-to-outline conversion, fill hatching, CSS styling, clipping, masks, filters, gradients, referenced symbols, and external resources are not supported. SVG stroke width is retained only as metadata and does not offset centerlines. Document import does not preserve rich layout and does not perform OCR. The bundled writing fonts currently cover printable ASCII; other characters are warned about before export. Other future work could include wider Unicode stroke-font coverage, SVG export, rotary support, and richer machine post-processors. Performance and secondary features are still being improved during beta.

## Contributing

Bug reports, feature requests, and code contributions are welcome. See CONTRIBUTING.md for the beginner-friendly workflow, development checks, and pull request guidance.

## Optional Sentry error reporting

Error reporting is off by default. For an authorized production build, provide the public project DSN as `VITE_SENTRY_DSN` and optionally the Git commit SHA as `VITE_SENTRY_RELEASE`. No authentication token belongs in a Vite environment variable. The CSP permits only the provisioned Sentry ingestion host. The SDK sends a fixed exception description and same-origin application bundle stack positions; it does not send uploads, document text, filenames, input values, request data, cookies, breadcrumbs, recordings, logs, metrics, or traces. No source maps are uploaded. A production build with a configured DSN must be verified using a controlled staging exception and the outgoing event before approving rollout.

## Public conversion guides and SEO

The product homepage is at `/` and the converter is at `/workspace/`. Vite builds the workspace and all three guides as standalone HTML entry points:

- `/svg-to-gcode/`
- `/png-to-gcode/`
- `/text-to-gcode/`

The guides work without JavaScript; Vite builds them at their existing URLs alongside the converter. The guides send optional PostHog pageviews after the visitor accepts analytics on the homepage or in the workspace and both `VITE_POSTHOG_PROJECT_TOKEN` and `VITE_POSTHOG_HOST` are configured at build time. It uses the same project as the converter for referral and session attribution, without click autocapture, replay, or exception tracking on the guides. Keep canonical URLs, homepage links, Vite HTML inputs, and `public/sitemap.xml` in sync when adding or renaming pages. The site's canonical origin is `https://imagetogcode.ca`.

The vector and raster guides provide original lightweight example inputs in `public/examples/`: a 100 × 70 mm SVG canvas containing six stroked shapes and a 640 × 448 pixel grayscale PNG containing shapes and four tonal swatches. The examples and the text guide's copyable sample are distributed under the included MIT notice. They are intended for preview and export testing only; they are not calibration patterns or ready-to-run machine jobs.
