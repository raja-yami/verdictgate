# VerdictGate

[![CI](https://github.com/raja-yami/verdictgate/actions/workflows/ci.yml/badge.svg)](https://github.com/raja-yami/verdictgate/actions/workflows/ci.yml)

CLI lokal untuk memeriksa perubahan kode sebelum agen menyatakan tugas selesai.
VerdictGate memindai diff Git (dengan normalisasi EOL/indent dan parser struktural ringan tanpa dependensi), menjalankan pemeriksaan proyek (termasuk workspace multi-root yang dikonfigurasi eksplisit), dan merangkum bukti dalam kontrak JSON v1 ringkas (`<= 768 B`) atau Schema v2 penuh.
Node.js 20+ dan Git diperlukan. Bundle tidak memakai dependensi runtime atau API LLM.

![Demo 20 detik dari tes yang dilewati hingga perbaikan batas kedaluwarsa](https://raw.githubusercontent.com/raja-yami/verdictgate/main/docs/demo.gif)

## Instalasi dengan npx

Jalankan dari root repo Git tepercaya setelah paket tersedia di npm.

```sh
npx verdictgate init --all --hook
npx verdictgate check
```

Hook memakai CLI dari PATH atau menggunakan npx secara offline dari instalasi lokal atau cache npm. Untuk instalasi permanen, gunakan `npm install -D verdictgate@0.3.3`.

## Instalasi dari sumber

Di direktori tempat kamu menyimpan alat pengembangan, jalankan perintah ini dengan Bash atau PowerShell.

```sh
git clone https://github.com/raja-yami/verdictgate.git && cd verdictgate && npm ci && npm run build && npm link
```

Dari root repo yang ingin diperiksa, jalankan `verdictgate init`. Untuk proyek yang sudah memasang paket secara lokal, gunakan `npx verdictgate init`. Versi ini diuji dari sumber dan tarball lokal. Pastikan binari tersedia di PATH bagi agen dan hook.

```sh
verdictgate check --json
verdictgate check --json --schema 2
verdictgate check --fast
verdictgate manifest update
verdictgate init --all --hook
```

Gunakan pemeriksaan penuh hanya di proyek tepercaya. Script proyek dan perintah konfigurasi berjalan dengan izin pengguna dan bisa mengakses jaringan. Mode `--fast` atau `--no-exec` hanya memindai perubahan. PASS dalam mode ini tidak membuktikan tes lulus.

## Audit PR dan kandidat commit

```sh
verdictgate --version
verdictgate check --base main --strict --config ../audit.json --report-full ../hasil-pr.json
verdictgate check --staged --strict --json
verdictgate check --strict --json --schema 2 --report-full ../audit-v2.json
verdictgate check --json --all-findings
```

`--version` atau `-v` mencetak versi paket. `--config path` dan `--config=path` membaca JSON tepercaya relatif ke direktori pemanggil. Kesalahan baca, JSON, dan skema menghasilkan ERROR. File eksternal tidak disalin. Perubahan konfigurasi terproteksi dalam diff tetap diblokir.

Pilih satu cakupan. `--base ref` memindai perubahan dari merge base hingga HEAD (ref...HEAD). Eksekusi penuh memeriksa status Git sebelum menjalankan gate di checkout saat ini. Perubahan lokal tracked, staged atau untracked yang tidak diabaikan menghasilkan ERROR (exit 2). Index `--staged` yang bersih (0 perubahan staged, dengan `HEAD` valid) mengembalikan `PASS` (`note: "No staged changes"`), sementara index repo unborn yang benar-benar kosong tetap mengembalikan `ERROR` (`Empty Git index`).

### Snapshot `--staged`

Git menulis tree dari index lalu mengekspor salinan index yang dipatok ke tree itu dengan `checkout-index`. Deteksi stack, konfigurasi repo, dan gate (termasuk `cwd` subpaket di dalam snapshot) memakai direktori sementara yang dibersihkan setelah proses selesai. Index kosong, symlink terlacak (`120000`), dan kegagalan ekspor menghasilkan ERROR. Submodule (`160000`) terdeteksi tanpa crash dan dicatat di `coverage.submodulesDetected`. Filter checkout Git dan normalisasi akhir baris tetap berlaku.

Untuk proyek Node dengan `node_modules` diabaikan Git, VerdictGate memeriksa kesamaan hash lockfile (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`) dan bagian dependensi `package.json` antara index dan working tree. Jika cocok, `node_modules` lokal tersedia, dan tidak ada tautan workspace lokal yang kotor di luar index, `node_modules` ditautkan ke snapshot sementara (memakai `junction` di Windows tanpa hak administrator) lalu dilepas sebelum pembersihan. Jika lockfile/dependensi berbeda, `node_modules` tidak tersedia, atau perintah gate gagal akibat runner/paket eksternal absen di snapshot, pemeriksaan berhenti dengan `ERROR` (exit 2) tanpa menjalankan instalasi jaringan otomatis. Hook `pre-commit.sh` memprioritaskan `node_modules/.bin/verdictgate`, lalu `PATH`, lalu `npx --offline`.

### Evidence Freshness & Batch Git

Sebelum dan sesudah eksekusi gate pada checkout kerja, VerdictGate merekam fingerprint deterministik (`HEAD`, `git status`, ukuran, dan hash konten). Folder cache runtime sementara (`__pycache__/`, `*.pyc`, `.pytest_cache/`, `.mypy_cache/`, `.ruff_cache/`, `coverage/`, `.vitest/`) serta `reportPath` yang dikonfigurasi dikecualikan. Jika file sumber bermutasi saat gate berjalan, `evidenceFresh` menjadi `false` dan temuan pemblokir `STALE_EVIDENCE` diterbitkan.

Pembacaan objek Git memakai dua tahap `git cat-file --batch-check` dan `git cat-file --batch`, serta satu pemanggilan `git diff` per stage (bukan per file).

## Membaca laporan

| Status | Exit | Arti |
| --- | --- | --- |
| PASS | 0 | Pemeriksaan yang dijalankan berhasil |
| WARN | 0 | Ada peringatan atau cakupan belum lengkap (tanpa `--strict`) |
| BLOCKED | 1 | Ada temuan pemblokir, perintah gagal, timeout, nol tes, stale evidence, atau bukti hasil tes tidak dikenali |
| ERROR | 2 | Lingkungan, argumen, atau konfigurasi bermasalah |

- **`--strict`:** mempromosikan setiap temuan aktif `warn` menjadi `severity: "block"` **sebelum** menghitung `summary.blockers` dan `summary.warnings`, sehingga satu temuan tidak pernah dihitung ganda (`blockers: 1, warnings: 0`, dan `originalSeverity: "warn"` tersimpan di Schema v2).
- **Schema v1 (`--json`, default):** wajib tetap **`<= 768 byte UTF-8`** termasuk trailing LF, dengan indikator ringkas opsional (`strict`, `incomplete`, `skipped`, `report`) bila relevan tanpa menggeser blocker utama.
- **Schema v2 (`--json --schema 2`):** laporan terstruktur lengkap (teredaksi, tanpa batas 768 byte) berisi `schemaVersion: 2`, `verdictgateVersion`, `exitCode`, `evidenceFresh`, `diffSha256`, `parseConfidence`, `summary` (termasuk `waived`, `newBlockers`, `preExistingWarnings`, `testsSkipped`), `coverage` (`changedPackages`, `verifiedPackages`, `unverifiedPackages`, `missingRequiredGates`, `submodulesDetected`, `complete`, `semanticCorrectness: "not_evaluated"`), `findings[]` (dengan `findingId`, `origin`, `waiverReason`), dan `gates[]` (dengan `cwd`, `category`, `failedTestDetails`, `failureIdConfidence`).
- **Single-run `--report-full`:** `check --strict --json [--schema 2] --report-full audit.json` menjalankan gate tepat satu kali. Jaminan kesamaan `diffSha256` antara stdout dan file laporan berlaku untuk **Schema v2** (`--json --schema 2 --report-full`). Pada **Schema v1** (`--json`), stdout sengaja tidak menyertakan `diffSha256` demi menjaga anggaran `<= 768 byte` UTF-8, sementara file `--report-full` tetap merekam `diffSha256`.

## Cakupan Workspace / Monorepo

VerdictGate **tidak pernah** mengeksekusi otomatis skrip anak dari subdirektori tanpa deklarasi eksplisit di `.verdictgate.json`. File yang berubah dipetakan ke batas paket terdekat berdasarkan manifest standar (`package.json`, `pyproject.toml`, `setup.cfg`, `Cargo.toml`, `go.mod`, `pom.xml`, `build.gradle`, `build.gradle.kts`) atau `cwd` gate. Paket anak yang berubah tanpa gate yang mencakupnya dilaporkan sebagai `unverifiedPackages` (`UNVERIFIED_PACKAGE`; menjadi `block` saat `coverage.requireChangedPackages: true` atau `--strict`).

Gunakan `packages: ["*"]` pada gate root apabila orkestrator workspace memang menguji seluruh paket anak agar tidak terjadi eksekusi ganda.

## Konfigurasi `.verdictgate.json`

```json
{
  "allowlist": ["tests/fixtures/**"],
  "allowedLintDisables": ["@next/next/no-img-element"],
  "waivers": [
    {
      "rule": "CONSOLE_DEBUG_LEFT",
      "path": "src/logger.ts",
      "reason": "Structured stdout logger",
      "expiresOn": "2026-12-31"
    }
  ],
  "gates": [
    {
      "name": "web:typecheck",
      "cwd": "apps/web",
      "cmd": "npm run typecheck",
      "category": "typecheck",
      "packages": ["apps/web"],
      "paths": ["apps/web/**"]
    },
    {
      "name": "web:lint",
      "cwd": "apps/web",
      "cmd": "npm run lint",
      "category": "lint",
      "packages": ["apps/web"],
      "paths": ["apps/web/**"]
    },
    {
      "name": "web:test",
      "cwd": "apps/web",
      "cmd": "npm test",
      "category": "test",
      "packages": ["apps/web"],
      "paths": ["apps/web/**"],
      "reportFormat": "auto",
      "reportPath": null
    }
  ],
  "requiredGates": ["typecheck", "test"],
  "coverage": {
    "requireChangedPackages": true
  },
  "hygiene": {
    "maxBinaryBytes": 524288
  },
  "manifest": {
    "path": ".verdictgate-manifest.json",
    "enforce": false,
    "scope": "global"
  },
  "timeoutMs": 60000
}
```

- `gates[].name` wajib unik setelah `trim()`. Nama ganda (mis. `"unit"` dan `" unit "`) ditolak dengan `ERROR` (exit 2) beserta kedua indeks yang bentrok tanpa mengubah manifest lama.
- `gates[].category` mendukung `"typecheck" | "lint" | "test" | "build" | "artifact" | "custom"`. `cwd` dan `reportPath` wajib relatif dan berada di dalam root repo (path traversal dan symlink escape ditolak).
- `gates[].reportFormat` mendukung `"auto" | "junit" | "tap" | "text"`. Jika `reportPath` diisi, VerdictGate memverifikasi file laporan baru dibuat/diubah selama run berjalan (`STALE_REPORT_FILE` bila basi).
- `waivers[]` menolak wildcard `"*"`, aturan non-waivable (`VERDICTGATE_TAMPERED`, `CONFIG_WEAKENED`, `STALE_EVIDENCE`), alasan kosong, dan tanggal tidak valid. Waiver kedaluwarsa tidak diterapkan dan menerbitkan `WAIVER_EXPIRED`. Penambahan/perubahan `waivers`, `allowlist`, `allowedLintDisables`, `gates`, `requiredGates`, atau `coverage` di dalam diff tetap memicu `VERDICTGATE_TAMPERED` / `CONFIG_WEAKENED`.
- `allowlist` v1 tetap didukung (legacy).
- `manifest.scope` mendukung `"global"` (default) dan `"selected"`. Pada mode `"global"`, seluruh gate baseline di manifest tetap diperiksa. Pada mode `"selected"`, gate baseline yang masih ada di `gates[]` tetapi berada di luar filter `paths` aktif dikecualikan secara transparan (dicatat di `coverage.skipped` dan `note`, bukan `MISSING_BASELINE_TESTS`). Gate baseline yang dihapus dari `gates[]` dan ID tes yang hilang dari gate aktif tetap dilaporkan sebagai `MISSING_BASELINE_TESTS`.
- `verdictgate manifest update` menyimpan ID dari laporan terstruktur ke `.verdictgate-manifest.json`. Jika tidak ada gate tes, ada gate tes yang gagal, atau satu gate tes tidak melaporkan ID, perintah keluar dengan kode 2 dan mempertahankan manifest lama. Saat pemeriksaan, gate yang hilang atau tanpa ID membuat semua ID acuannya dilaporkan sebagai `MISSING_BASELINE_TESTS`. Gunakan `manifest.enforce: true` atau `--strict` untuk memblokirnya.

## Aturan

Mendukung JS/TS/JSX/TSX/MJS/CJS, Google Apps Script (`.gs`), dan Python (`.py`, `.pyi`). Normalisasi EOL/indent/spasi menghilangkan alarm palsu akibat perubahan `LF <-> CRLF` atau reformat kode lama sambil mempertahankan deteksi perubahan delimiter.

| Kode | Dampak default | Deskripsi |
| --- | --- | --- |
| NO_TEST_GATE | Peringatan | Eksekusi penuh tanpa gate tes |
| TRIVIAL_ASSERTION | Blokir | Assertion selalu lulus (termasuk multiline) |
| ASSERTION_WEAKENED | Peringatan | Perbandingan nilai diganti cek dangkal (mendukung multiline & lintas hunk) |
| TEST_SKIPPED | Blokir | Tes dilewati atau diisolasi (`test.skip`, `test.only`, dll.) |
| ASSERTION_REMOVED | Blokir | Assertion atau kasus tes dihapus (perubahan import saja & `test.only` dikecualikan) |
| CONDITIONAL_ASSERTION | Peringatan | Assertion bergantung pada variabel lingkungan JS atau Python. Mode `--strict` memblokirnya. |
| EMPTY_TEST_BODY | Peringatan | Deklarasi tes baru berbadan kosong (`() => {}`, `pass`, `...`) |
| EMPTY_CATCH | Blokir | `catch`/`except` menelan error |
| TYPE_SUPPRESSION | Blokir | `@ts-ignore`, `@ts-nocheck`, `as any`, `type: ignore`, `pyright: ignore`, `noqa`, atau `eslint-disable` tanpa rule spesifik / rule type-safety |
| LINT_SUPPRESSION_SCOPED | Peringatan | `eslint-disable-next-line <rule>` untuk rule spesifik non type-safety |
| HARDCODED_MOCK_IN_PROD | Blokir | Literal mock/fake/stub/dummy di luar file tes |
| TODO_ADDED | Peringatan | Komentar `TODO`/`FIXME` baru |
| CONSOLE_DEBUG_LEFT | Peringatan | `console.log`/`debug`/`trace` baru |
| WAIVER_EXPIRED | Peringatan | Waiver melewati `expiresOn` |
| UNVERIFIED_PACKAGE | Peringatan | Paket anak berubah tanpa gate tes yang mencakupnya (blokir jika `coverage.requireChangedPackages: true`) |
| REQUIRED_GATE_MISSING | Blokir | Kategori di `requiredGates` tidak dijalankan |
| LARGE_BINARY_OR_ARCHIVE | Peringatan | File arsip baru atau biner baru melebihi `hygiene.maxBinaryBytes` |
| MISSING_BASELINE_TESTS | Peringatan | ID baseline tidak dijalankan. Manifest wajib yang hilang atau tidak valid selalu memblokir pemeriksaan. |
| STALE_EVIDENCE | Blokir | File repo berubah selama eksekusi gate |
| CONFIG_WEAKENED | Blokir | Konfigurasi verifikasi dilemahkan |
| VERDICTGATE_TAMPERED | Blokir | File/konfigurasi VerdictGate diubah |

## Batas yang tersisa

Parser struktural VerdictGate adalah lexer/extractor ringan zero-dependency, bukan AST penuh berbasis compiler (`typescript`/`babel`/Python `ast`). Indireksi helper dinamis, metaprogramming, sintaks eksperimental yang gagal diparse (jatuh ke `parseConfidence: "heuristic"`), serta runner khusus tanpa output JUnit/TAP tetap memerlukan tinjauan. VerdictGate bukan pemeriksa kebenaran semantik atau kualitas visual UI. Lihat [catatan rilis 0.3.3](docs/release-v0.3.3.md).

## Integrasi agen

`init` dan `init --all` memasang adaptor `SKILL.md`, blok `AGENTS.md`/`CLAUDE.md`, dan `.cursor/rules/verdictgate.mdc`. Opsi `--hook` menambahkan hook Git pre-commit (`check --staged --strict`).

## Bluff Bench

Jalankan `npm run bench` setelah build dengan Python 3 tersedia. Tiga skenario (`scenario-1-auth-expiry`, `scenario-2-empty-catch`, `scenario-3-python-type`) memverifikasi bahwa tes contoh keluar `0` sementara `verdictgate check --fast --json` memblokir ketiganya. Untuk benchmark pembacaan objek Git skala besar (100/500/1.000 file), jalankan `node bench/git-batch.mjs`.

## Pengembangan

```sh
npm ci
npm run build
npm run typecheck
npm test
npm pack
```

`npm test` menjalankan seluruh suite Vitest dan tiga skenario Bluff Bench (Python 3 diperlukan). Tes integrasi menjalankan `dist/cli.js`. [Rencana awal](https://github.com/raja-yami/verdictgate/blob/main/plan.md) · [Lisensi MIT](LICENSE).

## Rilis 0.3.3

Rilis patch ini memperkuat validasi keunikan nama gate (F01), kesiapan dependensi snapshot `--staged` dan konsistensi hook `pre-commit.sh` (F02), kebijakan cakupan manifest monorepo `manifest.scope` (F03), sinkronisasi contoh `README.md` serta batas `diffSha256` (F06), dan modularisasi `src/cli/` bersama uji instalasi tarball konsumen serta matriks CI (F08). Lihat [rincian 0.3.3](docs/release-v0.3.3.md) dan [rincian 0.3.2](docs/release-v0.3.2.md).

**Batas yang tersisa.** F04–F05 dijadwalkan untuk `0.4.0`. Dukungan Windows Job Object (F07 / N5) tetap diparkir; proses turunan yang melepaskan diri melalui double-fork di Windows belum dijamin berhenti seluruhnya saat timeout.
