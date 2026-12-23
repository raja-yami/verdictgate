# VerdictGate 0.2.1

Patch berbasis 878b557. CLI tetap lokal tanpa dependensi runtime tambahan. Tes proyek berjalan dengan izin pengguna. Gunakan hanya pada repo tepercaya.

## Perubahan per temuan

Nomor mengikuti daftar gabungan dalam spesifikasi patch. Nomor audit pertama disertakan bila berbeda.

| ID | Perubahan dan dampak |
| --- | --- |
| VG-001 | Eksekusi penuh dengan `--base` memerlukan checkout bersih. Perubahan konfigurasi lokal dilindungi juga dalam analisis statis. Laporan mencatat status checkout dan sumber eksekusi. |
| VG-002 | Scanner memperluas pemeriksaan assertion, deklarasi tes terakhir, skip, exception kosong dan penekanan tipe. |
| VG-003 | Loader unittest mencakup root, paket dan folder nested tanpa menghitung modul dua kali (audit awal VG-002). |
| VG-004 | Metrik mencakup beberapa suite per gate. Kegagalan dan nol tes tetap memblokir jika exit akhir 0 (audit awal VG-003). |
| VG-005 | Kategori eksplisit menghubungkan mypy dengan typecheck dan ruff dengan lint (audit awal VG-004). |
| VG-006 | NO_TEST_GATE menghasilkan WARN atau BLOCKED dalam strict, termasuk proyek tanpa perubahan kode. |
| VG-007 | Scanner memeriksa penghapusan script test, penetralan exit, runner inline, pelonggaran ESLint dan exclude pada tsconfig. |
| VG-008 | Pola mock berfokus pada segmen nama dan nilai objek, array atau fungsi. Corpus berisi 24 kontrol normal (audit awal VG-005). |
| VG-009 | Redaksi token, pasangan opsi sensitif dan home pada terminal, JSON dan laporan lengkap. |
| VG-010 | Hasil Node yang hanya menunjukkan nama file tanpa kasus nyata ditandai kosong. |
| VG-011 | JSON ringkas memiliki scope dan head pendek jika ada, tetap maksimal 768 byte termasuk LF. |
| VG-012 | Ringkasan dan pesan penting diambil saat proses berjalan, dengan penyimpanan awal dan akhir log. |
| VG-013 | Rollback instalasi tidak menulis ulang target yang gagal ditulis dan tidak berubah. |
| VG-014 | Konflik mode statis dan flag ganda menghasilkan ERROR. |
| VG-015 | Atribut Git memaksa LF untuk template dan executable. |

## Kompatibilitas

Schema v1 tetap berlaku. Konsumen harus menerima properti tambahan, beberapa gate unittest, serta coverage berbasis kategori. Gunakan laporan penuh untuk detail yang terpangkas. CLI menolak audit penuh berbasis commit di checkout kotor. Pemindaian statis tidak menjamin tes lulus.

## Batas

Deteksi berbasis teks bersifat heuristik. Nama kasus Node yang sama dengan path file dapat terklasifikasi kosong. Loader khusus, keluaran nonstandar dan perubahan multiline perlu tinjauan. Redaksi otomatis tidak menjamin seluruh rahasia tertangkap. Anotasi TypeScript `: any` tidak dilarang secara menyeluruh. Performa Git per file (VG-006 audit awal) dan pengujian timeout POSIX lebih luas (VG-016) tetap menjadi pekerjaan lanjutan.
