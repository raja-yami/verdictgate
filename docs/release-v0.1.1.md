# VerdictGate v0.1.1 — Reliability Release

## Verifikasi dan laporan

- Ringkasan schema v1 memuat mode, jumlah temuan, hasil gate, durasi, dan jumlah entri yang dipangkas. Output JSON dibatasi 768 byte. Terminal menampilkan bukti lebih lengkap.
- Deteksi nol tes membedakan kelulusan, kegagalan, dan tes yang dilewati. Konfigurasi formatter Python saja tidak memicu pytest.
- Kesalahan infrastruktur menghasilkan ERROR dengan hasil gate sebelumnya dan detail gate yang gagal.

## Akurasi scanner

- Scanner membaca konteks versi Git untuk mengenali rename, komentar blok, dan docstring. Perubahan indentasi, variabel biasa, serta dokumentasi konfigurasi tidak dianggap pelemahan verifikasi.
- Aturan terpusat membedakan nilai mock literal dari hasil fungsi. Perubahan script verifikasi menjadi perintah kosong, perubahan konfigurasi VerdictGate, dan manipulasi area terkelola dilaporkan.
- Scanner mencatat file yang dilewati karena ukuran atau batas konteks. Gunakan mode strict untuk memblokir peringatan.

## Instalasi dan migrasi

- Installer memvalidasi semua target sebelum penulisan, mengabaikan marker dalam pagar kode dan memulihkan file jika penulisan gagal. Versi CLI berasal dari manifest paket.
- Saat memperbarui dari 0.1.0, tinjau dan cadangkan skill, aturan Cursor dan hook lama sebelum menggantinya. Installer menolak menimpa file khusus yang berbeda. Blok dalam AGENTS.md dan CLAUDE.md dapat diperbarui dengan init.
- Setelah publikasi, jalankan npx verdictgate@0.1.1 init --all --hook di repo tepercaya, lalu npx verdictgate@0.1.1 check --json. Pada monorepo, siapkan script verifikasi di root.
