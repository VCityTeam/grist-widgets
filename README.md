# Grist Widgets

[![GitHub Pages](https://github.com/VCityTeam/grist-widgets/actions/workflows/static.yml/badge.svg)](https://github.com/VCityTeam/grist-widgets/actions/workflows/static.yml)
[![CodeQL Advanced](https://github.com/VCityTeam/grist-widgets/actions/workflows/codeql.yml/badge.svg)](https://github.com/VCityTeam/grist-widgets/actions/workflows/codeql.yml)

There are many [custom Grist widgets](https://support.getgrist.com/widget-custom/) without licenses or from unreliable sources. This repo exists purely to provide stable, FOSS, widgets for use within VCity and PEPR-VDBI projects.

## Widgets

1. [Markdown+Mermaid](/markdown-mermaid) : A simple visualizer widget for [Markdown](https://www.markdownguide.org/) with support for [Mermaid](https://mermaid.ai/), [footnotes](https://github.com/markdown-it/markdown-it-footnote), [alerts](https://mdit-plugins.github.io/alert.html), and inline viewers for PDF and Word (`.docx`) files stored as attachments in the document (see [Embedding PDF and Word attachments](#embedding-pdf-and-word-attachments-markdownmermaid)). Requires full document access
   - Widget URL to use in Grist: `https://vcityteam.github.io/grist-widgets/markdown-mermaid`
2. [Geocoding Map](/geocoding-map) : Geocodes an address column using [Nominatim](https://nominatim.org/) (writing back latitude, longitude, OSM type, OSM ID, administration level, address rank, and the matched feature's boundary as GeoJSON) and visualizes the results on a [Leaflet](https://leafletjs.com/) map, either as points or as arbitrary GeoJSON geometry, unlike [gristlabs/grist-widget's map widget](https://github.com/gristlabs/grist-widget/tree/master/map) which only supports points and doesn't geocode
   - Widget URL to use in Grist: `https://vcityteam.github.io/grist-widgets/geocoding-map`
3. [Circle Packing](/circle-packing) : Visualizes a table as a zoomable [d3 circle-packing](https://d3js.org/d3-hierarchy/pack) chart, sizing each leaf circle by a numeric Value column and nesting records into group circles via an optional slash-separated Group path column; click a group to zoom in, click a leaf to select its record in Grist (and vice versa), and click the background to zoom back out. An optional "Limit per group" setting caps how many leaf circles are shown within each group, keeping only the largest by Value
   - Widget URL to use in Grist: `https://vcityteam.github.io/grist-widgets/circle-packing`
4. [Print Labels (HTML)](/print-labels-html) : A fork of [gristlabs/grist-widget's print labels widget](https://github.com/gristlabs/grist-widget/tree/master/printlabels) that renders each label's source column as sanitized HTML ([DOMPurify](https://github.com/cure53/DOMPurify)) instead of escaped plain text, so labels can use rich formatting, images, and line breaks; supports the same sheet templates, optional per-record repeat count, and initial-blanks option as the original
   - Widget URL to use in Grist: `https://vcityteam.github.io/grist-widgets/print-labels-html`
5. [Codes SIRET](/codes-siret) : Looks up a company name, SIREN, or SIRET column using the French [Recherche d'entreprises API](https://recherche-entreprises.api.gouv.fr/) and writes back the matched company's SIREN, SIRET, head office status, full name, legal category, main activity (NAF), address, postal code, commune, region, and coordinates; works like the Geocoding Map widget, with a per-record lookup button and optional automatic lookup of checked records
   - Widget URL to use in Grist: `https://vcityteam.github.io/grist-widgets/codes-siret`
6. [API Enseignement Sup (RNSR)](/api-enseignement-sup) : Looks up a French public research structure by its RNSR number (_numéro national de structure_), acronym, or full name (exact, case-insensitive match) in the [Ministry of Higher Education and Research's open data](https://data.enseignementsup-recherche.gouv.fr/explore/dataset/fr-esr-structures-recherche-publiques-actives/) and writes back the structure's RNSR number, name, acronym, creation year, type, labels (e.g. UMR numbers), website, address, heads, supervising bodies (names, acronyms, SIRETs, UAIs), scientific domains, ERC panel, and parent/child structures; works like the Codes SIRET widget, with a per-record lookup button and optional automatic lookup of checked records
   - Widget URL to use in Grist: `https://vcityteam.github.io/grist-widgets/api-enseignement-sup`
7. [Schema ER Diagram](/schema-er-diagram) : Reads the document's table schema (column IDs, headers, and types) and renders it as a [Mermaid](https://mermaid.js.org/) `erDiagram`, for the linked table, any single table, or all tables at once; formula columns are flagged, and the generated Mermaid source can be shown and copied for use in documentation. Requires full document access. Keys and relationships are not drawn yet
   - Widget URL to use in Grist: `https://vcityteam.github.io/grist-widgets/schema-er-diagram`
8. [ORCID Data Loader](/ORCID-data-loader) : Fetches researchers' publications from the [ORCID API](https://info.orcid.org/documentation/features/public-api/) for a column of ORCID iDs and stores the list of their works, with full details, as JSON text in a column; fetches the selected row, or every row checked in an optional boolean column. The selected row's works can be exported as a BibTeX file, using the citations ORCID has for them. An API key is optional, and never saved. Requires full document access
   - Widget URL to use in Grist: `https://vcityteam.github.io/grist-widgets/ORCID-data-loader`

## Embedding PDF and Word attachments (Markdown+Mermaid)

The Markdown+Mermaid widget can show a PDF or Word (`.docx`) file inline, as long as the file is an attachment in the same Grist document:

1. Upload the file to an [Attachments column](https://support.getgrist.com/col-types/#attachments) in any table.
2. Find its attachment id: add a formula column next to it, e.g. `$Files.id` (replace `Files` with your attachments column's id). It lists the id of each file in the cell.
3. In the Markdown cell, write a fenced code block whose language is `pdf` or `docx` and whose only content is that id:

   ````markdown
   ```pdf
   12
   ```

   ```docx
   13
   ```
   ````

Each block is replaced by a viewer of the file with a "⤓ Download" button; PDF text can be selected and searched with Ctrl+F. Both print in full with the rest of the document. Anything other than a single id (a URL, a file name…) is shown as an error.

A block can start with an optional frontmatter section, between `---` lines, to customize its viewer. Currently the only option is `height`, the viewer's height on screen (any CSS height such as `400px`, `50vh` or `30em`; a bare number means pixels; the default is up to 80% of the window height). It doesn't affect printing, where the whole file is always printed:

````markdown
```pdf
---
height: 600px
---
12
```
````

An unknown option or an invalid height is shown as an error. The widget asks for full document access, which Grist needs to let it download attachments.
