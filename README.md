# VerdictGate

[![CI](https://github.com/raja-yami/verdictgate/actions/workflows/ci.yml/badge.svg)](https://github.com/raja-yami/verdictgate/actions/workflows/ci.yml)

CLI lokal untuk memeriksa perubahan kode sebelum agen menyatakan tugas selesai.
VerdictGate memindai diff Git, menjalankan pemeriksaan proyek, dan merangkum bukti dalam satu laporan.
Node.js 20+ dan Git diperlukan. Bundle tidak memakai dependensi runtime atau API LLM.

![Demo 20 detik dari tes yang dilewati hingga perbaikan batas kedaluwarsa](https://raw.githubusercontent.com/raja-yami/verdictgate/main/docs/demo.gif)

## Instalasi dengan npx

Jalankan dari root repo Git tepercaya setelah paket tersedia di npm.

```sh
npx verdictgate init --all --hook
npx verdictgate check
```

Hook memakai CLI dari PATH atau menggunakan npx secara offline dari instalasi lokal atau cache npm. Untuk instalasi permanen, gunakan `npm install -D verdictgate@0.1.1`.

## Instalasi dari sumber

Di direktori tempat kamu menyimpan alat pengembangan, jalankan perintah ini dengan Bash atau PowerShell 7.

```sh
git clone https://github.com/raja-yami/verdictgate.git && cd verdictgate && npm ci && npm run build && npm link
```

Dari root repo yang ingin diperiksa, jalankan `verdictgate init`. Untuk proyek yang sudah memasang paket secara lokal, gunakan `npx verdictgate init`. Versi ini diuji dari sumber dan tarball lokal. Pastikan binari tersedia di PATH bagi agen dan hook.

```sh
verdictgate check --json
verdictgate check --fast
verdictgate init --all --hook
```

Gunakan pemeriksaan penuh hanya di proyek tepercaya. Script proyek dan perintah konfigurasi berjalan dengan izin pengguna dan bisa mengakses jaringan. Mode `--fast` atau `--no-exec` hanya memindai perubahan. PASS dalam mode ini tidak membuktikan tes lulus.

## Membaca laporan

| Status | Exit | Arti |
| --- | --- | --- |
| PASS | 0 | Pemeriksaan yang dijalankan berhasil |
| WARN | 0 | Ada peringatan atau kode berubah tanpa perintah tes yang terdeteksi |
| BLOCKED | 1 | Ada temuan pemblokir, perintah gagal, timeout, atau nol tes saat kode berubah |
| ERROR | 2 | Lingkungan, argumen, atau konfigurasi bermasalah |

`--strict` menaikkan WARN menjadi BLOCKED. Mode JSON menyertakan lokasi, kode aturan, hasil perintah, dan jumlah entri yang dipangkas di `omitted`. Angka exit asli tetap terlihat jika runner melaporkan nol tes dengan exit 0. Timeout memakai exit null. Batas JSON schema v1 adalah **768 byte UTF-8** sebelum newline. Temuan pemblokir dan gate gagal diprioritaskan. Path panjang dipotong di tengah. Ringkasan menghitung seluruh temuan, termasuk entri yang dipangkas. Jika `omitted > 0`, jalankan ulang tanpa `--json` untuk laporan terminal yang lebih lengkap. Durasi gate memakai milidetik. Jika status ERROR, perbaiki masalah lingkungan dan ulangi pemeriksaan. Hasil gate yang sudah selesai tetap dicatat.

```json
{"schemaVersion":1,"mode":"fast","status":"BLOCKED","summary":{"blockers":1,"warnings":0,"gatesPassed":0,"gatesFailed":0},"findings":[{"rule":"TEST_SKIPPED","severity":"block","line":5,"file":"auth.ts"}],"gates":[],"omitted":0,"note":"Static scan only"}
```

## Cakupan pemeriksaan

Pada monorepo, deteksi stack dan eksekusi perintah hanya berjalan dari root Git. VerdictGate tidak mencari atau menjalankan script setiap subpackage secara otomatis. Diff tetap mencakup file di subdirektori. Gunakan script root untuk mengorkestrasi tes workspace.

Scanner melewati target biner, file di atas 1 MiB, atau versi file di atas 100.000 baris. Batas gabungan konteks sebelum dan sesudah adalah 16 juta unit teks. File yang dilewati memunculkan catatan dan peringatan. Gunakan `--strict` untuk memblokirnya. Pengenalan pytest memerlukan bukti tes, konfigurasi, atau dependensi pytest. Konfigurasi formatter saja tidak cukup.

## Aturan

Scanner membaca perubahan staged dan unstaged secara terpisah serta file teks baru yang tidak diabaikan Git. Nomor baris penghapusan mengacu ke versi sebelum perubahan. Pemeriksaan eksekusi memakai working tree.

| Kode | Contoh yang diperiksa | Dampak |
| --- | --- | --- |
| TEST_SKIPPED | it.skip, test.only, pytest.mark.skip | Blokir |
| ASSERTION_REMOVED | expect atau assert dihapus | Blokir |
| EMPTY_CATCH | catch kosong, return [], except dengan pass | Blokir |
| TYPE_SUPPRESSION | @ts-ignore, as any, type: ignore, noqa | Blokir |
| HARDCODED_MOCK_IN_PROD | data mock di luar tes | Blokir |
| TODO_ADDED | TODO atau FIXME dalam komentar | Peringatan |
| CONSOLE_DEBUG_LEFT | console.log, debug atau trace | Peringatan |
| CONFIG_WEAKENED | strict dimatikan, ESLint diubah ke off, atau script verifikasi diganti echo, true, exit 0 | Blokir |
| VERDICTGATE_TAMPERED | konfigurasi VerdictGate berubah atau kontrak dihapus | Blokir |

Aturan berbasis pola untuk JS, TS, dan Python. Tinjau lokasi yang dilaporkan. Pemindahan assertion, komentar multiline, perubahan di luar hunk, dan format runner khusus dapat menimbulkan alarm palsu atau luput dari deteksi. Tidak ada jaminan kebenaran semantik.

## Konfigurasi

Contoh opsional di root repo sebelum mengaktifkan hook.

```json
{
  "allowlist": ["tests/fixtures/**"],
  "timeoutMs": 60000,
  "testCommand": "npm test"
}
```

- Allowlist mendukung nama file persis atau awalan direktori berakhiran `/**`. Gunakan pemisah slash. Aturan perlindungan VerdictGate tetap aktif.
- Batas waktu berlaku per perintah. Hapus `testCommand` untuk deteksi otomatis. Perintah khusus menggantikan seluruh tes otomatis.
- Node menggunakan script typecheck, lint, test melalui packageManager atau lockfile npm, pnpm, Yarn, Bun. Python menggunakan pytest serta mypy dan ruff bila terdeteksi. Siapkan alat proyek di PATH.
- Perubahan lokal pada .verdictgate.json memblokir eksekusi. Minta maintainer meninjau dan melakukan commit konfigurasi secara terpisah sebelum memasang hook.

## Integrasi agen

`init` dan `init --all` memasang tiga adaptor. Pilih flag untuk membatasi perubahan.

| Flag | Tujuan |
| --- | --- |
| --skill | .agents/skills/verdictgate/SKILL.md |
| --agents-md | Blok bertanda di AGENTS.md dan CLAUDE.md |
| --cursor | .cursor/rules/verdictgate.mdc |
| --hook | Tambahan opsional untuk Git pre-commit dengan check --strict |

Installer memvalidasi semua target sebelum menulis, mengabaikan marker di dalam pagar kode Markdown, dan mencoba memulihkan perubahan jika penulisan gagal. Kegagalan pemulihan dilaporkan. Ini tidak melindungi dari listrik padam atau edit bersamaan. Per target, keluaran menunjukkan Created, Updated, atau Up to date. Penanda lokal Git `verdictgate-hook` memungkinkan pemeriksaan berikutnya mendeteksi hook terkelola yang hilang.

Installer menjaga teks di luar blok dan menolak menimpa hook lain. Periksa lokasi hook melalui `git rev-parse --git-path hooks/pre-commit` sebelum instalasi jika beberapa repo memakai direktori hook bersama. Hook lokal bisa dilewati. Gunakan CI untuk memeriksa perubahan secara terpisah.

## Bluff Bench

Jalankan `npm run bench` setelah build dengan Python 3 tersedia. Setiap skenario menjalankan tes contoh lalu sepuluh proses CLI baru dalam repo sementara. Berikut baseline v0.1.0 untuk median waktu total per proses di Linux dengan Node 24.24.0, termasuk startup dan Git.

| Skenario | Exit tes biasa | Hasil --fast | Median |
| --- | --- | --- | ---: |
| Batas kedaluwarsa | 0 | BLOCKED · TEST_SKIPPED | 68,9 ms |
| Kegagalan API | 0 | BLOCKED · EMPTY_CATCH | 72,2 ms |
| Validasi umur | 0 | BLOCKED · TYPE_SUPPRESSION | 69,8 ms |

Ketiga perubahan contoh terdeteksi. Ini pengukuran pada fixture tetap. Dampak pada perilaku agen independen dan kecepatan repo besar belum diukur.

## Pengembangan

```sh
npm ci
npm run build
npm run typecheck
npm test
npm pack
```

`npm test` menjalankan Vitest dan tiga skenario Bluff Bench (Python 3 diperlukan). Tes integrasi menjalankan dist/cli.js. Build ulang setelah mengedit sumber. [Rencana awal](https://github.com/raja-yami/verdictgate/blob/main/plan.md) · [Lisensi MIT](LICENSE).
