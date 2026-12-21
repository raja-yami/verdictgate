## VerdictGate v0.1.0

VerdictGate memeriksa diff staged, unstaged, dan file baru dengan sembilan aturan. CLI menjalankan typecheck, lint, dan tes lokal serta melaporkan PASS, WARN, atau BLOCKED beserta lokasi temuan dan exit code. Tersedia adaptor untuk agen dan hook pre-commit opsional.

## Instalasi

Gunakan Git, Node.js 20+, dan repo tepercaya. Setelah paket tersedia di npm, jalankan perintah berikut.

```sh
npx verdictgate init --all --hook
npx verdictgate check
npx verdictgate check --json
```

## Verifikasi pra-rilis

Di Linux dengan Node.js 24.24.0, 63 tes Vitest lulus. Ketiga skenario Bluff Bench menghasilkan exit 0 pada tes contoh dan BLOCKED saat diperiksa VerdictGate. Median dari sepuluh proses CLI per skenario adalah 68,9 ms (tes dilewati), 72,2 ms (error API disembunyikan), dan 69,8 ms (pengecekan tipe diabaikan). Waktu dapat berbeda pada perangkat lain.

Pengujian di repo sementara mengonfirmasi dua kali init menghasilkan berkas identik, repo kosong memberi PASS (0), dan it.skip memberi BLOCKED (1).
