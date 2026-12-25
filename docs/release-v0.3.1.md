# VerdictGate 0.3.1

Rilis ini menindaklanjuti audit white-box dan red-team atas 0.3.0. CLI tetap berjalan lokal pada Node.js 20 atau lebih baru tanpa dependensi runtime. JSON v1 tetap dibatasi 768 byte UTF-8 termasuk baris baru terakhir.

## Keamanan dan bukti eksekusi

- Perubahan konfigurasi terdeteksi meskipun kapitalisasi nama file berbeda. Pemeriksaan jalur gate memperhitungkan pemisah Windows, UNC dan tujuan nyata symlink.
- Buffer log menjaga urutan keluaran agar ringkasan dan kegagalan tidak terduplikasi. Parser menangani entitas XML numerik yang tidak valid dan kesalahan saat proses gate berakhir.
- Redaksi mencakup rahasia dan jalur privat pada laporan, termasuk identitas tes. Kesalahan CLI dengan schema 2 tetap menggunakan struktur schema 2. Temuan duplikat disaring sebelum dihitung.
- Pola glob dengan `**/` menghormati batas direktori. Pemeriksaan perubahan kebijakan dan kesegaran bukti memperketat deteksi konfigurasi yang melemahkan pemeriksaan.

## Pemindaian perubahan tes

Pencocokan assertion mempertimbangkan fungsi tes asal. Pemindahan pemeriksaan ke tes lain, perbandingan dengan ekspresi yang sama, blok catch tanpa efek dan return tanpa syarat sebelum assertion kini diperiksa. Lexer menangani literal regex, ekspresi dalam template, komentar lint multibaris serta bentuk assertion Python.

`CONDITIONAL_ASSERTION` memperingatkan jika assertion bergantung pada kondisi lingkungan seperti `process.env.CI` atau `os.getenv("CI")`. Mode `--strict` memblokir peringatan ini. Periksa apakah tes tetap menguji perilaku yang diperlukan di luar CI.

## Parser dan manifest

JUnit membaca karakter > di dalam atribut dan menghindari hitungan ganda suite bersarang. TAP 13 dan 14 memisahkan stream, menerima deskripsi tanpa tanda hubung, memeriksa indentasi YAML dan mengabaikan posisi baris serta kolom dalam ID lokasi.

Gate tes yang hilang atau tanpa ID memicu laporan seluruh ID acuannya yang hilang. Pembaruan manifest keluar dengan kode 2 bila gate tes gagal atau tidak memberikan ID. Setelah migrasi, tinjau perubahan ID TAP sebelum menerima hasil `verdictgate manifest update`.

## Workspace dan Git

Manifest dekoratif dan jalur yang dikecualikan tidak membentuk paket baru. Cakupan wildcard mengikuti filter jalur per paket dan memperhitungkan kategori wajib. Bila semua gate tersaring, periksa peringatan dan nilai `coverage.complete`. Schema 2 mencatat submodule di worktree, indeks dan rentang commit.

Pemeriksaan blob besar menggunakan sampel awal 8 KiB untuk mendeteksi byte NUL. Rename disertai pemformatan mempertahankan pasangan baris kecuali pada jalur lama yang dilindungi. File yang dikecualikan tidak menambah peringatan akibat batas ukuran.

Batas waktu untuk pengujian repositori ini naik menjadi 180 detik. Pemindaian masih bersifat struktural. Tinjau helper dinamis dan sintaks yang ambigu secara manual.
