// This code is adapted from https://docs.getgrist.com/doc/qnJkZmcudBnq~cAvV7yyj2tZn4q5CD5zpgo to render markdown with Claude

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'loose',
  theme: 'default',
})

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
  viewport.appendChild(makeDownloadMenu(svg))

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
      const next = Math.max(0.1, Math.min(scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1), 5))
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

// --- Download (SVG / PNG) ---
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Returns a standalone copy of the rendered SVG (without the viewport's
// zoom/pan transform) plus its natural pixel size taken from the viewBox.
function standaloneSvg(svg) {
  const clone = svg.cloneNode(true)
  const vb = svg.viewBox.baseVal
  const width = vb && vb.width ? vb.width : svg.getBoundingClientRect().width
  const height = vb && vb.height ? vb.height : svg.getBoundingClientRect().height
  clone.style.transform = ''
  clone.style.maxWidth = ''
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('width', width)
  clone.setAttribute('height', height)
  return { source: new XMLSerializer().serializeToString(clone), width, height }
}

function downloadSvg(svg, name) {
  const { source } = standaloneSvg(svg)
  downloadBlob(new Blob([source], { type: 'image/svg+xml;charset=utf-8' }), `${name}.svg`)
}

async function downloadPng(svg, name) {
  const { source, width, height } = standaloneSvg(svg)
  const scale = 2 // render at 2x for a sharper image
  const img = new Image()
  img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(source)))
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * scale)
  canvas.height = Math.ceil(height * scale)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('PNG export failed')
  downloadBlob(blob, `${name}.png`)
}

function makeDownloadMenu(svg) {
  const menu = document.createElement('div')
  menu.className = 'mermaid-download'
  // Keep clicks from starting a pan or resetting the view.
  for (const type of ['pointerdown', 'dblclick', 'wheel']) {
    menu.addEventListener(type, (e) => e.stopPropagation(), { passive: true })
  }
  const name = 'diagram'
  for (const [label, fn] of [
    ['SVG', downloadSvg],
    ['PNG', downloadPng],
  ]) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = `⤓ ${label}`
    button.title = `Download diagram as ${label}`
    button.addEventListener('click', async () => {
      try {
        await fn(svg, name)
      } catch (err) {
        console.error('Download error:', err)
        errorDiv.innerText = `Download failed: ${err.message || err}`
        errorDiv.style.display = 'block'
      }
    })
    menu.appendChild(button)
  }
  return menu
}

// --- Markdown + Mermaid rendering engine ---
async function renderMermaidBlocks(container) {
  const errors = []
  const codeBlocks = container.querySelectorAll('code.language-mermaid')

  let i = 0
  for (const codeBlock of codeBlocks) {
    const code = codeBlock.textContent
    const uniqueId = `mermaid-${Date.now()}-${i++}`
    const target = codeBlock.closest('pre') || codeBlock

    try {
      const { svg } = await mermaid.render(uniqueId, code)
      const wrapper = document.createElement('div')
      wrapper.innerHTML = svg
      target.replaceWith(makeViewport(wrapper.firstElementChild))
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

// --- Attachment embeds (```pdf blocks) ---
// Grist's download endpoint sends Content-Disposition: attachment and the token
// expires, so files are fetched and shown from blob: URLs, never from the API URL.
const MIME_TYPES = { pdf: 'application/pdf' }

let tokenPromise = null
let tokenExpiry = 0

function getToken() {
  if (!tokenPromise || Date.now() >= tokenExpiry) {
    const promise = grist.docApi.getAccessToken({ readOnly: true }).then((info) => {
      tokenExpiry = Date.now() + info.ttlMsecs - 30_000
      return info
    })
    tokenPromise = promise
    promise.catch(() => {
      if (tokenPromise === promise) tokenPromise = null
    })
  }
  return tokenPromise
}

// Attachment content never changes for a given id: cache for the whole session
// (object URLs are intentionally never revoked).
const attachmentCache = new Map()

function loadAttachment(id, mimeType) {
  const key = `${id}:${mimeType}`
  if (!attachmentCache.has(key)) {
    const promise = (async () => {
      const { token, baseUrl } = await getToken()
      const res = await fetch(`${baseUrl}/attachments/${id}/download?auth=${token}`)
      if (!res.ok) throw new Error(`attachment ${id}: HTTP ${res.status}`)
      const blob = new Blob([await res.blob()], { type: mimeType })
      return { blob, objectUrl: URL.createObjectURL(blob) }
    })()
    attachmentCache.set(key, promise)
    promise.catch(() => attachmentCache.delete(key))
  }
  return attachmentCache.get(key)
}

function renderPdf(entry, el, id) {
  const iframe = document.createElement('iframe')
  iframe.className = 'pdf-viewer'
  iframe.title = `PDF attachment ${id}`
  iframe.src = entry.objectUrl
  el.appendChild(iframe)
}

const ATTACHMENT_RENDERERS = { pdf: renderPdf }

// Incremented on every renderContent so that slow attachment loads from an
// outdated render don't replace blocks in the newer document.
let renderGeneration = 0

async function renderAttachmentBlocks(container, generation) {
  const errors = []
  const codeBlocks = [...container.querySelectorAll('code.language-pdf')]

  await Promise.all(
    codeBlocks.map(async (codeBlock) => {
      const type = 'pdf'
      const target = codeBlock.closest('pre') || codeBlock
      const text = codeBlock.textContent.trim()
      try {
        if (!/^\d+$/.test(text)) {
          throw new Error(`expected an attachment id, got "${text}"`)
        }
        const id = Number(text)
        const entry = await loadAttachment(id, MIME_TYPES[type])
        if (generation !== renderGeneration) return

        const wrapper = document.createElement('div')
        wrapper.className = 'file-embed'
        ATTACHMENT_RENDERERS[type](entry, wrapper, id)
        target.replaceWith(wrapper)
      } catch (err) {
        if (generation !== renderGeneration) return
        target.classList.add('embed-error')
        errors.push(`${type} ${text}: ${err.message || err}`)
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

  // Step 2: Replace each mermaid block with its rendered SVG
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

  // Visual render, debounced so embedded iframes aren't recreated per keystroke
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
  // attachments for ```pdf embeds.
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
