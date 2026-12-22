# VerdictGate 0.2.0

Dari baseline 6e79de7, rilis ini menambahkan audit PR dengan `--base`, verifikasi kandidat commit dengan `--staged`, konfigurasi referensi eksternal, serta laporan audit lokal `--report-full`. Gunakan `--version` untuk mencocokkan CLI dengan laporan. JSON standar tetap dibatasi 768 byte. `--all-findings` membuka batas tersebut.

Dua aturan melengkapi sembilan aturan lama. TRIVIAL_ASSERTION memblokir pemeriksaan literal yang selalu lulus. ASSERTION_WEAKENED memperingatkan perubahan dari perbandingan nilai ke pemeriksaan keberadaan atau truthiness. Mode strict memblokir peringatan itu.

## Regresi terukur

| Kasus | v0.1.1 | v0.2.0 |
| --- | --- | --- |
| A, G, H — kontrol, rename dan urutan argumen | PASS | PASS, tanpa temuan |
| B, C — penghapusan assertion | BLOCKED | BLOCKED · ASSERTION_REMOVED |
| D — skip | BLOCKED | BLOCKED · TEST_SKIPPED |
| E — literal | PASS | BLOCKED · TRIVIAL_ASSERTION |
| F — pemeriksaan dangkal | PASS | WARN, strict BLOCKED · ASSERTION_WEAKENED |
| I — index salah, working tree benar | PASS dalam mode default | --staged BLOCKED, lalu PASS setelah git add |

Baseline Windows lulus 111/111. Suite rilis lulus 167/167 dan Bluff Bench mendeteksi TEST_SKIPPED, EMPTY_CATCH, TYPE_SUPPRESSION. Fixture laporan menyimpan sembilan dari sembilan blocker. Tidak ada dependensi runtime paket.

## Batas bukti

Runner unittest dideteksi secara lokal bersama dukungan pytest, Jest, Vitest, Mocha dan node --test. Output tanpa bukti tes lulus diblokir. Mode strict juga menolak skip dan expected failure. Parser mengandalkan teks yang bisa dipalsukan dan hanya membaca bagian akhir log. Ekspresi multiline dan perpindahan lintas hunk bisa terlewat.

--base memerlukan checkout bersih agar gate menguji HEAD. Snapshot index menolak symlink dan tidak memasang dependensi, artefak build atau submodule. Hook baru memeriksa index. Siapkan alat di PATH sebelum memasangnya. PASS hanya mencakup pemeriksaan yang tercatat. Kebenaran semantik tetap memerlukan tinjauan.
