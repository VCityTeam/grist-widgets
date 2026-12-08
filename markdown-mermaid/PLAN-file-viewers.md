# Plan: ` ```pdf ` and ` ```docx ` viewers for Grist attachments

Status: **Phases 0–4 done in code, plus PDF via pdf.js (prints correctly in real Grist, in Zen and Chrome). Phase 4 (PDF text layer) passed its stubbed test, and its real-Grist check, as reported by the user: print, drag-select and paste, Ctrl+F and alignment after resizing, the last three in Zen and Brave. Left to check: a rotated or landscape page, and text in the printed PDF. Then the Docs step.** The DOCX embedded-font issue is deferred: see "Open issues (out of scope for now)" at the end.

## Phase 4 result

- **Implemented as designed**, with these differences from the plan:
  - **`pdf_viewer.css` is a shared constructable stylesheet, not a `<link>`.** `loadTextLayerSheet()` fetches it once, parses it into a `CSSStyleSheet` (`baseURL` set to the CDN file), and every viewer's shadow root adopts it (`adoptedStyleSheets`). A `<link>` per viewer would reparse 169 KB on every debounced re-render, and would briefly show the spans as visible black text until it loaded. If the CSS fails to load, the viewer shows the page images without a text layer and logs a `console.warn`.
  - **The text content isn't kept.** Each page's layer is rendered once, into a detached `div.textLayer` (this works: pdf.js measures text with its own canvas, not the DOM), and cached in the page entry. The entry also keeps `pointWidth` (the page width in PDF points) instead of the `PageViewport`, which is only needed to render the layer.
  - **Scale factor: CSS only (the plan's step 4 alternative), not a `ResizeObserver`.** Each `.pdf-page` is a size container (`container-type: inline-size`) and sets `--total-scale-factor: tan(atan2(100cqw, <page width in pt>px))` inline. The text layer then follows the page width on screen and in the print layout alike, with no script. The first version used a `ResizeObserver`, which doesn't run for the print layout, so the layer had to be hidden in print. The user then reported that the printed PDF had no selectable text, which is why it was switched.
  - **Selection and copy, as in pdf.js's `TextLayerBuilder`.** `mousedown` adds `.selecting` to the layer (which moves `.endOfContent`), and a one-shot `pointerup` removes it. A `copy` listener on the shadow root puts only `text/plain` on the clipboard. Otherwise the transparent spans' HTML would paste as invisible text into rich editors.
  - Pages without text (`items.length === 0`) get no layer. A failing `getTextContent()` logs a `console.warn` and also gives no layer.
- **Page markup.** `<div class="pdf-page">` contains the `<img>` and the cloned `.textLayer`. Its inline `--page-width` (natural size in px), `--page-aspect` and `--total-scale-factor` set its size: `width: min(100%, var(--page-width))` on screen, and `min(100%, (100vh - 2px) * var(--page-aspect))` in print. That's one PDF page per sheet, as large as fits. The 2px matter: at exactly 100vh, rounding pushed a full-height page's image to the next sheet and left its text layer behind on an otherwise blank sheet. The page layout and print rules moved from `index.html` into `PDF_VIEWER_STYLE`, in the shadow root. The outer `.pdf-viewer` keeps only its box (border, 80vh scroll, gray background), and in print, no limit.
- **Stubbed test passed** (Playwright/Chromium, unminified pdf.js served in place of `pdf.min.mjs` to count `getTextContent` calls). It used a 2-page A4 PDF, an A4 landscape one, an A5 one patched with `/Rotate 90`, an A6 one with no text, and a 404:
  - Every page with text has a `.textLayer` with its `.endOfContent`, and the spans contain the page text. The no-text page has no layer, and the 404 is still reported in `#error`.
  - The layer's box matches the image's within 1 px at viewport widths 1200 and 600, rotated page included. The spans shrink with the page.
  - `pdf_viewer.css` doesn't leak: its `:root` variables are absent from the document, and no `.textLayer` exists outside the shadow roots.
  - A `setBaseAndExtent` selection across page 1's spans gives `"Hello Phase Four selectable text\nAnother line here"`. A `copy` event yields `text/plain` only.
  - Five fast `input` events then a re-render: `getTextContent` stays at 5 calls (one per page), each file is fetched once, `pdf_viewer.css` is fetched once, the token is requested once, and the layers are still aligned.
  - **Print keeps the text layer.** In print media the `.textLayer` is still shown and matches its image within 1 px, and the page shadow is gone. `page.pdf()` put each of the 5 PDF pages on its own sheet (7 sheets in all, with the intro paragraph and trailing text). Extracting the printed PDF's text with pdf.js gives each PDF page's text on its own sheet: the printed PDF is image plus invisible, selectable text, like an OCR'd scan. This was checked in Chromium only. Whether Firefox (Zen) keeps `color: transparent` text in its printed PDF is part of the real-Grist check below.
- **Real-Grist print check passed**, as reported by the user: the printed PDFs look good, after the switch to CSS-only scaling. Which browsers were tested wasn't recorded.
- **Real-Grist screen checks passed in Zen (Firefox-based) and Brave (Chromium-based)**, as reported by the user:
  - Drag-select and paste.
  - Ctrl+F finds text inside the PDF.
  - Alignment holds after resizing the widget.
- **Not yet checked in real Grist:**
  - A rotated or landscape page. The stubbed test covered both.
  - Selecting and searching text in the printed PDF, if the print check above didn't cover it. Do it in Zen especially: it's the open question of whether Firefox keeps `color: transparent` text in its printed PDF.

## PDF via pdf.js (replaces the iframe)

- **Why.** An `<iframe>` can't print the embedded PDF (Phase 3 printed a `[PDF attachment <id>]` placeholder). Now `renderPdf` rasterizes each page with pdf.js (`pdfjs-dist@6.5.438`, ESM, loaded with a dynamic `import()` on the first ` ```pdf ` block) and inserts the pages as plain `<img class="pdf-page">` elements in a `.pdf-viewer` box. They print like the rest of the document.
- **Details.**
  - Pages are rendered one at a time at `PDF_RENDER_SCALE` 2.5 (~180 dpi) on a white canvas, and saved as PNG `blob:` URLs.
  - `pdfPagesCache` keeps them by attachment id for the session, so re-renders while typing reuse them. The `img` `width`/`height` attributes are the PDF page's natural CSS size.
  - The exact version pin matters: pdf.js refuses to run if the API and worker versions differ.
  - The worker is cross-origin: pdf.js wraps it in a `blob:` module worker itself.
- **Screen.** A scrolling gray box (max 80vh) of page images with shadows. There's a "⤓ Download" button, like DOCX, since there's no native viewer toolbar anymore.
- **Print.** The box loses its height limit and styling. Each page is `max-width: 100%; max-height: 100vh` (aspect ratio kept) and `break-inside: avoid`, and each page after the first gets `break-before: page`. The `.print-only` placeholder is gone.
- **Trade-offs vs the native viewer.**
  - The text can't be selected or searched (pdf.js's `TextLayer` could add that later).
  - Links and form fields aren't active, and there's no built-in zoom.
  - Very long PDFs cost memory, since every page is a ~180 dpi PNG.
- **Stubbed test passed** (Playwright/Chromium):
  - A 3-page A4 PDF and a landscape one render as 3 + 1 images.
  - An invalid file shows `Invalid PDF structure.` and a 404 shows `HTTP 404`, in `#error`, with their source blocks kept.
  - DOCX and Mermaid still render.
  - Typing doesn't refetch anything, and the token is requested once.
  - `page.pdf()` printed 6 A4 pages, each PDF page on its own sheet at full width.
- **Real-Grist print check passed in Zen and Chrome**, as reported by the user: PDF pages print in full, one per sheet.

## Phase 3 result

- Implemented as planned: `@media print` block in `index.html`; `renderPdf` adds a `.print-only.pdf-print-placeholder` (`[PDF attachment <id>]`); `renderDocx` adds a `<style>` (`DOCX_PRINT_STYLE`) inside the shadow root and passes docx-preview's `hideWrapperOnPrint: true`, which drops the gray wrapper, padding and page shadows in print.
- docx-preview sets each `section.docx`'s width, min-height and padding inline from the Word page size, so the shadow-root print rules use `!important` to let it fill the printed page. With `ignoreLastRenderedPageBreak: true`, docx-preview starts a new section at every explicit page break, page-break-before paragraph and section break (continuous ones included). The print rule `section.docx + section.docx { break-before: page }` keeps those breaks, matching the on-screen pages.
- `.mermaid-viewport > svg` uses `max-width: 100%` **without** `!important`: Mermaid sets an inline `max-width` equal to the diagram's natural width, and overriding it blew small diagrams up to full page width.
- Stubbed test (Playwright/Chromium, `emulateMedia print` + `page.pdf`, A4) passed on a long document with a 3×-zoomed/panned Mermaid diagram, a `pdf` and a 2-page `docx`. It printed 4 pages. In print, `#canvas` has `overflow: visible`; the editor, `#error`, and the diagram and docx download buttons are hidden; the PDF iframe is hidden and its placeholder shown (hidden on screen); the SVG has no transform and prints at natural size; the docx wrapper has no background or shadow, and the docx's second section has `break-before: page`; long `pre` blocks wrap.
- Real-Grist test passed in Zen (Firefox-based), as reported by the user: Grist's print-widget button prints the widget's own document, so the `@media print` rules apply.
- Real-Grist print check also passed in Chrome, as reported by the user (with the pdf.js PDF rendering). The Phase 2 Chrome DOCX embedded-font recheck is deferred: see "Open issues" at the end.

## Phase 2 result

- Tested successfully in a real Grist document with a real `.docx`, as reported by the user, in Zen (Firefox-based). Not yet checked in Chrome: recheck there during Phase 3's real-Grist test, especially embedded fonts (see below).
- docx-preview pinned to `@0.4` (latest 0.4.1; global `docx`, needs the global `JSZip` from `jszip@3`).
- Stubbed test passed: the `.docx-viewer` shadow root contains the text; the `https:` link gets `target=_blank rel=noopener noreferrer`, and a `javascript:` link loses its `href`; ⤓ Download saves `attachment-<id>.docx`; error blocks and Mermaid behave as before; after several fast `input` events each file is fetched once and the token is requested once.
- Fixed a Phase 1 bug: concurrent `getToken()` calls made one token request each while the first was pending (`tokenExpiry` was still 0). The expiry is now `Infinity` while a request is in flight.
- Known limitation, not hit in the real-Grist test: Chrome ignores `@font-face` rules declared inside a shadow root, so fonts embedded in a `.docx` may fall back to system fonts.

## Phase 0 result

Spike run inside a real Grist document, with the widget served from `python3 -m http.server` (cross-origin to Grist, as in production). Both checks passed, as reported by the user:

- The `fetch` of `${baseUrl}/attachments/<id>/download?auth=<token>` succeeds with `requiredAccess: 'full'`.
- The PDF displays in an `<iframe>` with a `blob:` URL, so the sandboxed widget frame does not block the native viewer. No need to switch to pdf.js.

The spike code has been removed from `app.js` and `requiredAccess` is back to `'read table'` until Phase 1 changes it to `'full'`. Which browsers were tested was not recorded; re-check Firefox and Chrome during Phase 1's real-Grist test.

 Read `CLAUDE.md` (the repo's conventions and how to test) and `markdown-mermaid/app.js` before starting.

## Goal

Let a Markdown cell embed a PDF or Word file that is stored as a **Grist attachment in the same document**, referenced by its attachment id. Embeds are rendered inline in the document pane, the same way ` ```mermaid ` blocks become diagrams:

````markdown
```pdf
12
```

```docx
13
```
````

- **PDF**: originally shown with the browser's native viewer in an `<iframe>` with a `blob:` URL; now rendered to page images with pdf.js (see "PDF via pdf.js" above).
- **DOCX**: rendered to HTML in the browser with [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) (Apache-2.0).
- **PDF** has no custom download button: the browser's PDF viewer already has one. **DOCX** embeds get a "⤓ Download" button (`.file-download`) that saves the file, reusing the existing `downloadBlob()`, since the rendered HTML has no download control.

**Only attachment ids are accepted.** A block's content must be a positive integer (after trimming). Anything else, URLs included, is an error. There is no external-URL support.

Out of scope: legacy `.doc` files, editing, and attachments from other documents.

## How it works

- **Access token.** `grist.docApi.getAccessToken({ readOnly: true })` returns `{ token, baseUrl, ttlMsecs }`. The file is then at `` `${baseUrl}/attachments/${id}/download?auth=${token}` ``.
- **Required access level.** Getting a token requires the widget to ask for full document access, so `grist.ready()` must change `requiredAccess` from `'read table'` to `'full'`. Users will be asked to grant it.
- **Why `blob:` URLs.** Grist's download endpoint answers with `Content-Disposition: attachment`, which makes the browser download the file instead of showing it. The token in the URL also expires. So always `fetch()` the file and display it from a `blob:` URL; never put the API URL in the page.
- **Caching.** Attachment content never changes for a given id, so files are cached by id for the whole session. Typing (which re-renders constantly) never downloads a file again.

## Constraints (do not break)

- No build step: dependencies come from the jsdelivr CDN via `<script>` tags in `index.html`. Code stays in `app.js`.
- Keep `DOMPurify.sanitize()` strict. Do **not** allow `iframe`/`embed`/`object` in DOMPurify. Embeds are created by our own code after sanitizing, as Mermaid diagrams are.
- **Print-friendly.** Printing the widget (Grist's "Print widget" button, or Ctrl+P inside the widget) must print the whole rendered document across as many pages as needed, without the editor or other screen-only UI. See Phase 3. Every new element (embeds, buttons) needs a print rule.
- Failure behavior mirrors Mermaid: leave the source block in place, add an error class, and add the message to `#error`. Don't blank the document.

## Phase 0: spike (do this first, ~15 min)

1. Temporarily, in `app.js`:
   - Set `requiredAccess: 'full'`.
   - Fetch one known attachment id through the token URL.
   - Display it in an `<iframe>` with a `blob:` URL.
2. Load the widget **inside a real Grist document** (served from `python3 -m http.server`, so it's cross-origin to Grist like in production). Test in Chrome and Firefox.
3. Check two things, and record the results at the top of this file:
   - The `fetch` succeeds: cross-origin access to the Grist API with `?auth=` works.
   - The PDF actually displays. Grist sandboxes widget iframes, and Chrome's built-in PDF viewer may refuse to display in a sandboxed frame.
4. If either check fails, **stop and report back.** A blocked PDF viewer would mean switching to pdf.js canvas rendering, which needs a separate decision. DOCX doesn't depend on the PDF viewer.

## Phase 1: attachment loading + PDF

### `app.js`

1. **`grist.ready()`**: change to `requiredAccess: 'full'` and update the comment to say why (access token for attachments).
2. **Token**:
   - `getToken()` caches the promise from `grist.docApi.getAccessToken({ readOnly: true })`.
   - Store its expiry time, computed as `Date.now() + ttlMsecs - 30_000`, and request a new token once that time has passed.
   - If the token request rejects, clear the cache.
3. **Files**: `const attachmentCache = new Map()`, keyed by id and holding a Promise of `{ blob, objectUrl }`.
   - `loadAttachment(id, mimeType)`:
     - Get a token, then `fetch(`${baseUrl}/attachments/${id}/download?auth=${token}`)`.
     - On `!res.ok`, throw `attachment ${id}: HTTP ${res.status}`; a 404 means no such attachment.
     - Otherwise build `blob = new Blob([await res.blob()], { type: mimeType })` and `objectUrl = URL.createObjectURL(blob)`.
   - On rejection, delete the cache entry so the file is retried on the next render.
   - Never revoke cached object URLs.
4. **`renderAttachmentBlocks(container)`**, modeled on `renderMermaidBlocks`:
   - Query `code.language-pdf, code.language-docx`.
   - For each block:
     - Parse the id with `/^\d+$/` on the trimmed `textContent`. If it doesn't match, the error is `pdf: expected an attachment id, got "…"`.
     - `target = codeBlock.closest('pre') || codeBlock`.
     - Build `<div class="file-embed">` holding the viewer. (Phase 1 removed the Download button for PDF; Phase 2 adds it for DOCX only, calling `downloadBlob(blob, `attachment-${id}.docx`)`, with `.file-download` styles restored in `index.html`.)
     - Call `renderPdf` or `renderDocx` (Phase 2), then `target.replaceWith(wrapper)`.
   - On error: `target.classList.add('embed-error')` and collect `` `${type} ${id}: ${message}` ``.
   - Process blocks concurrently (`Promise.all`) and return the errors.
5. **`renderPdf(entry, el)`**: append `<iframe class="pdf-viewer" title="PDF attachment <id>" src=entry.objectUrl>` to `el`.
6. **`renderContent`**: after `renderMermaidBlocks`, call `renderAttachmentBlocks` and combine both error lists into `#error`.
7. **Stale renders.** `renderContent` is async and can overlap while the user types. Add a module-level `renderGeneration` counter:
   - Increment it at the start of `renderContent` and capture its value.
   - After each `await` in the attachment code, skip `replaceWith` if the generation has changed.
8. **Debounce.** In the editor's `input` handler, keep saving to Grist immediately, but debounce `renderContent(code)` by ~300 ms so iframes aren't recreated (and don't flash) on every keystroke. Calls from `loadRecord` stay immediate.

### `index.html`

Add styles next to the `.mermaid-*` rules:

- `.file-embed`: margin, and `position: relative`.
- `.pdf-viewer`: `width: 100%; height: 80vh; border: 1px solid #ccc;`
- (Phase 2) The DOCX Download button `.file-download`: styled like `.mermaid-download button`.
- `#diagram pre.embed-error`: merge it into the `pre.mermaid-error` selector.

## Phase 2: DOCX

1. In `index.html`, before `app.js`, add:
   - `https://cdn.jsdelivr.net/npm/jszip@3/dist/jszip.min.js`
   - `https://cdn.jsdelivr.net/npm/docx-preview@0.3/dist/docx-preview.min.js`

   Check the current docx-preview version on npm and the name of its global (`docx`). Pin the major version like the other dependencies.
2. **`renderDocx(entry, el)`**:
   - Create `<div class="docx-viewer">` with a **shadow root** (`attachShadow({ mode: 'open' })`). docx-preview injects `<style>` tags, and the shadow root keeps them from restyling the Markdown document.
   - Inside the shadow root, create a style container and a body container.
   - Call `await docx.renderAsync(entry.blob, body, styleContainer, { className: 'docx', inWrapper: true, ignoreLastRenderedPageBreak: true })`.
   - Re-rendering from the cached blob on each render is fine.
   - Load it with MIME type `application/vnd.openxmlformats-officedocument.wordprocessingml.document`.
3. **Links in the file are untrusted.** After rendering, go through every `a[href]` in the shadow root:
   - Keep `#…` bookmarks.
   - Keep only `http:`, `https:` and `mailto:` links, and set `target="_blank" rel="noopener noreferrer"` on them.
   - Remove `href` from everything else.
4. **CSS** for `.docx-viewer`: `max-height: 80vh; overflow: auto; border: 1px solid #ccc;`

## Phase 3: print layout

**Problem.** Printing currently outputs only the first page: the content is cut off and there is no second page. The screen layout causes this:
- `html, body` are `height: 100%; overflow: hidden; display: flex`.
- `#canvas` is `height: 100%; overflow: auto`.

So the print engine sees a single viewport-sized box whose overflow is scrolled or hidden, rather than a document that flows across pages.

**Fix**, in `index.html` with an `@media print { … }` block:

1. **Layout flows across pages:**
   - `html, body`: `height: auto; overflow: visible; display: block`.
   - `#canvas`: `height: auto; overflow: visible`.
   - `#diagram`: `max-width: none`, and less padding.
2. **Hide screen-only UI:**
   - `#editor-container`, `#error`, `.mermaid-download`.
   - `.file-download` (Phase 2).
3. **Mermaid diagrams:**
   - `.mermaid-viewport`: `overflow: visible; border: none; break-inside: avoid`.
   - `.mermaid-viewport > svg`: `transform: none !important; max-width: 100%; height: auto`, so a zoomed or panned diagram prints at its natural size and is never cropped.
4. **PDF embeds:** an `<iframe>` prints at most its visible box (often blank, or only its first page), and the embedded PDF cannot be expanded into the printed pages.
   - In print, hide `.pdf-viewer`.
   - Show a short placeholder instead, e.g. `[PDF attachment 12]`. `renderPdf` adds it as a `.print-only` element, hidden on screen.
   - Document this limitation.
5. **DOCX embeds (Phase 2):**
   - `.docx-viewer`: `max-height: none; overflow: visible; border: none`.
   - Inside the shadow root, the outer `@media print` rules don't apply, so add a print rule there that removes docx-preview's wrapper background, padding and page shadows.
   - Check that page breaks fall at sensible places.
6. **General:**
   - `pre`, `table`, `img`, `blockquote`: `break-inside: avoid` where reasonable.
   - Long `pre` blocks: `white-space: pre-wrap`, so they wrap instead of being clipped.
7. **Check in Grist.**
   - Grist's print-widget button prints the widget iframe's own document, so the `@media print` rules above should apply to it.
   - Verify it in a real Grist document, in Chrome and Firefox, with a document longer than 3 pages that includes a zoomed Mermaid diagram.
   - If Grist's print button sizes the iframe instead of printing its document, record what happens here and decide how to proceed before going further.

## Phase 4: PDF text layer

**Goal.** Make the text of a PDF embed selectable, copyable and findable with the browser's Ctrl+F, as in a PDF viewer. The pages stay the cached PNG images. pdf.js's `TextLayer` lays invisible (`color: transparent`), absolutely positioned `<span>`s over each image, exactly where the text sits on the page.

Out of scope: links and form fields (pdf.js's `AnnotationLayer`), and a custom search UI. Add them later if needed.

### How pdf.js v6's `TextLayer` works (checked in `pdfjs-dist@6.5.438`)

- **API.** `new pdfjs.TextLayer({ textContentSource, container, viewport }).render()` returns a promise.
  - `textContentSource` is either the `TextContent` object returned by `page.getTextContent()` or a stream. A plain object works, so it can be cached.
  - The text is measured with a canvas, not in the DOM.
- **Sizing comes from CSS variables, not pixels.**
  - The constructor calls `setLayerDimensions(container, viewport)`, which sets the container's `width`/`height` to `round(down, var(--total-scale-factor) * <pageWidth>px, var(--scale-round-x))` (and the same for height).
  - Each span's `font-size` is `calc(var(--total-scale-factor) * …)`.
  - So the page wrapper must set:
    - `--total-scale-factor`: displayed CSS px per PDF point.
    - `--scale-round-x` and `--scale-round-y`: `1px`. pdf.js only sets them under `.pdfViewer .page`; without them `round()` is invalid and the layer has no size.
  - `viewport` must be a real `PageViewport`, since `setLayerDimensions` checks `instanceof`. Keep `page.getViewport({ scale: 1 })` in the page cache; `PageViewport` isn't exported, so it can't be rebuilt later.
- **CSS.** The `.textLayer` rules (transparent absolute spans, `font-size`/`transform` formulas, `::selection`, `.endOfContent`, rotation through `data-main-rotation`) live in `web/pdf_viewer.css`. That file is 169 KB, and it also has global rules (`:root` variables, `.dialog`, `.toggle-button`, `.messageBar`, …) that could restyle the Markdown document.

### Design

1. **Shadow root per PDF viewer**, like DOCX: `.pdf-viewer` gets `attachShadow({ mode: 'open' })`.
   - Inside it, add `<link rel="stylesheet" href="${PDFJS_URL}/web/pdf_viewer.css">`, pinned to the same exact version as the JS. The CSS variable contract changes between majors (`--scale-factor` became `--total-scale-factor`), so don't copy the rules by hand.
   - The shadow root keeps `pdf_viewer.css` from reaching the Markdown document.
   - The viewer's screen and print styles move into a `<style>` inside the shadow root (`PDF_VIEWER_STYLE`). The outer `@media print` rules don't apply inside it, as with `DOCX_PRINT_STYLE`. The outer `.pdf-viewer` keeps only its box: border, 80vh scroll, and in print, no limit.
2. **Page markup.** Each page becomes `<div class="pdf-page">`, with `position: relative` and the existing width and print rules, containing:
   - the `<img>` (`display: block; width: 100%; height: auto`);
   - `<div class="textLayer">`, rendered by `TextLayer`, followed by a `<div class="endOfContent">`. That's what pdf.js's viewer appends: it keeps a drag selection from jumping to the end of the document.
3. **Cache text with the images.** In `loadPdfPages`, also store `textContent: await page.getTextContent()` and `viewport: page.getViewport({ scale: 1 })` for each page, before `page.cleanup()`. Re-renders while typing then never parse the PDF again.
4. **Scale factor.** A single `ResizeObserver` on the viewer sets, for each page, `--total-scale-factor = img.clientWidth / viewport.width`. The `scale: 1` viewport is in PDF points. Set it once synchronously after insertion, so the layer is correct before the first resize event.
   - CSS-only alternative, no JS: `container-type: inline-size` on `.pdf-page` and `--total-scale-factor: tan(atan2(100cqw, <width>px))`. It would also scale correctly in print, but it's a trick; use it only if the observer proves fragile.
5. **Rendering cost.** Rendering a `TextLayer` creates one span per text run, which is expensive on long PDFs if it's repeated on every debounced re-render.
   - Render each page's layer once per attachment id into a detached element, and cache it in the same page entry (or a sibling `Map`).
   - On each render, insert `layer.cloneNode(true)`.
   - Check that rendering into a detached container works. If it doesn't, render on first insertion and cache the result.
6. **Print.** Hide `.textLayer` in print, inside the shadow root's print style. `ResizeObserver` doesn't run for the print layout, so the layer would be misaligned, and the images already carry the visible text.
   - Possible later upgrade: with the CSS-only scale (alternative in step 4), keep the layer in print so the printed PDF has selectable text.
7. **Errors.** Treat a failing `getTextContent()` as non-fatal: show the page images without a text layer and `console.warn`, rather than turning the whole embed into an error block. Scanned PDFs simply have no text.

### Tests

- **Stubbed (Playwright).** Use a PDF with known text: Chromium's `page.pdf()` of an HTML page, as in the earlier tests. Check:
  - Each `.pdf-page` has a `.textLayer` with spans that contain the text.
  - The layer's bounding box matches the image's, at two viewport widths (resize, then re-check).
  - Selecting a span range (`Range` + `getSelection()`) and reading `toString()` returns the page text.
  - In print media, `.textLayer` is hidden and `page.pdf()` still gives one PDF page per sheet.
  - Re-rendering while typing doesn't call `getTextContent()` again.
- **Real Grist, Zen and Chrome.**
  - Drag-select text on a page and paste it elsewhere.
  - Ctrl+F finds text inside the PDF. That means searching into the widget iframe and the shadow root, and scrolling the 80vh box to the hit.
  - The highlight lines up with the image after resizing the widget.
  - Printing still works.
  - Try a rotated or landscape page.

## Testing

Follow CLAUDE.md's "quick check" approach (Playwright, with `grist-plugin-api.js` stubbed) plus a real Grist check.

- **Stubbed setup:**
  - Stub `grist.docApi.getAccessToken` to return `{ token: 't', baseUrl: 'http://localhost:8000/fake-api', ttlMsecs: 300000 }`.
  - Use Playwright's `page.route` to serve a sample `.pdf` and `.docx` for `/fake-api/attachments/1/download` and `/2/download`, and a 404 for any other id.
- **Stubbed checks.** Fire `onRecord` with markdown containing `pdf 1`, `docx 2`, `pdf 99` (404), `pdf https://x` (not an id), and one Mermaid block. Assert:
  - An `iframe.pdf-viewer` with a `blob:` src is present.
  - The `.docx-viewer` shadow root contains rendered text.
  - The two bad blocks keep their source, have the `embed-error` class, and both messages appear in `#error`.
  - The Mermaid diagram still renders.
  - The download requests carried `auth=t`.
- **Cache:** fire several `input` events quickly, then assert each attachment was fetched only once and `getAccessToken` was called only once.
- **Print (stubbed):** call `page.emulateMedia({ media: 'print' })` and `page.pdf()` on a long document, then assert:
  - The PDF has more than one page.
  - The editor and buttons are not visible in print.
  - `#canvas` has `overflow: visible`.
- **Real Grist:** re-check Phase 0, including after the token expires (wait more than `ttlMsecs`, edit to add a new block, confirm it loads).

## Docs (when done)

- **CLAUDE.md**, markdown-mermaid section:
  - The new `'full'` access level and why it's needed.
  - The new dependencies.
  - `renderAttachmentBlocks` / `renderPdf` / `renderDocx`.
  - The token and attachment caches and why `blob:` URLs are used.
  - The shadow root, the render generation and the debounce.
  - The print stylesheet, and that PDF embeds print as images, one page per sheet.
  - pdf.js (exact version pin, lazy import, page-image cache) and the text layer (shadow root with `pdf_viewer.css`, CSS-only `--total-scale-factor` via container units, kept in print so the printed PDF has selectable text).
- **README.md**: mention PDF/DOCX attachment embeds in the Markdown+Mermaid line. Explain how to find an attachment id: add a formula column `$MyAttachments.id` next to the attachments column. Check this in a real document; the exact formula may need adjusting.
- Delete this plan file.

## Open issues (out of scope for now)

- **DOCX embedded fonts in Chrome.** Chrome ignores `@font-face` rules declared inside a shadow root, and docx-preview declares a `.docx`'s embedded fonts there (its style container is inside the `.docx-viewer` shadow root). In Chrome, text in those fonts may fall back to system fonts. It was not hit in the Zen real-Grist test, and hasn't been checked in Chrome. Check it with a `.docx` that embeds a font that isn't installed locally. If it shows up, a possible fix is to copy the `@font-face` rules from the shadow root's style container into a `<style>` in the document's `<head>`. Their font-family names come from the file, so they could clash with the page's own fonts.
