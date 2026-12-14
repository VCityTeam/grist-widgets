// This code is adapted from https://docs.getgrist.com/doc/qnJkZmcudBnq~cAvV7yyj2tZn4q5CD5zpgo to render markdown with Claude

// --- Lazy-loaded libraries ---
// Mermaid, docx-preview and pdf.js are heavy, so each is only loaded the first
// time a block needs it. lazy() shares the pending load between callers and
// forgets a failed one, so it's retried on the next render.
function lazy(load) {
  let promise = null
  return () => {
    if (!promise) {
      promise = load()
      promise.catch(() => (promise = null))
    }
    return promise
  }
}

// Loads a classic script, checked against its Subresource Integrity hash.
function loadScript(src, integrity) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.integrity = integrity
    script.crossOrigin = 'anonymous'
    script.onload = resolve
    script.onerror = () => reject(new Error(`failed to load ${src}`))
    document.head.append(script)
  })
}

// Every library is pinned to an exact version. Mermaid's ES module imports
// dozens of chunks, so it can't carry an SRI hash like the classic scripts.
const loadMermaid = lazy(async () => {
  const { default: mermaid } =
    await import('https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.esm.min.mjs')
  // 'strict' (Mermaid's default): labels are sanitized, `click ... call` is
  // disabled and `click ... href` URLs are sanitized (no javascript:). It's
  // one of Mermaid's "secure" keys, so %%{init}%% directives can't relax it.
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'default',
  })
  return mermaid
})

// docx-preview's UMD build expects JSZip as a global, so load it first.
const loadDocx = lazy(async () => {
  await loadScript(
    'https://cdn.jsdelivr.net/npm/jszip@3.10.2/dist/jszip.min.js',
    'sha384-DdGlNq+wVXAn83gXqwyeFHB7iyXy6L0rLrNzgDmhKWPjiJLg9vj6qosYmZmkMfQ+',
  )
  await loadScript(
    'https://cdn.jsdelivr.net/npm/docx-preview@0.4.1/dist/docx-preview.min.js',
    'sha384-DifWB1GSGsQgwTegPEbGdEMnGZpmfhUsx9A3WuHv+rfQVCFXMhawW/v4AZcP1FzL',
  )
  return window.docx
})

// --- Sanitizing everything that is shown ---
// Markdown, Mermaid diagrams and attachments (possibly from third parties)
// are all untrusted: each library's HTML/SVG output goes through DOMPurify
// before it is shown, on top of the page's Content-Security-Policy.

// Mermaid's SVG: HTML labels live in <foreignObject>, which DOMPurify must be
// told is an HTML integration point (as in SVG itself) to keep their content.
// MathML: Mermaid's KaTeX math and docx-preview's Word equations.
const SVG_PURIFY = {
  USE_PROFILES: { svg: true, svgFilters: true, html: true, mathMl: true },
  ADD_TAGS: ['foreignObject'],
  HTML_INTEGRATION_POINTS: { foreignobject: true },
}

// docx-preview's output: images/fonts are blob: URLs of the file's own parts,
// so blob: is allowed on top of DOMPurify's default schemes. DOMPurify tests
// this against every attribute that isn't a known non-URL one (lang, rowspan,
// …), so like its default it must accept scheme-less values; javascript: and
// other schemes are still dropped. sanitizeDocxLinks() then narrows links down.
const DOCX_PURIFY = {
  ...SVG_PURIFY,
  IN_PLACE: true,
  ALLOWED_URI_REGEXP:
    /^(?:(?:https?|mailto|tel|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
}

// CSS can't run script, but url() (and image-set()/src()) can fetch from
// anywhere: a tracking beacon telling the sender who opened the file, and when.
// Only the file's own resources (blob:/data:) and in-document #refs are kept.
function hasExternalCssUrl(value) {
  if (/(?:image-set|src)\s*\(/i.test(value)) return true
  for (const [, , url] of value.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
    if (!/^(?:blob:|data:|#)/i.test(url)) return true
  }
  return false
}

function stripExternalCssUrls(style) {
  for (let i = style.length - 1; i >= 0; i--) {
    if (hasExternalCssUrl(style.getPropertyValue(style[i])))
      style.removeProperty(style[i])
  }
}

function stripExternalCssRules(rules) {
  for (const rule of rules) {
    if (rule.style) stripExternalCssUrls(rule.style)
    if (rule.cssRules) stripExternalCssRules(rule.cssRules)
  }
}

// Filters the <style> elements, style attributes and url()-valued attributes
// (e.g. SVG fill) under root. Stylesheets are re-serialized through a
// constructable sheet, which also drops @import (replaceSync ignores it); the
// <style> elements aren't connected yet, so they have no .sheet of their own.
function sanitizeCss(root) {
  for (const el of root.querySelectorAll('style')) {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(el.textContent)
    stripExternalCssRules(sheet.cssRules)
    el.textContent = [...sheet.cssRules].map((r) => r.cssText).join('\n')
  }
  for (const el of root.querySelectorAll('*')) {
    if (el.style) stripExternalCssUrls(el.style)
    for (const { name, value } of [...el.attributes]) {
      if (
        name !== 'style' &&
        /url\s*\(/i.test(value) &&
        hasExternalCssUrl(value)
      ) {
        el.removeAttribute(name)
      }
    }
  }
}

// html: true passes raw HTML in the Markdown through to the output;
// DOMPurify below sanitizes the result since that reopens script/HTML injection.
const md = markdownit({ html: true, linkify: true })
md.use(markdownitFootnote)
md.use(mdItPluginAlert.alert)

const editor = document.getElementById('editor')
const element = document.getElementById('diagram')
const errorDiv = document.getElementById('error')
const editorContainer = document.getElementById('editor-container')
const toggleEditorButton = document.getElementById('toggle-editor')

const MARKDOWN_COLUMN = 'markdown'

let currentColumn = MARKDOWN_COLUMN
let currentRecordId = null

// --- Editor minimize/expand ---
function setEditorMinimized(minimized) {
  editorContainer.classList.toggle('minimized', minimized)
  toggleEditorButton.textContent = minimized ? '»' : '« Minimize'
}

toggleEditorButton.addEventListener('click', () => {
  setEditorMinimized(!editorContainer.classList.contains('minimized'))
})

// Start with the editor minimized so the rendered canvas gets the initial focus.
setEditorMinimized(true)

// --- Zoom & Pan (per diagram) ---
// Wraps a rendered Mermaid SVG in a fixed-width window: the wheel zooms toward
// the cursor, dragging pans, and double-click resets the view.
function makeViewport(svg) {
  const viewport = document.createElement('div')
  viewport.className = 'mermaid-viewport'
  viewport.appendChild(svg)

  let scale = 1
  let x = 0
  let y = 0
  let drag = null
  const update = () => {
    svg.style.transform = `translate(${x}px, ${y}px) scale(${scale})`
  }

  viewport.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const next = Math.max(
        0.1,
        Math.min(scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1), 5),
      )
      const rect = viewport.getBoundingClientRect()
      const px = e.clientX - rect.left
      const py = e.clientY - rect.top
      // Keep the point under the cursor fixed while zooming.
      x = px - ((px - x) * next) / scale
      y = py - ((py - y) * next) / scale
      scale = next
      update()
    },
    { passive: false },
  )
  viewport.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    drag = { x: e.clientX - x, y: e.clientY - y }
    viewport.setPointerCapture(e.pointerId)
  })
  viewport.addEventListener('pointermove', (e) => {
    if (!drag) return
    x = e.clientX - drag.x
    y = e.clientY - drag.y
    update()
  })
  viewport.addEventListener('pointerup', () => (drag = null))
  viewport.addEventListener('dblclick', () => {
    scale = 1
    x = y = 0
    update()
  })

  return viewport
}

// --- Markdown + Mermaid rendering engine ---
async function renderMermaidBlocks(container) {
  const errors = []
  const codeBlocks = container.querySelectorAll('code.language-mermaid')
  if (!codeBlocks.length) return errors

  let mermaid
  try {
    mermaid = await loadMermaid()
  } catch (err) {
    codeBlocks.forEach((c) =>
      (c.closest('pre') || c).classList.add('mermaid-error'),
    )
    return [err.message || String(err)]
  }

  let i = 0
  for (const codeBlock of codeBlocks) {
    const code = codeBlock.textContent
    const uniqueId = `mermaid-${Date.now()}-${i++}`
    const target = codeBlock.closest('pre') || codeBlock

    try {
      const { svg } = await mermaid.render(uniqueId, code)
      const wrapper = document.createElement('div')
      wrapper.innerHTML = DOMPurify.sanitize(svg, SVG_PURIFY)
      const diagram = wrapper.firstElementChild
      if (!diagram) throw new Error('diagram removed by the sanitizer')
      target.replaceWith(makeViewport(diagram))
    } catch (err) {
      // Leave the source code block displayed (with an error style) instead of clearing it,
      // which avoids the screen flickering while the user is typing.
      target.classList.add('mermaid-error')
      errors.push(err.message || String(err))

      // Clean up the cached badge Mermaid generates that pollutes the DOM on failure
      const badElement = document.getElementById(uniqueId)
      if (badElement) badElement.remove()
    }
  }

  return errors
}

// --- Attachment embeds (```pdf / ```docx blocks) ---
// Grist's download endpoint sends Content-Disposition: attachment and the token
// expires, so files are fetched once and rendered from the downloaded Blob.
// Attachment content never changes for a given id: cache for the whole session
// (so a fresh token per fetch costs at most one request per attachment).
const attachmentCache = new Map()

function loadAttachment(id) {
  if (!attachmentCache.has(id)) {
    const promise = (async () => {
      const { token, baseUrl } = await grist.docApi.getAccessToken({
        readOnly: true,
      })
      const res = await fetch(
        `${baseUrl}/attachments/${id}/download?auth=${token}`,
      )
      if (!res.ok) throw new Error(`attachment ${id}: HTTP ${res.status}`)
      return res.blob()
    })()
    attachmentCache.set(id, promise)
    promise.catch(() => attachmentCache.delete(id))
  }
  return attachmentCache.get(id)
}

// PDFs are rasterized page by page with pdf.js into plain <img> elements, part
// of the document itself: unlike an <iframe> with the native viewer, they
// print in full, one PDF page per printed page. pdf.js is an ES module, loaded
// only when a ```pdf block is first rendered; the API and worker versions must
// match exactly, hence the exact pin.
const PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438'
// 1 = 72 dpi; 2.5 gives ~180 dpi, sharp on HiDPI screens and in print.
const PDF_RENDER_SCALE = 2.5
// CSS px per PDF point.
const PX_PER_PT = 96 / 72

const loadPdfjs = lazy(async () => {
  const pdfjs = await import(`${PDFJS_URL}/build/pdf.min.mjs`)
  // Cross-origin worker: pdf.js wraps it in a blob: module worker itself.
  pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS_URL}/build/pdf.worker.min.mjs`
  return pdfjs
})

// pdf.js's text layer stylesheet (transparent, absolutely positioned <span>s
// sized from --total-scale-factor). It's 169 KB with many unrelated rules, so
// it's only applied inside each PDF viewer's shadow root: fetched and parsed
// once, then shared by every viewer as an adopted stylesheet.
const loadTextLayerSheet = lazy(async () => {
  const url = `${PDFJS_URL}/web/pdf_viewer.css`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`pdf_viewer.css: HTTP ${res.status}`)
  const sheet = new CSSStyleSheet({ baseURL: url })
  return sheet.replace(await res.text())
})

// Rendered page images and text layers, cached by attachment id like the
// files themselves, so re-renders while typing never parse the PDF again
// (object URLs are never revoked).
const pdfPagesCache = new Map()

// Renders a page's text layer once, into a detached element that renderPdf
// clones. Returns null for a page without text (e.g. scanned) or on failure:
// the page is then shown without selectable text, not as an error.
async function renderTextLayer(pdfjs, page, viewport, n) {
  try {
    const textContent = await page.getTextContent()
    if (!textContent.items.length) return null
    const container = document.createElement('div')
    container.className = 'textLayer'
    await new pdfjs.TextLayer({
      textContentSource: textContent,
      container,
      viewport,
    }).render()
    // pdf.js builds plain <span>s from the text with textContent; sanitized
    // anyway, like everything else shown (once, since the layer is cached).
    DOMPurify.sanitize(container, { IN_PLACE: true })
    // As in pdf.js's viewer: keeps a drag selection past the last line from
    // jumping to the end of the document.
    const end = document.createElement('div')
    end.className = 'endOfContent'
    container.append(end)
    return container
  } catch (err) {
    console.warn(`PDF page ${n}: no text layer:`, err)
    return null
  }
}

function loadPdfPages(id, blob) {
  if (!pdfPagesCache.has(id)) {
    const promise = (async () => {
      const pdfjs = await loadPdfjs()
      const loadingTask = pdfjs.getDocument({
        data: new Uint8Array(await blob.arrayBuffer()),
        cMapUrl: `${PDFJS_URL}/cmaps/`,
        standardFontDataUrl: `${PDFJS_URL}/standard_fonts/`,
        wasmUrl: `${PDFJS_URL}/wasm/`,
        iccUrl: `${PDFJS_URL}/iccs/`,
      })
      try {
        const pdf = await loadingTask.promise
        const pages = []
        // One page at a time, to keep memory bounded on long documents.
        for (let n = 1; n <= pdf.numPages; n++) {
          const page = await pdf.getPage(n)
          const viewport = page.getViewport({ scale: PDF_RENDER_SCALE })
          const canvas = document.createElement('canvas')
          canvas.width = Math.ceil(viewport.width)
          canvas.height = Math.ceil(viewport.height)
          const canvasContext = canvas.getContext('2d')
          canvasContext.fillStyle = 'white'
          canvasContext.fillRect(0, 0, canvas.width, canvas.height)
          await page.render({ canvas, canvasContext, viewport }).promise
          const png = await new Promise((resolve) =>
            canvas.toBlob(resolve, 'image/png'),
          )
          canvas.width = canvas.height = 0 // free the bitmap now
          // In PDF points. Must be a real PageViewport (TextLayer checks
          // instanceof, and the class isn't exported), so it's built here.
          const pointViewport = page.getViewport({ scale: 1 })
          const textLayer = await renderTextLayer(pdfjs, page, pointViewport, n)
          page.cleanup()
          pages.push({
            url: URL.createObjectURL(png),
            width: Math.round(pointViewport.width * PX_PER_PT),
            height: Math.round(pointViewport.height * PX_PER_PT),
            pointWidth: pointViewport.width,
            textLayer,
          })
        }
        return pages
      } finally {
        loadingTask.destroy()
      }
    })()
    pdfPagesCache.set(id, promise)
    promise.catch(() => pdfPagesCache.delete(id))
  }
  return pdfPagesCache.get(id)
}

// Page layout, inside the viewer's shadow root (the document's styles,
// @media print included, don't reach it). pdf.js sizes the text layer with
// round(down, var(--total-scale-factor) * <width>px, var(--scale-round-x)),
// and only defines --scale-round-x/y for its own viewer.
// --total-scale-factor (displayed CSS px per PDF point) is set per page in
// pure CSS, as tan(atan2(100cqw, <page width in pt>px)): each .pdf-page is a
// size container, so its text layer follows the page width on screen and in
// the print layout alike, with no script.
const PDF_VIEWER_STYLE = `
.pdf-page {
  position: relative;
  container-type: inline-size;
  width: min(100%, var(--page-width));
  margin: 0 auto 8px;
  background: white;
  box-shadow: 0 0 4px rgba(0, 0, 0, 0.3);
  --scale-round-x: 1px;
  --scale-round-y: 1px;
}
.pdf-page:last-child { margin-bottom: 0; }
.pdf-page > img {
  display: block;
  width: 100%;
  height: auto;
}
/* Print: one PDF page per printed page, as large as fits on it (full width,
   or full height for a page taller than the sheet). The invisible text layer
   is kept, so the printed PDF has selectable, searchable text. */
@media print {
  .pdf-page {
    /* 2px short of the sheet height: rounding the image height up past it
       pushes the image to the next sheet but leaves the text layer behind. */
    width: min(100%, (100vh - 2px) * var(--page-aspect));
    margin: 0 auto;
    box-shadow: none;
    break-inside: avoid;
  }
  .pdf-page + .pdf-page { break-before: page; }
}`

// Copy only plain text, as pdf.js's viewer does: the spans are transparent,
// so pasting their HTML would paste invisible text.
function copyPlainText(e) {
  const text = document.getSelection().toString()
  if (!text) return
  e.clipboardData.setData('text/plain', text)
  e.preventDefault()
}

async function renderPdf(blob, id) {
  const [pages, sheet] = await Promise.all([
    loadPdfPages(id, blob),
    loadTextLayerSheet().catch((err) => {
      console.warn('PDF text layer disabled:', err)
      return null
    }),
  ])
  const viewer = document.createElement('div')
  viewer.className = 'pdf-viewer'
  viewer.setAttribute('role', 'document')
  viewer.setAttribute('aria-label', `PDF attachment ${id}`)
  const shadow = viewer.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = PDF_VIEWER_STYLE
  shadow.append(style)
  if (sheet) {
    shadow.adoptedStyleSheets = [sheet]
    shadow.addEventListener('copy', copyPlainText)
  }

  pages.forEach((p, i) => {
    const page = document.createElement('div')
    page.className = 'pdf-page'
    // Natural PDF page size; CSS scales it down to the available width.
    page.style.setProperty('--page-width', `${p.width}px`)
    page.style.setProperty('--page-aspect', p.width / p.height)
    page.style.setProperty(
      '--total-scale-factor',
      `tan(atan2(100cqw, ${p.pointWidth}px))`,
    )
    const img = document.createElement('img')
    img.src = p.url
    img.width = p.width
    img.height = p.height
    img.alt = `PDF attachment ${id}, page ${i + 1} of ${pages.length}`
    page.append(img)
    if (sheet && p.textLayer) {
      const layer = p.textLayer.cloneNode(true)
      // As in pdf.js's viewer, .selecting moves .endOfContent under the
      // pointer while drag-selecting.
      layer.addEventListener('mousedown', () => {
        layer.classList.add('selecting')
        document.addEventListener(
          'pointerup',
          () => layer.classList.remove('selecting'),
          {
            once: true,
          },
        )
      })
      page.append(layer)
    }
    shadow.append(page)
  })
  return viewer
}

// Styles for docx-preview's output, inside its shadow root. Selectors from the
// document don't reach in, but inherited properties do: reset the rendered
// Markdown's line-height (#diagram) so paragraphs without explicit spacing
// keep the browser default, as docx-preview expects.
// The document's @media print rules don't reach in either. Each <section> is
// one page on screen, sized from the Word page size with inline styles: in
// print, let it fill the printed page width instead, and start each one on a
// new page.
const DOCX_VIEWER_STYLE = `
:host { line-height: normal; }
@media print {
  section.docx {
    width: auto !important;
    min-height: 0 !important;
    padding: 0 !important;
    display: block;
    overflow: visible;
  }
  section.docx + section.docx { break-before: page; }
  .docx tr, .docx img { break-inside: avoid; }
}`

// Rendered inside a shadow root so the <style> tags docx-preview injects
// don't restyle the Markdown document around it.
async function renderDocx(blob) {
  const docx = await loadDocx()
  const viewer = document.createElement('div')
  viewer.className = 'docx-viewer'
  const shadow = viewer.attachShadow({ mode: 'open' })
  const styleContainer = document.createElement('div')
  const body = document.createElement('div')
  const style = document.createElement('style')
  style.textContent = DOCX_VIEWER_STYLE
  shadow.append(styleContainer, style, body)

  await docx.renderAsync(blob, body, styleContainer, {
    className: 'docx',
    inWrapper: true,
    ignoreLastRenderedPageBreak: true,
    // Drops the gray wrapper background, padding and page shadows in print.
    hideWrapperOnPrint: true,
    // SECURITY: an altChunk is raw HTML embedded in the file, which
    // docx-preview shows in an unsandboxed same-origin <iframe srcdoc>: its
    // scripts would run with this widget's full access to the Grist document.
    renderAltChunks: false,
  })
  // The file is untrusted: sanitize the rendered HTML/SVG and CSS too.
  DOMPurify.sanitize(styleContainer, DOCX_PURIFY)
  DOMPurify.sanitize(body, DOCX_PURIFY)
  sanitizeCss(styleContainer)
  sanitizeCss(body)
  sanitizeDocxLinks(shadow)

  return viewer
}

// Links inside the file are untrusted: keep in-document bookmarks and
// http(s)/mailto links (opened in a new tab), drop every other href.
function sanitizeDocxLinks(root) {
  for (const a of root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href')
    if (href.startsWith('#')) continue
    let protocol = null
    try {
      protocol = new URL(href).protocol
    } catch {}
    if (['http:', 'https:', 'mailto:'].includes(protocol)) {
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
    } else {
      a.removeAttribute('href')
    }
  }
}

const ATTACHMENT_RENDERERS = { pdf: renderPdf, docx: renderDocx }

// An embed block's content is an attachment id, optionally preceded by a
// frontmatter block of `key: value` lines between `---` fences:
//
//   ---
//   height: 400px
//   ---
//   12
//
// Only a flat subset of YAML is supported (no nesting, lists or multi-line
// values); `#` starts a comment line, and values may be quoted.
const FRONTMATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/

function parseEmbedBlock(text) {
  const match = FRONTMATTER.exec(text)
  if (!match) return { body: text, options: {} }
  const options = {}
  for (const line of (match[1] || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const pair = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(trimmed)
    if (!pair) throw new Error(`invalid frontmatter line "${trimmed}"`)
    const [, key, raw] = pair
    options[key.toLowerCase()] = raw.replace(/^(['"])(.*)\1$/, '$2').trim()
  }
  return {
    body: text.slice(match[0].length).trim(),
    options: parseEmbedOptions(options),
  }
}

// Validates the frontmatter keys. Unknown keys are errors, so a typo doesn't
// silently do nothing.
function parseEmbedOptions(raw) {
  const options = {}
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'height') {
      // A bare number means pixels; anything else must be a valid CSS height
      // (e.g. 400px, 50vh, 30em).
      const height = /^\d+(\.\d+)?$/.test(value) ? `${value}px` : value
      if (!CSS.supports('height', height))
        throw new Error(`invalid height "${value}"`)
      options.height = height
    } else {
      throw new Error(`unknown frontmatter option "${key}"`)
    }
  }
  return options
}

// Applies the frontmatter options to an embed's scrolling viewer. Print
// styles undo the height, since the whole file is printed.
function applyEmbedOptions(viewer, options) {
  if (options.height) {
    viewer.style.height = options.height
    viewer.style.maxHeight = 'none'
  }
}

// Incremented on every renderContent so that slow attachment loads from an
// outdated render don't replace blocks in the newer document.
let renderGeneration = 0

async function renderAttachmentBlocks(container, generation) {
  const errors = []
  const codeBlocks = [
    ...container.querySelectorAll('code.language-pdf, code.language-docx'),
  ]

  await Promise.all(
    codeBlocks.map(async (codeBlock) => {
      const type = codeBlock.classList.contains('language-pdf') ? 'pdf' : 'docx'
      const target = codeBlock.closest('pre') || codeBlock
      const text = codeBlock.textContent.trim()
      let label = text
      try {
        const { body, options } = parseEmbedBlock(text)
        label = body
        if (!/^\d+$/.test(body)) {
          throw new Error(`expected an attachment id, got "${body}"`)
        }
        const id = Number(body)
        const blob = await loadAttachment(id)
        if (generation !== renderGeneration) return

        const viewer = await ATTACHMENT_RENDERERS[type](blob, id)
        applyEmbedOptions(viewer, options)
        if (generation !== renderGeneration) return
        target.replaceWith(viewer)
      } catch (err) {
        if (generation !== renderGeneration) return
        target.classList.add('embed-error')
        errors.push(`${type} ${label}: ${err.message || err}`)
      }
    }),
  )

  return errors
}

async function renderContent(text) {
  const generation = ++renderGeneration
  // ALWAYS hide the error at the start of a new render attempt
  errorDiv.style.display = 'none'
  errorDiv.innerText = ''

  if (!text || text.trim() === '') {
    element.innerHTML = ''
    return
  }

  // Step 1: Convert the Markdown to HTML (```mermaid blocks become
  // <code class="language-mermaid">), then sanitize since `html: true` above
  // allows raw HTML/script through the parser.
  element.innerHTML = DOMPurify.sanitize(md.render(text))

  // Step 2: Replace each mermaid block with its rendered SVG, and each
  // ```pdf / ```docx block with its attachment viewer
  const [mermaidErrors, attachmentErrors] = await Promise.all([
    renderMermaidBlocks(element),
    renderAttachmentBlocks(element, generation),
  ])
  if (generation !== renderGeneration) return
  const errors = [...mermaidErrors, ...attachmentErrors]

  if (errors.length > 0) {
    errorDiv.innerText = errors.join('\n\n')
    errorDiv.style.display = 'block'
  }
}

// --- Input and saving ---
let renderTimer = null
editor.addEventListener('input', (e) => {
  const code = e.target.value

  // Visual render, debounced so embeds aren't rebuilt (and don't flash) per keystroke
  clearTimeout(renderTimer)
  renderTimer = setTimeout(() => renderContent(code), 300)

  // Save to Grist
  if (currentRecordId) {
    grist.selectedTable
      .update({
        id: currentRecordId,
        fields: { [currentColumn]: code },
      })
      .catch((err) => console.error('Grist write error:', err))
  }
})

// --- Grist connection ---
function getMappedColumn(mappings) {
  return (mappings && mappings[MARKDOWN_COLUMN]) || MARKDOWN_COLUMN
}

function loadRecord(record, column) {
  currentColumn = column
  currentRecordId = record.id

  if (document.activeElement !== editor) {
    const code = record[column] || ''
    editor.value = code
    clearTimeout(renderTimer)
    renderContent(code)
  }
}

grist.ready({
  // 'full' is needed for grist.docApi.getAccessToken(), used to download
  // attachments for ```pdf / ```docx embeds.
  requiredAccess: 'full',
  // Declaring the required column lets Grist link it correctly
  // (cell selection, mapping in the configuration panel).
  columns: [{ name: MARKDOWN_COLUMN, title: 'Markdown', type: 'Text' }],
})

grist.onRecord((record, mappings) => {
  if (!record) return
  loadRecord(record, getMappedColumn(mappings))
})

// If no row has been selected yet when the widget loads, show the first
// row whose Markdown column isn't empty as the default.
grist.onRecords((records, mappings) => {
  if (currentRecordId !== null || !records) return

  const column = getMappedColumn(mappings)
  const first = records.find((r) => r[column])
  if (first) loadRecord(first, column)
})
