#!/usr/bin/env node
/**
 * Scraper & downloader MediaFire (https://www.mediafire.com)
 *
 * Cara kerja:
 *   1. Metadata file diambil dari API publik MediaFire Core API 1.5
 *      (GET /api/1.5/file/get_info.php?quick_key=<key>&response_format=json)
 *      tanpa perlu API key / login: nama, ukuran, tipe, pemilik, tanggal upload,
 *      password_protected, privacy, SHA-256.
 *   2. Link download langsung diambil dengan scrape halaman file MediaFire
 *      (anchor id="downloadButton" / URL download*.mediafire.com / kNO).
 *      API resmi file/get_links.php tanpa session token hanya mengembalikan
 *      link halaman, bukan link langsung.
 *   3. File diunduh streaming dengan fetch, opsional diverifikasi SHA-256-nya.
 *
 * Standalone, tanpa dependency eksternal. Node >= 18.
 * Komentar hanya ada di header ini; badan kode tanpa komentar.
 *
 * Pemakaian sebagai module (ESM):
 *   import { scrapeMediafire, downloadFile, extractMediafireUrl } from './mediafire.js'
 *   const info = await scrapeMediafire('https://www.mediafire.com/file/<key>/<nama>/file')
 *   console.log(info.filename, info.size_text, info.direct_url)
 *   const saved = await downloadFile(info, { outDir: './downloads' })
 *   console.log(saved.path, saved.bytes, saved.hash_match)
 *
 * Pemakaian lewat CLI:
 *   node mediafire.js <url-mediafire>
 *   node mediafire.js https://www.mediafire.com/file/rutx9o67641wjm9/MediaFire_-_Getting_Started.pdf/file
 *   node mediafire.js <url> --download --out ./downloads
 *   node mediafire.js <quickkey>
 *   node mediafire.js <url> --timeout 45000
 *   node mediafire.js --help
 *
 * Opsi CLI:
 *   --download, -d   unduh file ke folder --out (default: .)
 *   --out DIR, -o   folder tujuan download
 *   --timeout MS    timeout request API/halaman (default: 30000)
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const API_BASE = 'https://www.mediafire.com/api/1.5'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const URL_RE =
  /(?:https?:\/\/)?(?:www\.)?mediafire\.com\/(?:file|download)\/[A-Za-z0-9]+[^\s]*/i
const KEY_RE = /\/(?:file|download)\/([A-Za-z0-9]+)/i

export class MediafireError extends Error {
  constructor(message, info = {}) {
    super(message)
    this.name = 'MediafireError'
    this.code = info.code || 'ERROR'
    this.httpStatus = info.httpStatus ?? null
  }
}

export function extractMediafireUrl(text) {
  if (!text) return null
  const match = String(text).match(URL_RE)
  if (!match) return null
  let url = match[0].replace(/[).,;'"]+$/, '')
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`
  return url
}

export function extractQuickkey(input) {
  if (!input) return null
  const value = String(input).trim()
  const match = value.match(KEY_RE)
  if (match) return match[1]
  if (/^[A-Za-z0-9]{8,20}$/.test(value)) return value
  return null
}

function cleanFilename(name) {
  return path.basename(String(name || '').replace(/\\/g, '/')).trim()
}

function formatSize(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n < 0) return null
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = n
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  const decimals = index === 0 ? 0 : value >= 100 ? 1 : 2
  return `${value.toFixed(decimals)} ${units[index]}`
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

async function fetchWithTimeout(url, options = {}, timeout = 30000) {
  const ms = Number(timeout) > 0 ? Number(timeout) : 30000
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(ms),
  })
}

export async function getFileInfo(quickkey, options = {}) {
  const key = extractQuickkey(quickkey) || quickkey
  if (!key) throw new MediafireError('Quickkey MediaFire tidak valid', { code: 'INVALID_KEY' })
  const apiUrl = `${API_BASE}/file/get_info.php?quick_key=${encodeURIComponent(key)}&response_format=json`
  let res
  try {
    res = await fetchWithTimeout(
      apiUrl,
      { headers: { 'User-Agent': UA, Accept: 'application/json' } },
      options.timeout
    )
  } catch (err) {
    throw new MediafireError(
      `Gagal menghubungi API MediaFire: ${err && err.message ? err.message : err}`,
      { code: err && err.name ? err.name : 'NETWORK_ERROR' }
    )
  }
  let data = null
  try {
    data = await res.json()
  } catch {
    data = null
  }
  const response = data && data.response
  const info = response && response.file_info
  if (!response || response.result !== 'Success' || !info) {
    const message =
      (response && (response.message || response.error)) ||
      (res.ok
        ? 'File tidak ditemukan atau sudah dihapus'
        : `API MediaFire HTTP ${res.status}`)
    const code = !response && !res.ok ? 'API_HTTP_ERROR' : 'NOT_FOUND'
    throw new MediafireError(String(message), {
      code,
      httpStatus: res.status,
    })
  }
  if (!res.ok) {
    throw new MediafireError(`API MediaFire HTTP ${res.status}`, {
      code: 'API_HTTP_ERROR',
      httpStatus: res.status,
    })
  }
  return info
}

function extractDirectFromPage(html) {
  const buttonMatch = html.match(/<a\b[^>]*\bid=["']downloadButton["'][^>]*>/i)
  if (buttonMatch) {
    const hrefMatch = buttonMatch[0].match(/\bhref=["']([^"']+)["']/i)
    if (hrefMatch && /^https?:\/\//i.test(decodeHtml(hrefMatch[1]))) {
      return decodeHtml(hrefMatch[1])
    }
  }
  const generic = html.match(/href=["'](https?:\/\/download\d*\.mediafire\.com\/[^"']+)["']/i)
  if (generic) return decodeHtml(generic[1])
  const kno = html.match(/kNO\s*=\s*["'](https?:\/\/[^"']+)["']/i)
  if (kno) return decodeHtml(kno[1])
  return null
}

function stripToText(fragment) {
  return decodeHtml(
    String(fragment || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function extractPageExtra(html) {
  const extra = {
    uploaded_from: null,
    uploaded_local: null,
    virus_total: null,
  }
  const uploadIndex = html.search(/This file was uploaded from/i)
  if (uploadIndex >= 0) {
    const text = stripToText(html.slice(uploadIndex, uploadIndex + 900))
    const match = /This file was uploaded from\s+(.+?)\s+on\s+(.+?)(?:\s+VirusTotal scan|\s*$)/i.exec(text)
    if (match) {
      extra.uploaded_from = match[1].trim()
      extra.uploaded_local = match[2].trim()
    }
  }
  const scanIndex = html.search(/VirusTotal scan/i)
  if (scanIndex >= 0) {
    const text = stripToText(html.slice(scanIndex, scanIndex + 1200))
    const match = /(\d+)\s*\/\s*(\d+)\s+engines? detected this file/i.exec(text)
    if (match) {
      const detected = Number(match[1])
      const total = Number(match[2])
      extra.virus_total = {
        detected,
        total,
        ratio: `${detected}/${total}`,
        clean: detected === 0,
      }
    } else if (/no threats|clean|0 detections/i.test(text)) {
      extra.virus_total = {
        detected: 0,
        total: null,
        ratio: null,
        clean: true,
      }
    }
  }
  return extra
}

export async function getDirectDownload(input, options = {}) {
  const quickkey = extractQuickkey(input)
  if (!quickkey) {
    throw new MediafireError('Link atau quickkey MediaFire tidak valid', {
      code: 'INVALID_URL',
    })
  }
  const info = options.fileInfo || (await getFileInfo(quickkey, options))
  if (String(info.password_protected || '').toLowerCase() === 'yes') {
    throw new MediafireError(
      'File ini dilindungi password; scraper ini belum mendukung file berpassword.',
      { code: 'PASSWORD_PROTECTED' }
    )
  }
  const pageUrl =
    (info.links && info.links.normal_download) ||
    `https://www.mediafire.com/file/${quickkey}/file`
  let res
  try {
    res = await fetchWithTimeout(
      pageUrl,
      {
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: 'https://www.mediafire.com/',
        },
        redirect: 'follow',
      },
      options.timeout
    )
  } catch (err) {
    throw new MediafireError(
      `Gagal mengambil halaman MediaFire: ${err && err.message ? err.message : err}`,
      { code: err && err.name ? err.name : 'NETWORK_ERROR' }
    )
  }
  if (!res.ok) {
    throw new MediafireError(`Halaman MediaFire HTTP ${res.status}`, {
      code: 'PAGE_HTTP_ERROR',
      httpStatus: res.status,
    })
  }
  const html = await res.text()
  const directUrl = extractDirectFromPage(html)
  if (!directUrl) {
    let reason = 'Link download langsung tidak ditemukan (file private/terhapus atau format halaman berubah).'
    if (/captcha|g-recaptcha|h-captcha|turnstile/i.test(html)) {
      reason = 'Halaman MediaFire meminta captcha; coba lagi nanti atau buka manual di browser.'
    } else if (/File Removed|file has been removed|violat/i.test(html)) {
      reason = 'File sudah dihapus atau melanggar aturan MediaFire.'
    }
    throw new MediafireError(reason, { code: 'DIRECT_LINK_NOT_FOUND' })
  }
  return {
    direct_url: directUrl,
    page_url: pageUrl,
    page_extra: extractPageExtra(html),
  }
}

export async function scrapeMediafire(input, options = {}) {
  const quickkey = extractQuickkey(input)
  if (!quickkey) {
    throw new MediafireError(
      'Link MediaFire tidak valid. Contoh: https://www.mediafire.com/file/<key>/<nama>/file',
      { code: 'INVALID_URL' }
    )
  }
  const fileInfo = await getFileInfo(quickkey, options)
  const direct = await getDirectDownload(input, { ...options, fileInfo })
  const sizeBytes = Number(fileInfo.size)
  const pageExtra = direct.page_extra || {}
  const asNumberOrNull = (value) => {
    if (value === undefined || value === null || value === '') return null
    const num = Number(value)
    return Number.isFinite(num) ? num : null
  }
  return {
    ok: true,
    provider: 'mediafire.com',
    url:
      (fileInfo.links && fileInfo.links.normal_download) ||
      extractMediafireUrl(input) ||
      `https://www.mediafire.com/file/${quickkey}/file`,
    quickkey: fileInfo.quickkey || quickkey,
    filename: fileInfo.filename || null,
    size: Number.isFinite(sizeBytes) ? sizeBytes : null,
    size_text: formatSize(sizeBytes),
    mimetype: fileInfo.mimetype || null,
    filetype: fileInfo.filetype || null,
    uploaded: fileInfo.created || null,
    uploaded_utc: fileInfo.created_utc || null,
    uploaded_from: pageExtra.uploaded_from || null,
    uploaded_local: pageExtra.uploaded_local || null,
    description: fileInfo.description || '',
    owner_name: fileInfo.owner_name || null,
    privacy: fileInfo.privacy || null,
    password_protected: String(fileInfo.password_protected || '').toLowerCase() === 'yes',
    ready: String(fileInfo.ready || '').toLowerCase() === 'yes',
    sha256: fileInfo.hash || null,
    flag: fileInfo.flag !== undefined ? String(fileInfo.flag) : null,
    permissions: fileInfo.permissions || null,
    revision: asNumberOrNull(fileInfo.revision),
    view_count: asNumberOrNull(fileInfo.view),
    edit_count: asNumberOrNull(fileInfo.edit),
    links: fileInfo.links || null,
    virus_total: pageExtra.virus_total || null,
    direct_url: direct.direct_url,
    page_url: direct.page_url,
    source: {
      metadata: 'mediafire-api-1.5',
      direct_link: 'mediafire-page',
    },
  }
}

function filenameFromDisposition(value) {
  if (!value) return null
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(value)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export async function downloadFile(source, options = {}) {
  const outDir = options.outDir || '.'
  let directUrl
  let filename = options.filename || null
  let expectedSha256 = options.sha256 || null
  if (typeof source === 'string') {
    directUrl = source
  } else if (source && typeof source === 'object') {
    directUrl = source.direct_url || source.url
    filename = filename || source.filename || null
    expectedSha256 = expectedSha256 || source.sha256 || null
  }
  if (!directUrl) {
    throw new MediafireError('direct_url tidak tersedia untuk download', {
      code: 'NO_DIRECT_URL',
    })
  }
  const res = await fetch(directUrl, {
    headers: {
      'User-Agent': UA,
      Accept: '*/*',
      Referer: (source && source.page_url) || 'https://www.mediafire.com/',
    },
    redirect: 'follow',
  })
  if (!res.ok) {
    throw new MediafireError(`Download gagal: HTTP ${res.status}`, {
      code: 'DOWNLOAD_HTTP_ERROR',
      httpStatus: res.status,
    })
  }
  if (!res.body) {
    throw new MediafireError('Respons download tidak memiliki body', {
      code: 'EMPTY_RESPONSE',
    })
  }
  let name = filenameFromDisposition(res.headers.get('content-disposition')) || filename
  if (!name) {
    try {
      const fromUrl = new URL(directUrl).pathname.split('/').filter(Boolean).pop()
      name = fromUrl ? decodeURIComponent(fromUrl) : 'mediafire_file'
    } catch {
      name = 'mediafire_file'
    }
  }
  name = cleanFilename(name) || 'mediafire_file'
  fs.mkdirSync(outDir, { recursive: true })
  const target = path.join(outDir, name)
  const hash = crypto.createHash('sha256')
  let bytes = 0
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length
      hash.update(chunk)
      callback(null, chunk)
    },
  })
  try {
    await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(target))
  } catch (err) {
    try { fs.unlinkSync(target) } catch {}
    throw new MediafireError(
      `Gagal menulis file: ${err && err.message ? err.message : err}`,
      { code: 'DOWNLOAD_WRITE_ERROR' }
    )
  }
  const actualSha256 = hash.digest('hex')
  const hashMatch = expectedSha256
    ? actualSha256.toLowerCase() === String(expectedSha256).toLowerCase()
    : null
  return {
    path: target,
    filename: name,
    bytes,
    size_text: formatSize(bytes),
    sha256: actualSha256,
    hash_match: hashMatch,
    url: directUrl,
  }
}

function parseCliArgs(argv) {
  const opts = {
    url: null,
    download: false,
    out: '.',
    timeout: 30000,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--download' || arg === '-d') {
      opts.download = true
    } else if (arg === '--out' || arg === '-o') {
      opts.out = argv[i + 1] || opts.out
      i += 1
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice(6)
    } else if (arg === '--timeout') {
      opts.timeout = Number(argv[i + 1]) || opts.timeout
      i += 1
    } else if (arg.startsWith('--timeout=')) {
      opts.timeout = Number(arg.slice(10)) || opts.timeout
    } else if (!opts.url) {
      opts.url = arg
    }
  }
  return opts
}

function usage() {
  return {
    usage:
      'node mediafire.js <url-mediafire|quickkey> [--download] [--out DIR] [--timeout MS]',
    example:
      'node mediafire.js https://www.mediafire.com/file/rutx9o67641wjm9/MediaFire_-_Getting_Started.pdf/file',
    options: {
      '--download, -d': 'unduh file ke folder --out',
      '--out DIR, -o': 'folder tujuan download (default: .)',
      '--timeout MS': 'timeout request API/halaman dalam ms (default: 30000)',
    },
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.help || !opts.url) {
    console.log(JSON.stringify(usage(), null, 2))
    return
  }
  const result = await scrapeMediafire(opts.url, { timeout: opts.timeout })
  if (opts.download) {
    result.downloaded = await downloadFile(result, { outDir: opts.out })
  }
  console.log(JSON.stringify(result, null, 2))
}

let invokedDirectly = false
try {
  invokedDirectly =
    Boolean(process.argv[1]) &&
    fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))
} catch {
  invokedDirectly = false
}

if (invokedDirectly) {
  main().catch((err) => {
    const info = {
      error: err && err.message ? err.message : String(err),
      code: err && err.code ? err.code : 'ERROR',
    }
    if (err && err.httpStatus) info.httpStatus = err.httpStatus
    console.error(JSON.stringify(info, null, 2))
    process.exit(1)
  })
}
