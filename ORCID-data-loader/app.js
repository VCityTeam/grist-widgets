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

// Output columns, both optional: JSON stored as text.
// ORCID's /record response, without its work summaries if WorksJson is mapped
const RecordJson = 'RecordJson'
const WorksJson = 'WorksJson' // list of full works, one per publication

// What the panel shows of the selected row, read from its stored RecordJson, in
// which any part can be null.
const SUMMARY_FIELDS = [
  ['Given Names', (r) => r.person?.name?.['given-names']?.value],
  ['Family Name', (r) => r.person?.name?.['family-name']?.value],
  ['Emails', (r) => join(r.person?.emails?.email, (e) => e.email)],
  [
    'Current Institutions',
    (r) => join(currentEmployments(r), (e) => e.organization?.name),
  ],
  ['Keywords', (r) => join(r.person?.keywords?.keyword, (k) => k.content)],
  ['Biography', (r) => r.person?.biography?.content],
  [
    'ORCID Last Modified',
    (r) => {
      const ms = r.history?.['last-modified-date']?.value
      return ms ? new Date(ms).toLocaleString() : null
    },
  ],
]

const el = {
  apiKey: document.getElementById('api-key'),
  orcid: document.getElementById('orcid'),
  fetchRow: document.getElementById('fetch-row'),
  fetchChecked: document.getElementById('fetch-checked'),
  fields: document.querySelector('#fields tbody'),
  worksCount: document.getElementById('works-count'),
  works: document.getElementById('works'),
  log: document.getElementById('log'),
}

let selectedRecord = null
let records = []
let mappings = null
let writeAccess = false
let busy = false

// --- ORCID API ---------------------------------------------------------------

// Joins the distinct, non-empty values of a list ("a; b"), or returns null.
function join(items, getValue) {
  const values = (items || []).map(getValue).filter(Boolean)
  return [...new Set(values)].join('; ') || null
}

function currentEmployments(record) {
  const groups =
    record['activities-summary']?.employments?.['affiliation-group'] || []
  return groups
    .map((group) => group.summaries?.[0]?.['employment-summary'])
    .filter((employment) => employment && !employment['end-date'])
}

// One group per publication, holding one or more versions of it.
function workGroups(record) {
  return record['activities-summary']?.works?.group || []
}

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

// Returns the full works (abstract, citation, contributors...) of a record,
// which itself only has summaries. For a publication with several versions,
// keeps the first, which is the researcher's preferred one.
async function fetchWorks(orcid, record) {
  const putCodes = workGroups(record).map(
    (group) => group['work-summary'][0]['put-code'],
  )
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

// Fetches each researcher in turn and writes the JSON to their row, once all of
// it is there. A failed row is logged and keeps its current data.
async function updateRecords(rows) {
  if (busy) {
    return
  }
  if (!mappings?.[RecordJson] && !mappings?.[WorksJson]) {
    log('✗ No output column is mapped: map at least one in the widget options')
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
      const record = await fetchJson(`${orcid}/record`)
      const update = {}
      if (mappings[WorksJson]) {
        const works = await fetchWorks(orcid, record)
        update[mappings[WorksJson]] = JSON.stringify(works)
        // The summaries would duplicate the works, and are most of the size.
        delete record['activities-summary']?.works
      }
      if (mappings[RecordJson]) {
        update[mappings[RecordJson]] = JSON.stringify(record)
      }
      await grist.selectedTable.update({ id: row.id, fields: update })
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

// Lists the works of a stored WorksJson, newest first.
function showWorks(json) {
  const parsed = parseJson(json)
  const works = Array.isArray(parsed) ? parsed : []
  const year = (work) => work['publication-date']?.year?.value || ''
  works.sort((a, b) => year(b).localeCompare(year(a)))

  el.worksCount.textContent = works.length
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
  const record = parseJson(row?.[RecordJson])
  el.fields.replaceChildren(
    ...SUMMARY_FIELDS.map(([title, get]) => {
      const tr = document.createElement('tr')
      const th = document.createElement('th')
      const td = document.createElement('td')
      th.textContent = title
      td.textContent = (record && get(record)) ?? '—'
      tr.append(th, td)
      return tr
    }),
  )
  showWorks(row?.[WorksJson])
  updateButtons()
}

el.fetchRow.addEventListener('click', () => updateRecords([selectedRecord]))
el.fetchChecked.addEventListener('click', () => updateRecords(checkedRecords()))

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
    { name: RecordJson, title: 'Record (JSON)', type: 'Text', optional: true },
    { name: WorksJson, title: 'Works (JSON)', type: 'Text', optional: true },
  ],
})

showRecord(null)
