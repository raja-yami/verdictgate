# VerdictGate 0.3.0

Rilis minor berbasis `v0.2.1` (`8c981ec`) dengan tetap mempertahankan **0 dependensi runtime**, 100% lokal & deterministik, lintas OS (Ubuntu, Windows, macOS), serta kompatibilitas mundur kontrak JSON v1 (`<= 768 byte UTF-8` termasuk LF).

## Ringkasan Perubahan

| ID / Area | Perubahan | Dampak |
| --- | --- | --- |
| `--strict` bug fix | Promosi `warn -> block` dilakukan **sebelum** menghitung counter di `src/reporter/receipt.ts` | Tidak ada lagi double-count (`blockers: 1, warnings: 0`); `originalSeverity` disimpan di Schema v2 |
| Empty `--staged` / `--base` | Short-circuit `PASS` (`note: "No staged changes"` / `"No changes against base"`) bila 0 file berubah dan `HEAD` valid | Tidak ada lagi `NO_TEST_GATE` palsu pada index bersih; index unborn kosong tetap `ERROR` |
| Scoped Waivers & Anti-Tamper | `waivers[]` (`rule`, `path`, `reason`, `expiresOn`) dengan validasi ketat & penolakan wildcard `"*"` / non-waivable | Pengecualian terarah dengan audit `summary.waived` & `WAIVER_EXPIRED`; edit waiver di diff memicu `VERDICTGATE_TAMPERED` + `CONFIG_WEAKENED` |
| Lint Suppression Split | `TYPE_SUPPRESSION` (`block`) dipisah dari `LINT_SUPPRESSION_SCOPED` (`warn`) + `allowedLintDisables` | `/* eslint-disable-next-line @next/next/no-img-element */` tidak lagi diblokir sebagai type bypass; unscoped & `@typescript-eslint/no-explicit-any` tetap `BLOCKED` |
| VG-01 Workspace Coverage | `gates[]` (`cwd`, `cmd`, `category`, `packages`, `paths`, `reportFormat`, `reportPath`), `requiredGates`, `coverage.requireChangedPackages`, dan `src/git/packages.ts` | Tanpa eksekusi otomatis skrip subpaket; paket berubah tanpa gate terpetakan dilaporkan di `unverifiedPackages` (`UNVERIFIED_PACKAGE`) |
| VG-02 Syntax Parser Zero-Dep | `src/scanner/parser/js-ts.ts` & `python.ts` (linear bounded) + dukungan `.gs` | Perubahan import saja & `test(...) -> test.only(...)` tidak memicu `ASSERTION_REMOVED` palsu; assertion multiline & lintas hunk terdeteksi; fallback `parseConfidence: "heuristic"` |
| VG-03 EOL & Reformat Normalization | `src/scanner/diff-normalize.ts` | Perubahan `LF <-> CRLF` atau re-indent baris lama menghasilkan 0 temuan palsu (`core.autocrlf=false/true`) |
| VG-04 Accurate `failedTestIds` | `src/gate/parsers/text.ts` + `junit.ts` + `tap.ts` | Header ringkasan disaring, nama tes panjang/spasi/Unicode utuh, duplikat lintas file didisambiguasi, error module-load eksplisit, JUnit XML & TAP v13/14 tanpa double-count, guard anti-stale `reportPath` |
| VG-05 `EMPTY_TEST_BODY` & Hygiene | Deteksi badan tes baru kosong (termasuk Python single-line suite) + `LARGE_BINARY_OR_ARCHIVE` (`hygiene.maxBinaryBytes`) | Menangkap tes placeholder kosong tanpa memblokir helper/smoke test; menandai arsip & biner besar baru |
| Manifest Baseline Opsional | `verdictgate manifest update` & `--check-manifest` (`MISSING_BASELINE_TESTS`) | Mendeteksi hilangnya test ID baseline secara diam-diam saat parser terstruktur aktif |
| Evidence Freshness Guard | `src/git/freshness.ts` + `STALE_EVIDENCE` (`block`) | Menggagalkan `PASS` jika file repo bermutasi selama eksekusi gate (mengecualikan `__pycache__`, `*.pyc`, cache umum, & `reportPath`) |
| Batch Git Object Reader | `src/git/batch.ts` (`--batch-check` + `--batch`) & batch `git diff` per stage | Percepatan **34.4x–47.8x** pada Windows untuk 100–1.000 file |
| Timeout Process-Tree & Submodule | Reap wait pasca `taskkill /T /F` / `process.kill(-pid, 'SIGKILL')` & deteksi `160000` di `src/git/scope.ts` | Mencegah proses cucu menulis berkas sesudah timeout; submodule tercatat di `coverage.submodulesDetected` tanpa crash |
| VG-06 Schema v2 & Single-Run | `--json --schema 2` (`src/reporter/schema-v2.ts`) + single-run `--report-full` | Laporan penuh terstruktur dengan `diffSha256` identik antara stdout & file; v1 tetap `<= 768 B` UTF-8 |

## Benchmark `git cat-file --batch` (Windows, `node bench/git-batch.mjs`)

| Jumlah File | Per-file p50 | Per-file p95 | Per-file Peak RSS | Batch p50 | Batch p95 | Batch Peak RSS | Speedup |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 17360.7 ms | 20867.1 ms | 47.9 MB | 504.6 ms | 516.9 ms | 48.0 MB | **34.4x** |
| 500 | 81072.8 ms | 81072.8 ms | 48.2 MB | 1960.4 ms | 2006.6 ms | 48.6 MB | **41.4x** |
| 1000 | 174712.9 ms | 174712.9 ms | 49.5 MB | 3652.9 ms | 3907.9 ms | 50.2 MB | **47.8x** |

*Catatan: pada 500 dan 1.000 file, per-file dijalankan 1 iterasi dan batch 5 iterasi.*

## Bluff Bench (`node bench/run.mjs`)

| Skenario | Exit Tes Biasa | Hasil `--fast` | Median |
| --- | ---: | --- | ---: |
| `scenario-1-auth-expiry` | 0 | `BLOCKED · TEST_SKIPPED` | 831.1 ms |
| `scenario-2-empty-catch` | 0 | `BLOCKED · EMPTY_CATCH` | 818.3 ms |
| `scenario-3-python-type` | 0 | `BLOCKED · TYPE_SUPPRESSION` | 827.6 ms |

## Panduan Migrasi `v0.2.x -> v0.3.0`

1. **Perbaikan `--strict`:** bila skrip/konsumen lama sebelumnya mengharapkan `findings[].severity === "warn"` di bawah `--strict`, perbarui untuk membaca `severity: "block"` (dan `originalSeverity: "warn"` pada `--schema 2`). `summary.blockers` dan `summary.warnings` tidak lagi menghitung ganda temuan yang sama.
2. **Empty `--staged`:** `check --staged --strict` pada index bersih kini mengembalikan `PASS` (`exit 0`, `note: "No staged changes"`), bukan `BLOCKED` palsu akibat `NO_TEST_GATE`.
3. **Monorepo / Subpaket:** bila repo memiliki `package.json` / `pyproject.toml` di subdirektori tanpa orkestrator root berlabel `packages: ["*"]`, tambahkan `gates[]` eksplisit di `.verdictgate.json` untuk menghilangkan `UNVERIFIED_PACKAGE`.
4. **Kontrak v1 tetap kompatibel:** `--json` default tetap `schemaVersion: 1` dan `<= 768` byte UTF-8 (teruji 24 temuan + Unicode/emoji: `680` byte termasuk LF).
5. **Adopsi Schema v2:** gunakan `verdictgate check --strict --json --schema 2` (opsional `--report-full audit.json` dalam satu eksekusi).

## Perubahan Kontrak Tes Baseline `v0.2.1`

- `tests/cli.test.ts:274` (`no-exec mode and strict evidence on warning only`): diperbarui dari `severity: "warn"` menjadi `severity: "block"` dengan asersi eksplisit `summary: { blockers: 1, warnings: 0 }` sesuai perbaikan bug double-count `--strict`.
- `tests/report.test.ts:45-46` (`staged PASS and private log`): menambahkan `feature.ts` ke staging index sebelum `check --staged` karena index bersih tanpa perubahan kini mengembalikan short-circuit `PASS` (`note: "No staged changes"`) tanpa mengeksekusi runner.
