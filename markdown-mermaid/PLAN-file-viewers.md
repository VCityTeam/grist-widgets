# Plan: ` ```pdf ` and ` ```docx ` viewers for Grist attachments

Status: **Phase 0 and Phase 1 done (tested); Phase 2 and Phase 3 (print) not started**.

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

- **PDF**: shown with the browser's native viewer in an `<iframe>` with a `blob:` URL.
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
  - The print stylesheet, and that PDF embeds print as a placeholder.
- **README.md**: mention PDF/DOCX attachment embeds in the Markdown+Mermaid line. Explain how to find an attachment id: add a formula column `$MyAttachments.id` next to the attachments column. Check this in a real document; the exact formula may need adjusting.
- Delete this plan file.
