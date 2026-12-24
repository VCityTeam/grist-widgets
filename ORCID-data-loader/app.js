/* global grist */
'use strict'

const API_URL = 'https://pub.orcid.org/v3.0'
// ORCID allows 12 requests/second; this keeps us under 5.
const REQUEST_DELAY_MS = 200
const REQUEST_TIMEOUT_MS = 30000
// ORCID's limit on the number of works per request.
const WORKS_PER_REQUEST = 100

// Input columns.
const Orcid = 'Orcid'
const Fetch = 'Fetch'

// Output column: a JSON list of full works, one per publication, stored as text.
const WorksJson = 'WorksJson'

const el = {
  apiKey: document.getElementById('api-key'),
  orcid: document.getElementById('orcid'),
  fetchRow: document.getElementById('fetch-row'),
  fetchChecked: document.getElementById('fetch-checked'),
  worksCount: document.getElementById('works-count'),
  works: document.getElementById('works'),
  exportBibtex: document.getElementById('export-bibtex'),
  log: document.getElementById('log'),
}

let selectedRecord = null
// The selected row's BibTeX entries, ready to export.
let bibtexEntries = []
let records = []
let mappings = null
let writeAccess = false
let busy = false

// --- ORCID API ---------------------------------------------------------------

// Accepts a bare ORCID iD or its https://orcid.org/ URL; returns null if invalid.
function parseOrcid(value) {
  const match = String(value ?? '')
    .trim()
    .match(/^(?:https?:\/\/orcid\.org\/)?(\d{4}-\d{4}-\d{4}-\d{3}[\dX])\/?$/i)
  return match ? match[1].toUpperCase() : null
}

// SECURITY: with a key, neither the URL nor the response body may be logged or
// put in an error message: the URL contains the key, and ORCID's "invalid
// token" response repeats it.
async function fetchJson(path) {
  // Throttle: requests are sequential, so this spaces all of them.
  await new Promise((resolve) => setTimeout(resolve, REQUEST_DELAY_MS))

  const url = new URL(`${API_URL}/${path}`)
  const apiKey = el.apiKey.value.trim()
  if (apiKey) {
    // Not an Authorization header: ORCID's CORS policy makes browsers block it.
    url.searchParams.set('access_token', apiKey)
  }

  let response
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    throw new Error('network error or timeout')
  }
  if (response.ok) {
    return response.json()
  }

  const reasons = {
    401: 'API key rejected',
    404: 'ORCID not found',
    409: 'record locked or deactivated',
    429: 'too many requests, try again later',
    503: 'too many requests or service unavailable, try again later',
  }
  const error = new Error(
    `HTTP ${response.status} (${reasons[response.status] || 'request failed'})`,
  )
  // These would fail for every other row too.
  error.stopBatch = [401, 403, 429, 503].includes(response.status)
  throw error
}

// Returns the full works (abstract, citation, contributors...) of a researcher:
// /works only has summaries, grouped by publication. For a publication with
// several versions, keeps the first, which is the researcher's preferred one.
async function fetchWorks(orcid) {
  const { group: groups } = await fetchJson(`${orcid}/works`)
  const putCodes = groups.map((group) => group['work-summary'][0]['put-code'])
  const works = []
  for (let i = 0; i < putCodes.length; i += WORKS_PER_REQUEST) {
    const batch = putCodes.slice(i, i + WORKS_PER_REQUEST)
    const { bulk } = await fetchJson(`${orcid}/works/${batch.join(',')}`)
    // A work that ORCID can't return is an {error} instead of a {work}.
    works.push(...bulk.map((item) => item.work).filter(Boolean))
  }
  if (works.length < putCodes.length) {
    log(`! ${orcid}: ${putCodes.length - works.length} works not returned by ORCID`)
  }
  return works
}

// --- Fetching and updating rows ----------------------------------------------

// Fetches each researcher's works in turn and writes them to their row, once all
// are there. A failed row is logged and keeps its current data.
async function updateRecords(rows) {
  if (busy) {
    return
  }
  busy = true
  updateButtons()
  let updated = 0
  for (const row of rows) {
    const orcid = parseOrcid(row[Orcid])
    if (!orcid) {
      log(`✗ row ${row.id}: missing or invalid ORCID`)
      continue
    }
    try {
      const works = await fetchWorks(orcid)
      await grist.selectedTable.update({
        id: row.id,
        fields: { [mappings[WorksJson]]: JSON.stringify(works) },
      })
      updated++
      log(`✓ ${orcid}: row ${row.id} updated`)
    } catch (e) {
      log(`✗ ${orcid}: ${e.message}`)
      if (e.stopBatch) {
        break
      }
    }
  }
  if (rows.length > 1) {
    log(`Done: ${updated} of ${rows.length} rows updated`)
  }
  busy = false
  updateButtons()
}

// --- Interface ---------------------------------------------------------------

function log(message) {
  const line = document.createElement('div')
  line.textContent = `[${new Date().toLocaleTimeString()}] ${message}`
  el.log.prepend(line)
  while (el.log.childElementCount > 200) {
    el.log.lastChild.remove()
  }
}

function checkedRecords() {
  return records.filter((record) => record[Fetch])
}

function updateButtons() {
  const checked = checkedRecords().length
  el.fetchRow.disabled = busy || !writeAccess || !selectedRecord
  el.fetchChecked.disabled = busy || !writeAccess || checked === 0
  el.fetchChecked.textContent = `Fetch checked rows (${checked})`
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// A work's link: its URL, or else its DOI. Null if it has neither, or if the
// URL isn't http(s): it's untrusted, and could be a javascript: one.
function workLink(work) {
  if (work.url?.value) {
    return /^https?:\/\//i.test(work.url.value) ? work.url.value : null
  }
  const doi = work['external-ids']?.['external-id']?.find(
    (id) =>
      id['external-id-type'] === 'doi' &&
      id['external-id-relationship'] === 'self',
  )
  const value = doi?.['external-id-normalized']?.value
  return value
    ? `https://doi.org/${encodeURIComponent(value).replaceAll('%2F', '/')}`
    : null
}

// The BibTeX citations that ORCID has for these works. A work's citation is
// optional, and can be in another format (RIS, formatted text...). Keys are
// often repeated ("Smith_2020"), which BibTeX rejects, so repeats get a suffix.
function bibtexCitations(works) {
  const keys = new Set()
  return works
    .filter((work) => work.citation?.['citation-type'] === 'bibtex')
    .map((work) => String(work.citation['citation-value'] ?? '').trim())
    .filter(Boolean)
    .map((entry) =>
      entry.replace(
        /^(@\w+\s*\{\s*)([^\s,={}]+)(?=\s*,)/,
        (match, start, key) => {
          let unique = key
          // Keys are case-insensitive.
          for (let n = 2; keys.has(unique.toLowerCase()); n++) {
            unique = `${key}_${n}`
          }
          keys.add(unique.toLowerCase())
          return start + unique
        },
      ),
    )
}

// Downloads the selected row's BibTeX entries as a .bib file.
function exportBibtex() {
  const blob = new Blob([`${bibtexEntries.join('\n\n')}\n`], {
    type: 'application/x-bibtex',
  })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `${parseOrcid(selectedRecord?.[Orcid]) || 'works'}.bib`
  link.click()
  // Not revoked at once, which can cancel the download.
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  const skipped = Number(el.worksCount.textContent) - bibtexEntries.length
  log(
    `Exported ${bibtexEntries.length} BibTeX entries` +
      (skipped ? `, ${skipped} works without one left out` : ''),
  )
}

// Lists the works of a stored WorksJson, newest first.
function showWorks(json) {
  const parsed = parseJson(json)
  const works = Array.isArray(parsed) ? parsed : []
  const year = (work) => work['publication-date']?.year?.value || ''
  works.sort((a, b) => year(b).localeCompare(year(a)))

  el.worksCount.textContent = works.length
  bibtexEntries = bibtexCitations(works)
  el.exportBibtex.disabled = bibtexEntries.length === 0
  el.exportBibtex.textContent = `Export as BibTeX (${bibtexEntries.length})`
  el.works.replaceChildren(
    ...works.map((work) => {
      const li = document.createElement('li')
      const link = workLink(work)
      const title = document.createElement(link ? 'a' : 'span')
      title.textContent = work.title?.title?.value || 'Untitled'
      if (link) {
        title.href = link
        title.target = '_blank'
        title.rel = 'noopener noreferrer'
      }
      const details = document.createElement('div')
      details.className = 'hint'
      details.textContent = [
        year(work),
        work.type?.replaceAll('-', ' '),
        work['journal-title']?.value,
      ]
        .filter(Boolean)
        .join(' · ')
      li.append(title, details)
      return li
    }),
  )
}

function showRecord(row) {
  selectedRecord = row
  el.orcid.textContent = row?.[Orcid] || '—'
  showWorks(row?.[WorksJson])
  updateButtons()
}

el.fetchRow.addEventListener('click', () => updateRecords([selectedRecord]))
el.fetchChecked.addEventListener('click', () => updateRecords(checkedRecords()))
el.exportBibtex.addEventListener('click', exportBibtex)

// --- Grist -------------------------------------------------------------------

grist.onRecord((record, newMappings) => {
  mappings = newMappings
  showRecord(record && grist.mapColumnNames(record))
})

grist.onNewRecord(() => showRecord(null))

grist.onRecords((data, newMappings) => {
  mappings = newMappings
  records = grist.mapColumnNames(data) || []
  updateButtons()
})

grist.onOptions((options, interaction) => {
  writeAccess = interaction.accessLevel === 'full'
  updateButtons()
})

grist.ready({
  requiredAccess: 'full',
  columns: [
    { name: Orcid, title: 'ORCID', type: 'Text' },
    { name: Fetch, title: 'Fetch', type: 'Bool', optional: true },
    { name: WorksJson, title: 'Works (JSON)', type: 'Text' },
  ],
})

showRecord(null)
