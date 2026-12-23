# Scraper & Downloader MediaFire

Klien/scraper tidak resmi untuk **[MediaFire](https://www.mediafire.com)** — mengambil metadata file, link download langsung, dan mengunduh file dari link publik `/file/<quickkey>/...`.

- Standalone, **tanpa dependency eksternal** (cukup Node.js 18+; memakai `fetch`, `fs`, `crypto`, `stream`)
- Format ESM (`import`/`export`)
- Output CLI berupa JSON
- Download streaming + verifikasi **SHA-256** otomatis
- Komentar di kode hanya ada di header penjelasan/cara penggunaan

## File

| File | Keterangan |
|---|---|
| `mediafire.js` | Scraper + downloader + CLI + module |
| `README.md` | Dokumentasi ini |

## Data yang Di-scrape

| Field | Sumber | Keterangan |
|---|---|---|
| `ok` | — | `true` jika berhasil |
| `provider` | — | `mediafire.com` |
| `url` | API | URL halaman file |
| `quickkey` | API | ID file MediaFire |
| `filename` | API | Nama file |
| `size` | API | Ukuran dalam byte |
| `size_text` | olahan | Ukuran format manusia (mis. `43.73 MB`) |
| `mimetype` | API | MIME type |
| `filetype` | API | Kategori file (`archive`, `document`, dll.) |
| `uploaded` | API | Waktu upload (format MediaFire) |
| `uploaded_utc` | API | Waktu upload ISO 8601 UTC |
| `uploaded_from` | halaman | Negara asal upload (jika ditampilkan) |
| `uploaded_local` | halaman | Waktu upload lokal di halaman (jika ada) |
| `description` | API | Deskripsi file |
| `owner_name` | API | Nama pemilik/pengunggah |
| `privacy` | API | `public` / lainnya |
| `password_protected` | API | Boolean |
| `ready` | API | File siap diunduh |
| `sha256` | API | Hash SHA-256 file |
| `flag` | API | Flag file dari MediaFire |
| `permissions` | API | `{ value, explicit, read, write }` |
| `revision` | API | Revisi file |
| `view_count` | API | Nilai field `view` |
| `edit_count` | API | Nilai field `edit` |
| `links` | API | `{ normal_download }` |
| `virus_total` | halaman | `{ detected, total, ratio, clean }` bila ditampilkan |
| `direct_url` | halaman | Link download langsung (`download*.mediafire.com/...`) |
| `page_url` | API | URL halaman file |
| `source` | — | `{ metadata: 'mediafire-api-1.5', direct_link: 'mediafire-page' }` |
| `downloaded` | — | Ditambahkan saat `--download`: `{ path, filename, bytes, size_text, sha256, hash_match, url }` |

## API & Cara Kerja

1. **Metadata — MediaFire Core API 1.5 (publik, tanpa API key/login)**
   ```
   GET https://www.mediafire.com/api/1.5/file/get_info.php?quick_key=<key>&response_format=json
   ```
   Mengembalikan `file_info` lengkap: nama, ukuran, hash, pemilik, tanggal upload, privacy, permission, flag, revision, links, dll.

2. **Link langsung**
   - `file/get_links.php?link_type=direct_download` membutuhkan `session_token` (login/premium). Tanpa token, API hanya memberi `normal_download` (link halaman).
   - Untuk file publik gratis, link langsung diambil dengan scrape halaman `normal_download`:
     - anchor `<a id="downloadButton" href="https://downloadXXXX.mediafire.com/...">`
     - fallback: href pertama ke `download*.mediafire.com` atau variabel `kNO`
   - Metadata tambahan halaman ikut diambil: `uploaded_from`, `uploaded_local`, dan hasil `VirusTotal scan`.

3. **Download**
   - Streaming via `fetch` → `Readable.fromWeb` → file, sambil menghitung SHA-256.
   - Setelah selesai, hash dibandingkan dengan `sha256` dari API → `hash_match: true/false`.
   - Nama file diambil dari `Content-Disposition` atau `filename` dari API.

4. **Error handling**
   - Quickkey tidak valid → `NOT_FOUND` (HTTP 404, "Unknown or Invalid QuickKey")
   - File berpassword → `PASSWORD_PROTECTED`
   - Halaman captcha / file terhapus / format berubah → `DIRECT_LINK_NOT_FOUND` dengan pesan jelas

## Pemakaian CLI

```bash
cd /root/fanza

# scrape metadata + direct link
node mediafire.js "https://www.mediafire.com/file/b35bpp4u1jg653h/hammxmotion.apk/file"

# scrape + download ke folder
node mediafire.js "https://www.mediafire.com/file/b35bpp4u1jg653h/hammxmotion.apk/file" --download --out ./downloads

# bisa juga hanya quickkey
node mediafire.js b35bpp4u1jg653h

# atur timeout request API/halaman (ms)
node mediafire.js "<url>" --timeout 45000

# bantuan
node mediafire.js --help
```

### Opsi CLI

| Opsi | Keterangan |
|---|---|
| `--download`, `-d` | Unduh file ke folder `--out` |
| `--out DIR`, `-o DIR` | Folder tujuan download (default: `.`) |
| `--timeout MS` | Timeout request API/halaman dalam ms (default: `30000`) |
| `--help`, `-h` | Tampilkan bantuan |

### Contoh output scrape

```json
{
  "ok": true,
  "provider": "mediafire.com",
  "url": "https://www.mediafire.com/file/b35bpp4u1jg653h/hammxmotion.apk/file",
  "quickkey": "b35bpp4u1jg653h",
  "filename": "hammxmotion.apk",
  "size": 45854396,
  "size_text": "43.73 MB",
  "mimetype": "application/vnd.android.package-archive",
  "filetype": "archive",
  "uploaded": "2026-12-07 05:02:02",
  "uploaded_utc": "2026-12-07T11:02:02Z",
  "uploaded_from": "Indonesia",
  "uploaded_local": "December 7, 2026 at 5:02 AM",
  "description": "",
  "owner_name": "Hamm Baikk",
  "privacy": "public",
  "password_protected": false,
  "ready": true,
  "sha256": "0fbd9b299eb0d8fb879c6fd280b408997e874d2c149da2654827b08466077510",
  "flag": "0",
  "permissions": { "value": "1", "explicit": "0", "read": "1", "write": "0" },
  "revision": 4,
  "view_count": 0,
  "edit_count": 0,
  "links": {
    "normal_download": "https://www.mediafire.com/file/b35bpp4u1jg653h/hammxmotion.apk/file"
  },
  "virus_total": { "detected": 0, "total": 30, "ratio": "0/30", "clean": true },
  "direct_url": "https://download1584.mediafire.com/.../hammxmotion.apk",
  "page_url": "https://www.mediafire.com/file/b35bpp4u1jg653h/hammxmotion.apk/file",
  "source": {
    "metadata": "mediafire-api-1.5",
    "direct_link": "mediafire-page"
  }
}
```

### Contoh output `--download`

Field `downloaded` ditambahkan ke hasil JSON:

```json
{
  "downloaded": {
    "path": "./downloads/hammxmotion.apk",
    "filename": "hammxmotion.apk",
    "bytes": 45854396,
    "size_text": "43.73 MB",
    "sha256": "0fbd9b299eb0d8fb879c6fd280b408997e874d2c149da2654827b08466077510",
    "hash_match": true,
    "url": "https://download1584.mediafire.com/.../hammxmotion.apk"
  }
}
```

### Contoh output error

```json
{
  "error": "Unknown or Invalid QuickKey",
  "code": "NOT_FOUND",
  "httpStatus": 404
}
```

| Kode error | Arti |
|---|---|
| `INVALID_URL` | Link/quickkey MediaFire tidak dikenali |
| `INVALID_KEY` | Quickkey tidak valid |
| `NOT_FOUND` | File tidak ditemukan / sudah dihapus |
| `API_HTTP_ERROR` | API MediaFire membalas HTTP error non-JSON |
| `BAD_RESPONSE` | Respons API tidak bisa diparse |
| `NETWORK_ERROR` | Gagal konek / timeout |
| `PASSWORD_PROTECTED` | File memakai password |
| `PAGE_HTTP_ERROR` | Halaman file membalas HTTP error |
| `DIRECT_LINK_NOT_FOUND` | Link langsung tidak ditemukan (captcha/private/terhapus/format berubah) |
| `NO_DIRECT_URL` | `downloadFile` dipanggil tanpa direct URL |
| `DOWNLOAD_HTTP_ERROR` | Server download membalas HTTP error |
| `DOWNLOAD_WRITE_ERROR` | Gagal menulis file ke disk |
| `EMPTY_RESPONSE` | Respons download tanpa body |

## Pemakaian sebagai Module (ESM)

```js
import {
  scrapeMediafire,
  downloadFile,
  getFileInfo,
  getDirectDownload,
  extractMediafireUrl,
  extractQuickkey,
  MediafireError,
} from './mediafire.js';

const info = await scrapeMediafire('https://www.mediafire.com/file/b35bpp4u1jg653h/hammxmotion.apk/file');
console.log(info.filename, info.size_text, info.owner_name, info.virus_total);
console.log(info.sha256, info.direct_url);

const saved = await downloadFile(info, { outDir: './downloads' });
console.log(saved.path, saved.bytes, saved.hash_match);

const key = extractQuickkey('https://www.mediafire.com/file/b35bpp4u1jg653h/hammxmotion.apk/file');
const meta = await getFileInfo(key);
const direct = await getDirectDownload(key, { fileInfo: meta });

const url = extractMediafireUrl('Cek file ini: https://www.mediafire.com/file/abc12345/nama/file');
```

### API yang diekspor

| Export | Deskripsi |
|---|---|
| `scrapeMediafire(input, options = {})` | Scrape metadata + direct link. `input` bisa URL atau quickkey. `options`: `timeout`. |
| `downloadFile(source, options = {})` | Download streaming. `source` bisa hasil `scrapeMediafire()` atau URL direct. `options`: `outDir`, `filename`, `sha256`. |
| `getFileInfo(quickkey, options = {})` | Ambil `file_info` mentah dari Core API 1.5. |
| `getDirectDownload(input, options = {})` | Ambil `{ direct_url, page_url, page_extra }` dari halaman file. |
| `extractMediafireUrl(text)` | Ambil URL MediaFire dari teks bebas; `null` jika tidak ada. |
| `extractQuickkey(input)` | Ambil quickkey dari URL atau input quickkey langsung. |
| `MediafireError` | Error class dengan field `code` dan `httpStatus`. |

## Hasil Pengujian

| File | Hasil |
|---|---|
| `hammxmotion.apk` (`b35bpp4u1jg653h`) | Metadata lengkap; download **45.854.396 bytes (43,73 MB)**; SHA-256 cocok dengan API; magic bytes `PK\x03\x04` (APK/ZIP valid); `uploaded_from: Indonesia`; VirusTotal `0/30`; waktu download ±1,9 detik ✅ |
| `MediaFire - Getting Started.pdf` (`rutx9o67641wjm9`) | Metadata lengkap; download **381.311 bytes (372,4 KB)**; SHA-256 cocok; `uploaded_from: United States`; VirusTotal `0/60` ✅ |
| Quickkey tidak valid | `NOT_FOUND` (HTTP 404, "Unknown or Invalid QuickKey") ✅ |
| Link bukan MediaFire | `INVALID_URL` (exit code 1) ✅ |

## Catatan & Batasan

- Hanya untuk link file publik `/file/<quickkey>/...` (atau quickkey langsung); link folder `/folder/...` belum didukung.
- File **password-protected** dan file **private** belum didukung (akan mengembalikan error yang jelas).
- Jumlah download file tidak tersedia di halaman/API publik MediaFire.
- Jika MediaFire menampilkan captcha atau mengubah struktur halaman, `direct_url` bisa gagal diambil (`DIRECT_LINK_NOT_FOUND`).
- Link langsung `download*.mediafire.com` biasanya sementara/bertanda tangan; segera download setelah scrape.
- Gunakan hanya untuk file publik yang sah untuk diunduh (milik sendiri atau diizinkan pemiliknya).
