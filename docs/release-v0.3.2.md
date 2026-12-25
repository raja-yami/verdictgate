# VerdictGate 0.3.2

Kandidat patch ini mempertahankan format JSON v1 dengan batas 768 byte UTF-8 termasuk LF, schema 2, dan eksekusi lokal tanpa dependensi runtime.

## Perubahan dari re-audit

- **N1.** Perubahan skrip test, check, lint dan typecheck diperiksa untuk mendeteksi penambahan perintah yang menutupi kegagalan atau filter yang mempersempit suite. Pengalihan stderr dan rantai sukses biasa tetap diizinkan.
- **N2.** Batas baris stdout dan stderr dipertahankan saat sumber keluaran berganti. Kegagalan TAP di stderr tetap terbaca walaupun stdout berakhir tanpa newline.
- **N3.** Perubahan manifest bawaan maupun kustom di dalam diff memblokir pemeriksaan. Tinjau perubahan baseline secara terpisah setelah menjalankan `manifest update`. Manifest yang diwajibkan melalui `manifest.enforce` atau `--check-manifest` harus tersedia, terbaca dan valid.
- **N4.** Pemindai membandingkan jumlah assertion per nama tes pada hasil parse struktural. Pemindahan assertion ke helper di luar tes tetap terdeteksi saat Git mempertahankan baris tersebut sebagai konteks.
- **N6.** Perubahan di cache dalam direktori src, lib dan app ikut memengaruhi kesegaran bukti. Cache biasa di tingkat paket tetap dikecualikan.
- **N7.** Atribut Git mengunci akhir baris LF pada sumber dan berkas teks paket npm.
- **N8.** Hasil TAP dengan jumlah titik tes tingkat teratas di bawah plan ditandai parsial. Pemindai juga mengenali variasi skip dan fails, supresi Biome, callback catch kosong dan penanganan exception Python dengan elipsis.

## Batas perlindungan

N5 ditunda ke 0.4.0. Penghentian proses saat timeout belum menjamin seluruh turunan yang melepaskan diri melalui double-fork di Windows ikut berhenti. Integrasi Windows Job Object dan pengujian pada Windows masih diperlukan.

Pemindai tidak menganggap parameter TypeScript bertipe `: any` atau perbandingan negatif seperti `expect(x).not.toBe(999999)` sebagai pelanggaran tersendiri. Keduanya dapat sah. Pemeriksaan skrip memakai pola statis dan tidak menafsirkan seluruh tata bahasa shell. Periksa perubahan baseline dan perintah runner secara manual sebelum menerima hasil.

Untuk verifikasi lokal, jalankan `npm run build`, `npm run typecheck`, `npm test`, lalu `node dist/cli.js check --strict` dari checkout bersih.
