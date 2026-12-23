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

Hook memakai CLI dari PATH atau menggunakan npx secara offline dari instalasi lokal atau cache npm. Untuk instalasi permanen, gunakan `npm install -D verdictgate@0.2.1`.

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

## Audit PR dan kandidat commit

```sh
verdictgate --version
verdictgate check --base main --strict --config ../audit.json --report-full ../hasil-pr.json
verdictgate check --staged --strict --json
verdictgate check --json --all-findings
```

`--version` atau `-v` mencetak versi paket. `--config path` dan `--config=path` membaca JSON tepercaya relatif ke direktori pemanggil. Kesalahan baca, JSON, dan skema menghasilkan ERROR. File eksternal tidak disalin. Perubahan konfigurasi terproteksi dalam diff tetap diblokir.

Pilih satu cakupan. `--base ref` memindai perubahan dari merge base hingga HEAD (ref...HEAD). Eksekusi penuh memeriksa status Git sebelum menjalankan gate di checkout saat ini. Perubahan lokal tracked, staged atau untracked yang tidak diabaikan menghasilkan ERROR (exit 2). Gunakan checkout bersih atau simpan pekerjaan dahulu. Untuk analisis statis pilih salah satu dari `--fast` dan `--no-exec`. Kombinasi keduanya dan flag ganda ditolak. Perubahan lokal konfigurasi repo tetap diblokir pada pemindaian statis tanpa konfigurasi eksternal. Pastikan riwayat Git cukup untuk menemukan merge base. Ref yang tidak dikenal menghasilkan ERROR.

### Snapshot --staged

Git menulis tree dari index lalu mengekspor salinan index yang dipatok ke tree itu dengan checkout-index. Deteksi stack, konfigurasi repo dan gate memakai direktori sementara yang dibersihkan setelah proses selesai. Index kosong, symlink terlacak dan kegagalan ekspor menghasilkan ERROR. Filter checkout Git dan normalisasi akhir baris tetap berlaku. Snapshot memisahkan file proyek, tetapi perintah tetap berjalan dengan izin pengguna.

Hanya isi index tersedia. Submodule tidak diinisialisasi. Artefak build, virtualenv dan node_modules yang tidak terlacak tidak disalin atau ditautkan. Siapkan alat mandiri di PATH atau gunakan testCommand tepercaya untuk menyiapkan dependensi dari cache lokal di snapshot. Hindari PATH yang menunjuk sumber proyek dan instalasi editable. Perintah yang membutuhkan .git atau workspace lain bisa gagal. Tidak ada fallback ke working tree.

`--report-full path` membuat file baru privat (pilih nama yang belum ada). Isinya termasuk seluruh temuan, cuplikan pelemahan, perintah, metrik, ringkasan error, identitas Git, OS, runtime dan coverage. diffSha256 merangkum urutan pasangan konten sebelum/sesudah dan path yang diproses scanner, bukan hash seluruh repo. File di luar cakupan dan konten yang tak terbaca karena batas ukuran tidak tercakup sepenuhnya. Periksa cuplikan, perintah dan pesan sebelum membagikan laporan. Log mentah tidak disertakan. Terminal, JSON dan laporan penuh menyamarkan token umum, kata sandi dan path home pengguna secara otomatis. Tinjau lagi sebelum berbagi karena format di luar pola dapat luput.

Laporan penuh mencatat `workingTreeClean` sebelum gate, `executionSource` dan kategori yang dijalankan. Pada pemindaian statis tidak ada eksekusi gate. Status bersih tidak mencakup file ignored atau perubahan yang terjadi setelah pemeriksaan. `--json --all-findings` membuka batas stdout.

## Membaca laporan

| Status | Exit | Arti |
| --- | --- | --- |
| PASS | 0 | Pemeriksaan yang dijalankan berhasil |
| WARN | 0 | Ada peringatan atau tidak ada gate tes pada pemeriksaan penuh |
| BLOCKED | 1 | Ada temuan pemblokir, perintah gagal, timeout, atau nol tes atau bukti hasil tes tidak dikenali |
| ERROR | 2 | Lingkungan, argumen, atau konfigurasi bermasalah |

`--strict` menaikkan WARN menjadi BLOCKED. Mode JSON menyertakan lokasi, kode aturan, hasil perintah, dan jumlah entri yang dipangkas di `omitted`. Angka exit asli tetap terlihat jika runner melaporkan nol tes dengan exit 0. Timeout memakai exit null. Batas JSON schema v1 adalah **768 byte UTF-8** termasuk newline. JSON ringkas menyertakan `scope` (worktree, staged, base) dan `head` tujuh karakter jika tersedia. Temuan pemblokir dan gate gagal diprioritaskan. Path panjang dipotong di tengah. Ringkasan menghitung seluruh temuan, termasuk entri yang dipangkas. Jika `omitted > 0`, jalankan ulang tanpa `--json` untuk laporan terminal yang lebih lengkap. Durasi gate memakai milidetik. Jika status ERROR, perbaiki masalah lingkungan dan ulangi pemeriksaan. Hasil gate yang sudah selesai tetap dicatat.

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
| NO_TEST_GATE | Eksekusi penuh tanpa gate tes, termasuk repo dokumentasi, menjadi BLOCKED dengan `--strict` | Peringatan |
| TEST_SKIPPED | it.skip, test.only, pytest.mark.skip | Blokir |
| ASSERTION_REMOVED | expect atau assert dihapus | Blokir |
| TRIVIAL_ASSERTION | assert True, expect(1).toBe(1) | Blokir |
| ASSERTION_WEAKENED | assertEqual diganti assertIsNotNone untuk ekspresi sama dalam satu hunk | Peringatan |
| EMPTY_CATCH | catch kosong, return [], except dengan pass | Blokir |
| TYPE_SUPPRESSION | @ts-ignore, as any, as unknown as T, type: ignore, pyright: ignore, noqa | Blokir |
| HARDCODED_MOCK_IN_PROD | objek, array atau fungsi dengan segmen nama mock, fake, stub atau dummy di luar tes | Blokir |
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
- Node menggunakan script typecheck, lint, test melalui packageManager atau lockfile npm, pnpm, Yarn, Bun. Python menggunakan unittest atau pytest serta mypy dan ruff bila terdeteksi. Siapkan alat proyek di PATH.
- Perubahan lokal pada .verdictgate.json memblokir eksekusi. Minta maintainer meninjau dan melakukan commit konfigurasi secara terpisah sebelum memasang hook.

Python dengan bukti unittest tanpa sinyal pytest memuat modul `test_*.py` dan `*_test.py` dari root dan subdirektori. Loader unittest menjalankan grup terpisah untuk akar impor nonpaket dan mencatat `directories`. Folder dependensi, cache dan build umum dilewati. Untuk layout khusus atau discovery kustom gunakan testCommand. Konfigurasi pytest, conftest.py, dependensi atau impor pytest memprioritaskan `pytest -q`. File tes konvensional tanpa impor runner juga memakai pytest.

Gate tes perlu ringkasan positif unittest, pytest, Jest, Vitest, Mocha atau node --test. Exit 0 dengan output kosong atau tidak dikenali memblokir dengan UNVERIFIED_TEST_OUTPUT. Tanpa tes lulus, ZERO_TESTS memblokir. Dalam mode strict, skipped atau expected failures (termasuk xfailed) memblokir sekalipun ada tes lain lulus. Parser menggabungkan ringkasan beberapa suite per gate. Satu suite kosong atau gagal memblokir meski exit akhir 0. Laporan penuh mencatat `suitesDetected` dan `metricStatus` (complete, partial, unknown). Runner menyimpan awal dan akhir log serta baris penting dengan batas memori.

Pola teks yang menyerupai ringkasan runner masih bisa menyesatkan parser. Scanner tidak memblokir semua anotasi `: any` karena banyak proyek lama menggunakannya. Parsing laporan terstruktur, AST multiline, perubahan lintas hunk dan orkestrasi monorepo penuh masih di luar cakupan patch. Lihat [catatan rilis 0.2.1](docs/release-v0.2.1.md).

## Integrasi agen

`init` dan `init --all` memasang tiga adaptor. Pilih flag untuk membatasi perubahan.

| Flag | Tujuan |
| --- | --- |
| --skill | .agents/skills/verdictgate/SKILL.md |
| --agents-md | Blok bertanda di AGENTS.md dan CLAUDE.md |
| --cursor | .cursor/rules/verdictgate.mdc |
| --hook | Tambahan opsional untuk Git pre-commit dengan check --staged --strict |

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
