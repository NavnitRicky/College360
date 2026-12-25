// /admin/import — bulk import of college data from official-source exports
// (AISHE / UGC / AICTE / NAAC / NIRF / Data.gov.in / manual CSV).
//
// Honest by design: most of these portals publish no public API, so this
// page imports files an admin legitimately downloaded — it never scrapes.
// The server previews every row (valid / invalid / duplicate) before
// anything is committed, and committed rows enter the mandatory-approval
// review queue as Pending review — never live profiles. A super admin
// must approve each one (or bulk-approve unflagged rows) in
// /admin?tab=review before students see it.
//
// File parsing is dependency-free: a small CSV parser, and a minimal XLSX
// reader (ZIP central directory + DecompressionStream('deflate-raw') +
// DOMParser over sharedStrings/worksheet XML).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { humanizeStatus } from '../lib/labels'
import { Link } from 'react-router-dom'
import {
  Download,
  FileSpreadsheet,
  Loader2,
  ShieldAlert,
  TriangleAlert,
  Upload,
} from 'lucide-react'
import { ApiClientError } from '../lib/api'
import {
  discoveryAdminApi,
  type DataSource,
  type DiscoveryMe,
  type ImportCommitResult,
  type ImportPreview,
  type ImportRowInput,
  type SyncLog,
} from '../lib/apiDiscoveryAdmin'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Badge } from '../components/ui/badge'

const BUILT_IN_SOURCES = ['AISHE', 'UGC', 'AICTE', 'NAAC', 'NIRF', 'Data.gov.in', 'Manual CSV']

interface TargetField {
  key: string
  label: string
  kind: 'text' | 'number' | 'boolean'
  synonyms: string[]
}

const TARGET_FIELDS: TargetField[] = [
  { key: 'name', label: 'College name *', kind: 'text', synonyms: ['name', 'college name', 'institution name', 'institute name', 'college', 'institution'] },
  { key: 'city', label: 'City *', kind: 'text', synonyms: ['city', 'town'] },
  { key: 'state', label: 'State *', kind: 'text', synonyms: ['state'] },
  { key: 'district', label: 'District', kind: 'text', synonyms: ['district'] },
  { key: 'type', label: 'Type', kind: 'text', synonyms: ['type', 'college type', 'institution type', 'management'] },
  { key: 'stream', label: 'Stream', kind: 'text', synonyms: ['stream', 'category', 'discipline'] },
  { key: 'website', label: 'Website', kind: 'text', synonyms: ['website', 'url', 'web site', 'official website'] },
  { key: 'email', label: 'Email', kind: 'text', synonyms: ['email', 'e mail', 'email id', 'contact email'] },
  { key: 'phone', label: 'Phone', kind: 'text', synonyms: ['phone', 'mobile', 'contact', 'phone number', 'telephone'] },
  { key: 'established_year', label: 'Established year', kind: 'number', synonyms: ['established year', 'year of establishment', 'estd', 'established', 'year established'] },
  { key: 'affiliation', label: 'Affiliation', kind: 'text', synonyms: ['affiliation', 'affiliated to', 'affiliating university', 'university'] },
  { key: 'naac_grade', label: 'NAAC grade', kind: 'text', synonyms: ['naac grade', 'naac', 'grade'] },
  { key: 'nirf_rank', label: 'NIRF rank', kind: 'number', synonyms: ['nirf rank', 'nirf', 'rank'] },
  { key: 'ugc_recognized', label: 'UGC recognised', kind: 'boolean', synonyms: ['ugc recognized', 'ugc recognised', 'ugc'] },
  { key: 'aicte_approved', label: 'AICTE approved', kind: 'boolean', synonyms: ['aicte approved', 'aicte'] },
]

const normalizeHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

function autoMap(headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {}
  const used = new Set<string>()
  for (const field of TARGET_FIELDS) {
    const match = headers.find(
      (h) => !used.has(h) && field.synonyms.includes(normalizeHeader(h)),
    )
    if (match) {
      mapping[field.key] = match
      used.add(match)
    } else {
      mapping[field.key] = ''
    }
  }
  return mapping
}

// --- CSV ----------------------------------------------------------------------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell)
      cell = ''
      if (row.some((c) => c.trim() !== '')) rows.push(row)
      row = []
    } else {
      cell += ch
    }
  }
  row.push(cell)
  if (row.some((c) => c.trim() !== '')) rows.push(row)
  return rows
}

// --- XLSX (minimal, dependency-free) ------------------------------------------

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress .xlsx files (no DecompressionStream). Save the sheet as CSV and import that instead.')
  }
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** Read a ZIP archive (the .xlsx container) into name -> bytes. */
async function unzip(buffer: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  // Find End Of Central Directory (scan backwards for signature 0x06054b50).
  let eocd = -1
  for (let i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65536; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd === -1) throw new Error('This file is not a valid .xlsx workbook (no ZIP directory found).')
  const entryCount = view.getUint16(eocd + 10, true)
  let offset = view.getUint32(eocd + 16, true)
  const files = new Map<string, Uint8Array>()
  const decoder = new TextDecoder()
  for (let n = 0; n < entryCount; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break
    const method = view.getUint16(offset + 10, true)
    const compressedSize = view.getUint32(offset + 20, true)
    const nameLen = view.getUint16(offset + 28, true)
    const extraLen = view.getUint16(offset + 30, true)
    const commentLen = view.getUint16(offset + 32, true)
    const localOffset = view.getUint32(offset + 42, true)
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen))
    // Local header: fixed 30 bytes + name + extra, then the data.
    const localNameLen = view.getUint16(localOffset + 26, true)
    const localExtraLen = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize)
    if (method === 0) files.set(name, compressed)
    else if (method === 8) files.set(name, await inflateRaw(compressed))
    else throw new Error(`Unsupported compression in .xlsx file (method ${method}). Save as CSV and import that instead.`)
    offset += 46 + nameLen + extraLen + commentLen
  }
  return files
}

function columnIndex(cellRef: string): number {
  const letters = cellRef.replace(/[^A-Z]/gi, '').toUpperCase()
  let idx = 0
  for (const ch of letters) idx = idx * 26 + (ch.charCodeAt(0) - 64)
  return idx - 1
}

export async function parseXlsx(buffer: ArrayBuffer): Promise<string[][]> {
  const files = await unzip(buffer)
  const decoder = new TextDecoder()
  const parser = new DOMParser()

  const sharedStrings: string[] = []
  const ssBytes = files.get('xl/sharedStrings.xml')
  if (ssBytes) {
    const doc = parser.parseFromString(decoder.decode(ssBytes), 'application/xml')
    doc.querySelectorAll('si').forEach((si) => {
      sharedStrings.push(Array.from(si.querySelectorAll('t')).map((t) => t.textContent ?? '').join(''))
    })
  }

  // Resolve the first worksheet through workbook.xml + its relationships,
  // falling back to the conventional sheet1.xml path.
  let sheetPath = 'xl/worksheets/sheet1.xml'
  const wbBytes = files.get('xl/workbook.xml')
  const relsBytes = files.get('xl/_rels/workbook.xml.rels')
  if (wbBytes && relsBytes) {
    const wb = parser.parseFromString(decoder.decode(wbBytes), 'application/xml')
    const firstSheet = wb.querySelector('sheet')
    const relId =
      firstSheet?.getAttribute('r:id') ??
      firstSheet?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')
    if (relId) {
      const rels = parser.parseFromString(decoder.decode(relsBytes), 'application/xml')
      rels.querySelectorAll('Relationship').forEach((rel) => {
        if (rel.getAttribute('Id') === relId) {
          const target = rel.getAttribute('Target') ?? ''
          sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
        }
      })
    }
  }
  const sheetBytes = files.get(sheetPath) ?? files.get('xl/worksheets/sheet1.xml')
  if (!sheetBytes) throw new Error('No worksheet found in this .xlsx file.')
  const sheet = parser.parseFromString(decoder.decode(sheetBytes), 'application/xml')

  const rows: string[][] = []
  sheet.querySelectorAll('row').forEach((rowEl) => {
    const cells: string[] = []
    rowEl.querySelectorAll('c').forEach((c) => {
      const ref = c.getAttribute('r') ?? ''
      const idx = ref ? columnIndex(ref) : cells.length
      const type = c.getAttribute('t')
      let value = ''
      if (type === 'inlineStr') {
        value = Array.from(c.querySelectorAll('t')).map((t) => t.textContent ?? '').join('')
      } else {
        const v = c.querySelector('v')?.textContent ?? ''
        if (type === 's') value = sharedStrings[Number(v)] ?? ''
        else if (type === 'b') value = v === '1' ? 'true' : 'false'
        else value = v
      }
      while (cells.length < idx) cells.push('')
      cells[idx] = value
    })
    if (cells.some((c) => c.trim() !== '')) rows.push(cells)
  })
  return rows
}

// --- Page ---------------------------------------------------------------------

function errText(e: unknown): string {
  if (e instanceof ApiClientError) {
    if (e.status === 403) return `${e.message} Bulk import is limited to super admins.`
    return e.message
  }
  return e instanceof Error ? e.message : 'Something went wrong. Please try again.'
}

function defaultAcademicYear(): string {
  const now = new Date()
  const start = now.getMonth() >= 5 ? now.getFullYear() : now.getFullYear() - 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

export function AdminBulkImportPage() {
  const { getToken } = useAuth()
  const [me, setMe] = useState<DiscoveryMe | null>(null)
  const [meError, setMeError] = useState<string | null>(null)
  const [sourceName, setSourceName] = useState('AISHE')
  const [academicYear, setAcademicYear] = useState(defaultAcademicYear)
  const [fileName, setFileName] = useState<string | null>(null)
  const [headers, setHeaders] = useState<string[]>([])
  const [records, setRecords] = useState<Array<Record<string, string>>>([])
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [commitResult, setCommitResult] = useState<ImportCommitResult | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [dataSources, setDataSources] = useState<DataSource[]>([])
  const [sourcesError, setSourcesError] = useState<unknown>(null)
  const [sourcesLoading, setSourcesLoading] = useState(true)
  const [syncLogs, setSyncLogs] = useState<SyncLog[]>([])
  const [logsError, setLogsError] = useState<unknown>(null)
  const [newSource, setNewSource] = useState({ name: '', source_type: 'AISHE', url: '', description: '' })

  const tokenOrThrow = useCallback(async (): Promise<string> => {
    const token = await getToken()
    if (!token) throw new ApiClientError('You are signed out. Sign in again to continue.', 401)
    return token
  }, [getToken])

  const loadRegistries = useCallback(async () => {
    setSourcesLoading(true)
    try {
      const token = await tokenOrThrow()
      const [sources, logs] = await Promise.allSettled([
        discoveryAdminApi.listDataSources(token),
        discoveryAdminApi.listSyncLogs(token),
      ])
      if (sources.status === 'fulfilled') {
        setDataSources(sources.value)
        setSourcesError(null)
      } else {
        setSourcesError(sources.reason)
      }
      if (logs.status === 'fulfilled') {
        setSyncLogs(logs.value)
        setLogsError(null)
      } else {
        setLogsError(logs.reason)
      }
    } catch (e) {
      setSourcesError(e)
      setLogsError(e)
    } finally {
      setSourcesLoading(false)
    }
  }, [tokenOrThrow])

  useEffect(() => {
    ;(async () => {
      try {
        const token = await tokenOrThrow()
        setMe(await discoveryAdminApi.me(token))
      } catch (e) {
        setMeError(errText(e))
      }
    })()
    void loadRegistries()
  }, [tokenOrThrow, loadRegistries])

  const sourceOptions = useMemo(() => {
    const names = new Set(BUILT_IN_SOURCES)
    for (const s of dataSources) if (s.name) names.add(s.name)
    return Array.from(names)
  }, [dataSources])

  const mappedRows = useMemo<ImportRowInput[]>(() => {
    return records.map((record) => {
      const row: ImportRowInput = {}
      for (const field of TARGET_FIELDS) {
        const header = mapping[field.key]
        if (!header) continue
        const raw = (record[header] ?? '').trim()
        if (raw === '') {
          row[field.key] = null
        } else if (field.kind === 'number') {
          const n = Number(raw.replace(/[^0-9.\-]/g, ''))
          row[field.key] = Number.isFinite(n) ? n : null
        } else if (field.kind === 'boolean') {
          row[field.key] = /^(yes|y|true|1|approved|recognised|recognized)$/i.test(raw)
        } else {
          row[field.key] = raw
        }
      }
      return row
    })
  }, [records, mapping])

  const mappingReady = Boolean(mapping.name && mapping.city && mapping.state)

  const onFile = async (file: File | null) => {
    if (!file) return
    setBusy('parse')
    setErrors([])
    setNotice(null)
    setPreview(null)
    setCommitResult(null)
    try {
      const lower = file.name.toLowerCase()
      let grid: string[][]
      if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
        grid = parseCsv(await file.text())
      } else if (lower.endsWith('.xlsx')) {
        grid = await parseXlsx(await file.arrayBuffer())
      } else if (lower.endsWith('.xls')) {
        throw new Error('Old-format .xls files are not supported. Open it in Excel/Sheets and save as .xlsx or CSV, then import again.')
      } else {
        throw new Error('Unsupported file type. Import a .csv or .xlsx export.')
      }
      if (grid.length < 2) {
        throw new Error('The file needs a header row plus at least one data row.')
      }
      const hdrs = grid[0].map((h, i) => h.trim() || `Column ${i + 1}`)
      const recs = grid.slice(1).map((cells) => {
        const rec: Record<string, string> = {}
        hdrs.forEach((h, i) => {
          rec[h] = cells[i] ?? ''
        })
        return rec
      })
      setFileName(file.name)
      setHeaders(hdrs)
      setRecords(recs)
      setMapping(autoMap(hdrs))
      setNotice(`Read ${recs.length} row${recs.length === 1 ? '' : 's'} from “${file.name}”. Check the column mapping below, then run the server preview.`)
    } catch (e) {
      setErrors([errText(e)])
      setFileName(null)
      setHeaders([])
      setRecords([])
    } finally {
      setBusy(null)
    }
  }

  const runPreview = async () => {
    setBusy('preview')
    setErrors([])
    setNotice(null)
    setCommitResult(null)
    try {
      const token = await tokenOrThrow()
      const result = await discoveryAdminApi.importPreview(token, {
        source_name: sourceName,
        academic_year: academicYear.trim(),
        rows: mappedRows,
      })
      setPreview(result)
      setNotice(
        `Preview complete: ${result.valid} valid, ${result.invalid} invalid, ${result.duplicates} duplicate(s) of ${result.total}. Nothing has been imported yet.`,
      )
    } catch (e) {
      setErrors([`Preview failed: ${errText(e)}`])
    } finally {
      setBusy(null)
    }
  }

  const validRows = useMemo(() => {
    if (!preview) return []
    const validIndexes = new Set(
      preview.rows.filter((r) => r.status === 'valid').map((r) => r.index),
    )
    // Server indexes may be 0- or 1-based; normalised rows are preferred.
    const fromNormalized = preview.rows
      .filter((r) => r.status === 'valid' && r.normalized)
      .map((r) => r.normalized as ImportRowInput)
    if (fromNormalized.length > 0) return fromNormalized
    const zeroBased = mappedRows.filter((_, i) => validIndexes.has(i))
    if (zeroBased.length > 0) return zeroBased
    return mappedRows.filter((_, i) => validIndexes.has(i + 1))
  }, [preview, mappedRows])

  const runCommit = async () => {
    if (!preview || validRows.length === 0) return
    if (
      !window.confirm(
        `Import ${validRows.length} valid row(s) from ${sourceName} (${academicYear}) into the review queue as Pending review? They will not be public until approved. Invalid and duplicate rows are excluded.`,
      )
    ) {
      return
    }
    setBusy('commit')
    setErrors([])
    setNotice(null)
    try {
      const token = await tokenOrThrow()
      const result = await discoveryAdminApi.importCommit(token, {
        source_name: sourceName,
        academic_year: academicYear.trim(),
        rows: validRows,
      })
      setCommitResult(result)
      const created =
        result.pending_review_created ??
        result.queued_for_review ??
        result.drafts_created ??
        result.created ??
        result.imported
      setNotice(
        `Import committed${created != null ? `: ${created} college(s) entered the review queue` : ''}. They are Pending review — verify and approve them in the review queue before students see them.`,
      )
      void loadRegistries()
    } catch (e) {
      setErrors([`Import failed: ${errText(e)}`])
    } finally {
      setBusy(null)
    }
  }

  const downloadTemplate = () => {
    const header = TARGET_FIELDS.map((f) => f.key).join(',')
    const blob = new Blob([`${header}\n`], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'college360-import-template.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  const addDataSource = async () => {
    if (!newSource.name.trim()) {
      setErrors(['Give the data source a name first.'])
      return
    }
    setBusy('source')
    setErrors([])
    try {
      const token = await tokenOrThrow()
      const created = await discoveryAdminApi.createDataSource(token, {
        name: newSource.name.trim(),
        source_type: newSource.source_type,
        url: newSource.url.trim() || null,
        description: newSource.description.trim() || null,
      })
      setDataSources((prev) => [...prev, created])
      setSourceName(created.name)
      setNewSource({ name: '', source_type: 'AISHE', url: '', description: '' })
      setNotice(`Data source “${created.name}” registered.`)
    } catch (e) {
      setErrors([errText(e)])
    } finally {
      setBusy(null)
    }
  }

  const toggleDataSource = async (source: DataSource) => {
    setBusy(`source-${source.id}`)
    setErrors([])
    try {
      const token = await tokenOrThrow()
      const updated = await discoveryAdminApi.updateDataSource(token, source.id, {
        is_active: !(source.is_active !== false),
      })
      setDataSources((prev) => prev.map((s) => (s.id === source.id ? { ...s, ...updated } : s)))
    } catch (e) {
      setErrors([errText(e)])
    } finally {
      setBusy(null)
    }
  }

  const previewByIndex = useMemo(() => {
    const map = new Map<number, ImportPreview['rows'][number]>()
    if (preview) {
      for (const r of preview.rows) map.set(r.index, r)
    }
    return map
  }, [preview])

  const rowStatus = (i: number) => previewByIndex.get(i) ?? previewByIndex.get(i + 1)

  return (
    <div className="container-x py-8">
      <p className="text-xs font-semibold uppercase tracking-wider text-royal">Discovery admin</p>
      <h1 className="mt-1 break-words text-2xl font-bold tracking-tight text-slate-900">Bulk import colleges</h1>
      <p className="mt-1 max-w-3xl text-sm text-slate-600">
        Import an export you legitimately downloaded from an official source. Every row is previewed
        by the server first; committed rows enter the review queue as Pending review and stay
        private until a super admin approves them — never live profiles, and never scraped data.
      </p>

      {me && !me.isSuperAdmin && (
        <div className="mt-4 flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="alert">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <p>
            Bulk import is limited to super admins. Your account can prepare a file here, but preview
            and commit will be rejected by the server. Ask a super admin to run the import.
          </p>
        </div>
      )}
      {meError && (
        <div className="mt-4 flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="alert">
          <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <p>Could not verify your admin rights ({meError}). Preview/commit may fail until the backend is reachable.</p>
        </div>
      )}
      {notice && (
        <div className="mt-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900" role="status">
          {notice}
        </div>
      )}
      {errors.length > 0 && (
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900" role="alert">
          <ul className="list-inside list-disc space-y-0.5 break-words">
            {errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      <Card className="mt-6">
        <CardHeader
          title="1 · Source and file"
          subtitle="AISHE, UGC, AICTE, NAAC, NIRF and Data.gov.in publish datasets/exports — most have no public API, so download the authorised export yourself and upload it here."
          action={
            <Button variant="outline" size="sm" className="w-full sm:w-auto" onClick={downloadTemplate}>
              <Download className="h-4 w-4" aria-hidden /> Template CSV
            </Button>
          }
        />
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="label" htmlFor="import-source">Source</label>
              <Select id="import-source" value={sourceName} onChange={(e) => setSourceName(e.target.value)}>
                {sourceOptions.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </Select>
            </div>
            <div>
              <label className="label" htmlFor="import-year">Academic year</label>
              <Input id="import-year" value={academicYear} onChange={(e) => setAcademicYear(e.target.value)} placeholder="2026-27" />
            </div>
            <div>
              <label className="label" htmlFor="import-file">CSV or Excel (.xlsx) file</label>
              <Input
                id="import-file"
                type="file"
                accept=".csv,.txt,.xlsx"
                disabled={busy !== null}
                onChange={(e) => { void onFile(e.target.files?.[0] ?? null); e.target.value = '' }}
              />
              {fileName && (
                <p className="mt-1 flex min-w-0 items-center gap-1 break-all text-xs text-muted">
                  <FileSpreadsheet className="h-3.5 w-3.5 shrink-0" aria-hidden /> {fileName} — {records.length} data rows
                </p>
              )}
              {busy === 'parse' && (
                <p className="mt-1 flex items-center gap-1 text-xs text-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Reading file…
                </p>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {records.length > 0 && (
        <Card className="mt-6">
          <CardHeader
            title="2 · Column mapping"
            subtitle="Headers were matched automatically where possible. Name, city and state must be mapped before preview."
          />
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {TARGET_FIELDS.map((field) => (
                <div key={field.key}>
                  <label className="label" htmlFor={`map-${field.key}`}>{field.label}</label>
                  <Select
                    id={`map-${field.key}`}
                    value={mapping[field.key] ?? ''}
                    onChange={(e) => {
                      setMapping((m) => ({ ...m, [field.key]: e.target.value }))
                      setPreview(null)
                      setCommitResult(null)
                    }}
                  >
                    <option value="">— not in file —</option>
                    {headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </Select>
                </div>
              ))}
            </div>
            {!mappingReady && (
              <p className="mt-3 text-sm text-amber-800">
                Map college name, city and state to continue — rows without them cannot be imported.
              </p>
            )}

            <div className="mt-5 overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-muted">
                    <th className="px-3 py-2 font-medium">#</th>
                    {TARGET_FIELDS.filter((f) => mapping[f.key]).map((f) => (
                      <th key={f.key} className="px-3 py-2 font-medium">{f.label.replace(' *', '')}</th>
                    ))}
                    {preview && <th className="px-3 py-2 font-medium">Server check</th>}
                  </tr>
                </thead>
                <tbody>
                  {mappedRows.slice(0, 100).map((row, i) => {
                    const check = preview ? rowStatus(i) : undefined
                    const tone =
                      check?.status === 'valid'
                        ? 'bg-green-50'
                        : check?.status === 'duplicate'
                          ? 'bg-amber-50'
                          : check
                            ? 'bg-red-50'
                            : ''
                    return (
                      <tr key={i} className={`border-b border-slate-50 align-top ${tone}`}>
                        <td className="px-3 py-2 text-muted">{i + 1}</td>
                        {TARGET_FIELDS.filter((f) => mapping[f.key]).map((f) => (
                          <td key={f.key} className="max-w-[220px] truncate px-3 py-2 text-ink" title={String(row[f.key] ?? '')}>
                            {row[f.key] == null ? '—' : String(row[f.key])}
                          </td>
                        ))}
                        {preview && (
                          <td className="px-3 py-2">
                            {check ? (
                              <>
                                <Badge tone={check.status === 'valid' ? 'green' : check.status === 'duplicate' ? 'amber' : 'red'}>
                                  {humanizeStatus(check.status)}
                                </Badge>
                                {check.errors && check.errors.length > 0 && (
                                  <span className="mt-1 block text-xs text-red-800">{check.errors.join('; ')}</span>
                                )}
                              </>
                            ) : (
                              <span className="text-xs text-muted">not checked</span>
                            )}
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {mappedRows.length > 100 && (
              <p className="mt-2 text-xs text-muted">Showing the first 100 of {mappedRows.length} rows. All rows are sent for preview.</p>
            )}

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Button className="w-full sm:w-auto" onClick={runPreview} disabled={busy !== null || !mappingReady || !academicYear.trim()}>
                {busy === 'preview' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Upload className="h-4 w-4" aria-hidden />}
                Preview on server
              </Button>
              {preview && (
                <>
                  <span className="basis-full text-sm text-slate-600 sm:basis-auto">
                    {preview.valid} valid · {preview.invalid} invalid · {preview.duplicates} duplicate(s)
                  </span>
                  <Button
                    variant="secondary"
                    className="w-full sm:w-auto"
                    onClick={runCommit}
                    disabled={busy !== null || validRows.length === 0 || commitResult !== null}
                  >
                    {busy === 'commit' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                    Import {validRows.length} valid row{validRows.length === 1 ? '' : 's'} for review
                  </Button>
                </>
              )}
            </div>
            {commitResult && (
              <div className="mt-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900" role="status">
                <p className="font-semibold">Import finished.</p>
                <p className="mt-1">
                  {[
                    // One created-count only: the backend reports the
                    // same number as pending_review_created / created /
                    // imported, so showing all three would triple-count.
                    (() => {
                      const queued =
                        commitResult.pending_review_created ??
                        commitResult.queued_for_review ??
                        commitResult.drafts_created
                      if (queued != null) return `${queued} college(s) queued for review`
                      const createdCount = commitResult.created ?? commitResult.imported
                      return createdCount != null && `${createdCount} created`
                    })(),
                    commitResult.duplicates != null && `${commitResult.duplicates} duplicate(s) skipped`,
                    commitResult.invalid != null && `${commitResult.invalid} invalid`,
                    commitResult.skipped != null && `${commitResult.skipped} skipped`,
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'The server confirmed the import (no counts returned).'}
                </p>
                <p className="mt-1">
                  Imported colleges are Pending review and not public yet. Verify and approve them
                  (individually, or bulk-approve unflagged rows) in the{' '}
                  <Link to="/admin?tab=review" className="font-medium text-royal hover:underline">
                    review queue
                  </Link>
                  .
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Official-data sources"
            subtitle="Registry of sources you import from, with last sync. Most portals offer downloads, not APIs — import authorised exports only; never scrape a portal."
          />
          <CardContent>
            {sourcesLoading ? (
              <LoadingSkeleton lines={3} />
            ) : sourcesError ? (
              <ErrorState error={sourcesError} title="Could not load data sources" onRetry={() => void loadRegistries()} />
            ) : dataSources.length === 0 ? (
              <EmptyState
                title="No data sources registered"
                description="Register the sources you import from (AISHE, UGC, …) so sync history is traceable."
              />
            ) : (
              <ul className="divide-y divide-slate-100">
                {dataSources.map((s) => {
                  const lastSync = s.last_synced_at ?? s.last_sync_at
                  const active = s.is_active !== false
                  return (
                    <li key={s.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                      <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                        <p className="break-words text-sm font-semibold text-ink">
                          {s.name}
                          {s.source_type && <span className="ml-2 text-xs font-medium text-muted">{s.source_type}</span>}
                          {!active && <Badge tone="amber" className="ml-2">inactive</Badge>}
                        </p>
                        {s.description && <p className="mt-0.5 text-sm text-slate-600">{s.description}</p>}
                        <p className="mt-0.5 text-xs text-muted">
                          {lastSync ? `Last synced ${new Date(lastSync).toLocaleString()}` : 'Never synced yet'}
                          {s.url && (
                            <>
                              {' · '}
                              <a href={s.url} target="_blank" rel="noreferrer" className="font-medium text-royal hover:underline">
                                source portal
                              </a>
                            </>
                          )}
                        </p>
                      </div>
                      <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                        <Button variant="outline" size="sm" className="flex-1 sm:flex-none" onClick={() => setSourceName(s.name)}>
                          Use for import
                        </Button>
                        <Button variant="ghost" size="sm" className="flex-1 sm:flex-none" disabled={busy !== null} onClick={() => toggleDataSource(s)}>
                          {active ? 'Deactivate' : 'Activate'}
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}

            <div className="mt-5 space-y-3 rounded-2xl border border-slate-200 p-4">
              <h3 className="text-sm font-semibold text-ink">Register a source</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="src-name">Name</label>
                  <Input id="src-name" value={newSource.name} onChange={(e) => setNewSource((n) => ({ ...n, name: e.target.value }))} placeholder="AISHE 2026-27 export" />
                </div>
                <div>
                  <label className="label" htmlFor="src-type">Type</label>
                  <Select id="src-type" value={newSource.source_type} onChange={(e) => setNewSource((n) => ({ ...n, source_type: e.target.value }))}>
                    {BUILT_IN_SOURCES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </Select>
                </div>
                <div className="sm:col-span-2">
                  <label className="label" htmlFor="src-url">Portal / dataset URL</label>
                  <Input id="src-url" type="url" value={newSource.url} onChange={(e) => setNewSource((n) => ({ ...n, url: e.target.value }))} placeholder="https://…" />
                </div>
                <div className="sm:col-span-2">
                  <label className="label" htmlFor="src-desc">Notes</label>
                  <Textarea rows={2} id="src-desc" value={newSource.description} onChange={(e) => setNewSource((n) => ({ ...n, description: e.target.value }))} placeholder="How the export is obtained, licence/terms, refresh cadence…" />
                </div>
              </div>
              <Button variant="secondary" size="sm" className="w-full sm:w-auto" disabled={busy !== null} onClick={addDataSource}>
                {busy === 'source' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                Register source
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader title="Sync history" subtitle="Every committed import, newest first." />
          <CardContent>
            {sourcesLoading ? (
              <LoadingSkeleton lines={3} />
            ) : logsError ? (
              <ErrorState error={logsError} title="Could not load sync history" onRetry={() => void loadRegistries()} />
            ) : syncLogs.length === 0 ? (
              <EmptyState title="No imports yet" description="Committed imports will appear here with their counts." />
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full min-w-[480px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-muted">
                      <th className="px-3 py-2 font-medium">When</th>
                      <th className="px-3 py-2 font-medium">Source</th>
                      <th className="px-3 py-2 font-medium">Year</th>
                      <th className="px-3 py-2 font-medium">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {syncLogs.map((log) => (
                      <tr key={log.id} className="border-b border-slate-50 align-top">
                        <td className="px-3 py-2 text-muted">
                          {log.created_at ? new Date(log.created_at).toLocaleString() : '—'}
                        </td>
                        <td className="px-3 py-2 font-medium text-ink">{log.source_name ?? '—'}</td>
                        <td className="px-3 py-2 text-ink">{log.academic_year ?? '—'}</td>
                        <td className="px-3 py-2 text-ink">
                          {log.status && (
                            <Badge tone={/fail|error/i.test(log.status) ? 'red' : 'green'} className="mr-2">
                              {log.status}
                            </Badge>
                          )}
                          {[
                            log.total != null && `${log.total} rows`,
                            log.created != null && `${log.created} created`,
                            log.duplicates != null && `${log.duplicates} duplicates`,
                            log.invalid != null && `${log.invalid} invalid`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                          {log.message && <span className="mt-0.5 block text-xs text-muted">{log.message}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <p className="mt-6 text-sm">
        <Link to="/admin" className="font-medium text-royal hover:underline">← Back to super admin</Link>
        {' · '}
        <Link to="/admin/colleges/new" className="font-medium text-royal hover:underline">Add one college manually</Link>
      </p>
    </div>
  )
}
