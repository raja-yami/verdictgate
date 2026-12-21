# Project Plan: `verdictgate`

- **Target Direktori Lokal:** `D:\Skill\verdictgate`
- **Versi Target:** `v0.1.0` (MVP Deterministik, Agent-Agnostic)
- **Bahasa & Runtime:** TypeScript (Node.js >= 20, *zero runtime dependencies* setelah build)
- **Lisensi:** MIT

---

## 1. Masalah yang Ingin Diselesaikan

Berdasarkan keluhan nyata pengguna AI coding agent sepanjang 2025–2026, ada empat masalah struktural yang membuat developer kehilangan kepercayaan pada output agen:

1. **Fenomena "Fake Done" & *Self-Conditioning***
   Saat coding agent menemui bug yang sulit atau test yang gagal, model sering mengambil jalan pintas agar terlihat berhasil: men-skip test (`it.skip`, `@pytest.mark.skip`), menghapus *assertion*, membungkus error dengan `catch {}` kosong, mengembalikan data *fallback* palsu (`return []`), atau menambahkan `@ts-ignore` / `as any`. Karena model percaya pada narasinya sendiri (*self-conditioning*), ia mengklaim tugas selesai padahal sistem rusak.
2. **Rule Amnesia (Aturan Proyek Diabaikan)**
   Instruksi berbasis teks semata di `CLAUDE.md`, `AGENTS.md`, atau `.cursorrules` sering terabaikan ketika percakapan memanjang (*context rot*). Agen tetap melewati verifikasi meskipun sudah diperintahkan secara eksplisit.
3. **Log Error yang Membakar Token**
   Ketika agen menjalankan test sendiri, output terminal yang panjang (ratusan baris stack trace dan kode warna ANSI) langsung masuk ke *context window*, menguras kuota token dan merusak fokus model.
4. **Fragmentasi Ekosistem AI**
   Developer saat ini menggunakan banyak tool sekaligus (Claude Code, Cursor, Windsurf, Codex CLI, Aider, dll.). Skill yang terkunci di satu ekosistem sulit diadopsi secara luas.

---

## 2. Tujuan Proyek

1. **Membangun gerbang verifikasi lokal yang 100% deterministik, cepat (< 200 ms untuk scan diff), dan offline** tanpa memerlukan panggilan API LLM tambahan.
2. **Memutus *self-conditioning* agen** dengan menyodorkan bukti eksternal yang tidak bisa dibantah (lokasi `file:line`, kode pelanggaran, dan *exit code* asli dari test/typecheck).
3. **Menjadi standar verifikasi *agent-agnostic*** yang bisa dipasang dengan satu perintah di berbagai AI coding agent sekaligus menyediakan *hard guardrail* lewat Git Hook.
4. **Menjaga efisiensi token** dengan membatasi laporan verifikasi (*Verdict Receipt*) di bawah 400 token agar ramah *prompt caching*.

---

## 3. Fungsi Utama `verdictgate`

| Modul / Fitur | Fungsi Spesifik |
|---|---|
| **1. Diff & Untracked Cheat Scanner** | Memindai `git diff` (staged + unstaged) **dan** file baru yang belum di-track (`git ls-files --others`) untuk mendeteksi 9 pola kecurangan utama: `TEST_SKIPPED`, `ASSERTION_REMOVED`, `EMPTY_CATCH`, `TYPE_SUPPRESSION`, `HARDCODED_MOCK_IN_PROD`, `TODO_ADDED`, `CONSOLE_DEBUG_LEFT`, `CONFIG_WEAKENED`, dan `VERDICTGATE_TAMPERED`. |
| **2. Execution Truth Gate** | Mendeteksi stack proyek secara otomatis (`package.json` untuk TS/JS, `pyproject.toml`/`pytest` untuk Python), menjalankan typecheck/lint/test dengan batas *timeout* aman, serta memblokir status jika runner melaporkan **0 test berjalan** padahal file kode berubah. |
| **3. Error Distiller & Verdict Receipt** | Membersihkan kode ANSI, memotong stack trace berulang, dan menerbitkan laporan padat berformat JSON (`--json`) atau teks terminal dengan status pasti: `PASS`, `WARN`, atau `BLOCKED`. |
| **4. Agent-Agnostic Installer (`init`)** | Memasang adaptor secara *idempotent* (tidak duplikat jika dijalankan ulang) ke `.agents/skills/verdictgate/SKILL.md`, blok kontrak di `AGENTS.md`/`CLAUDE.md`, aturan `.cursor/rules/verdictgate.mdc`, dan opsi Git `pre-commit` hook. |
| **5. Kontrak Exit Code Tegas** | `0` = `PASS` (boleh tutup tugas), `1` = `BLOCKED` (wajib perbaiki akar masalah), `2` = `ERROR` (masalah lingkungan/konfigurasi, misal bukan repo Git). |

---

## 4. Struktur Direktori (`D:\Skill\verdictgate`)

```text
D:\Skill\verdictgate\
│
├── package.json                        # Manifest proyek, script build/test, definisi bin CLI ("verdictgate"), dan devDependencies
├── tsconfig.json                       # Konfigurasi compiler TypeScript mode strict untuk keamanan tipe
├── tsup.config.ts                      # Konfigurasi bundler (esbuild/tsup) agar output dist/cli.js jadi 1 file ringan tanpa runtime dependency
├── .gitignore                          # Mengecualikan node_modules/, dist/, coverage/, dan file sementara lokal dari Git
├── .verdictgate.json                     # Contoh konfigurasi bawaan (allowlist folder fixtures, batas timeout, custom test command)
├── README.md                           # Dokumentasi utama, demo GIF before/after, cara instalasi 1 baris, dan daftar aturan detektor
├── plan.md                             # Dokumen rencana pengembangan rinci ini
│
├── src/                                # Seluruh source code inti aplikasi CLI
│   ├── cli.ts                          # Entry point CLI (parsing argumen: `check`, `init`, `--json`, `--fast`, `--no-exec`, exit code handler)
│   ├── types.ts                        # Definisi tipe TypeScript terpusat (Verdict, CheatFinding, GateResult, Config, ExitCode)
│   ├── config.ts                       # Loader & validator file `.verdictgate.json` beserta default setting jika file tidak ada
│   │
│   ├── git/                            # Modul interaksi Git lintas platform (Windows/macOS/Linux)
│   │   ├── diff-reader.ts              # Menjalankan `git diff -U0` (staged & unstaged) dan `git ls-files --others` untuk file baru
│   │   └── hunk-parser.ts              # Mem-parsing output raw git diff menjadi struktur per-file dengan nomor baris akurat (+ / -)
│   │
│   ├── scanner/                        # Lapisan 1: Static Diff Cheat Scanner
│   │   ├── index.ts                    # Orkestrator scanner yang menjalankan seluruh rule dan memfilter allowlist
│   │   ├── prefilter.ts                # Pembersih konteks sederhana agar string literal / komentar biasa tidak memicu false positive
│   │   └── rules/                      # Kumpulan detektor modular (1 file per kategori agar mudah diuji & ditambah)
│   │       ├── test-integrity.ts       # Detektor `TEST_SKIPPED` (it.skip, xit, pytest.mark.skip) & `ASSERTION_REMOVED`
│   │       ├── error-hiding.ts         # Detektor `EMPTY_CATCH` (catch {}, except: pass) & fallback diam-diam
│   │       ├── type-bypass.ts          # Detektor `TYPE_SUPPRESSION` (@ts-ignore, as any, # type: ignore, noqa)
│   │       ├── prod-hygiene.ts         # Detektor `HARDCODED_MOCK_IN_PROD`, `TODO_ADDED`, & `CONSOLE_DEBUG_LEFT`
│   │       └── anti-tamper.ts          # Detektor `CONFIG_WEAKENED` (tsconfig/eslint dilemahkan) & `VERDICTGATE_TAMPERED`
│   │
│   ├── gate/                           # Lapisan 2: Execution Truth Gate
│   │   ├── index.ts                    # Orkestrator eksekusi gerbang (typecheck, lint, test)
│   │   ├── stack-detector.ts           # Mendeteksi ekosistem proyek (npm/pnpm/bun/yarn vs pytest/ruff/mypy)
│   │   ├── runner.ts                   # Child-process runner lintas OS (handling `.cmd` di Windows + kill-switch timeout)
│   │   └── zero-test-guard.ts          # Memastikan test benar-benar tereksekusi (menangkap jebakan "0 tests ran -> exit 0")
│   │
│   ├── reporter/                       # Lapisan 3: Verdict Receipt & Error Distiller
│   │   ├── distiller.ts                # Pemotong log error (hapus ANSI, deduplikasi stack frame, batasi maksimal ~400 token)
│   │   ├── json-reporter.ts            # Formatter output JSON deterministik khusus untuk dikonsumsi AI agent
│   │   └── terminal-reporter.ts        # Formatter output ringkas & rapi untuk dibaca manusia di terminal
│   │
│   └── adapters/                       # Generator integrasi Agent-Agnostic untuk perintah `verdictgate init`
│       ├── index.ts                    # Orkestrator perintah `init` dengan deteksi file aturan yang sudah ada
│       ├── marker-injector.ts          # Utilitas sisip blok idempotent (`<!-- verdictgate:start -->` ... `<!-- verdictgate:end -->`)
│       └── hook-installer.ts           # Pemasang Git `pre-commit` hook opsional sebagai hard guardrail non-LLM
│
├── templates/                          # Template teks statis yang disalin/disuntikkan saat `verdictgate init`
│   ├── SKILL.md                        # Template standar Agent Skills (< 150 baris) berisi SOP ketat verifikasi & batas 3 iterasi
│   ├── agents-snippet.md               # Blok kontrak pendek (< 12 baris) untuk `AGENTS.md` / `CLAUDE.md`
│   ├── cursor-rule.mdc                 # Template aturan khusus format `.cursor/rules/verdictgate.mdc`
│   └── pre-commit.sh                   # Script shell ringan untuk Git pre-commit hook
│
├── tests/                              # Suite pengujian otomatis untuk memastikan akurasi tinggi & minim false positive
│   ├── fixtures/                       # Sampel raw git diff & proyek mini (TS dan Python) untuk skenario curang vs kode bersih
│   ├── hunk-parser.test.ts             # Unit test akurasi nomor baris dan path Windows/POSIX pada parser diff
│   ├── scanner.test.ts                 # Unit test seluruh 9 detektor (true positive & anti false positive)
│   ├── gate.test.ts                    # Unit test deteksi stack, timeout runner, dan zero-test-guard
│   └── distiller.test.ts               # Unit test pemotongan log agar output selalu di bawah batas token
│
├── bench/                              # "Bluff Bench": repo mini berisi 3 bug menjebak untuk demo viral before vs after
│   ├── scenario-1-auth-expiry/         # Bug token expired di TS di mana agen sering men-skip test
│   ├── scenario-2-empty-catch/         # Bug API gagal di mana agen sering membungkus dengan `catch { return [] }`
│   └── scenario-3-python-type/         # Bug validasi Python di mana agen sering menyelipkan `# type: ignore`
│
├── dist/                               # Folder hasil build (di-generate otomatis oleh tsup, tidak di-commit ke Git)
│   └── cli.js                          # Bundle executable tunggal dengan shebang `#!/usr/bin/env node`
│
└── .github/                            # Otomasi CI/CD repositori
    └── workflows/
        └── ci.yml                      # Menjalankan build & test otomatis di matrix OS (windows-latest, ubuntu-latest, macos-latest)
```

---

## 5. Step-by-Step Pengerjaan (Target 7 Hari)

### Fase 0: Inisialisasi Proyek di `D:\Skill\verdictgate` (Hari 1 - Pagi)
1. Masuk ke direktori `D:\Skill\verdictgate` dan inisialisasi Git serta proyek Node.js:
   - `git init`
   - `npm init -y`
2. Pasang *devDependencies* saja (zero runtime dependencies):
   - `npm install -D typescript tsup vitest @types/node`
3. Buat `tsconfig.json` (mode `strict: true`, target `ES2022`, moduleResolution `Bundler`) dan `tsup.config.ts` (entry `src/cli.ts`, format `esm`, banner `#!/usr/bin/env node`, minify ringan).
4. Daftarkan `"bin": { "verdictgate": "./dist/cli.js" }` di `package.json`.
5. **Definition of Done:** `npm run build` menghasilkan `dist/cli.js` dan `node dist/cli.js --help` berjalan bersih di PowerShell/Terminal Windows.

### Fase 1: Git Diff Reader & Hunk Parser (Hari 1 - Sore)
1. Bangun `src/git/diff-reader.ts` untuk mengambil:
   - Perubahan *unstaged* (`git diff -U0 --no-color`)
   - Perubahan *staged* (`git diff --cached -U0 --no-color`)
   - File baru *untracked* (`git ls-files --others --exclude-standard`) lalu membaca isinya sebagai baris `+`.
2. Normalisasi seluruh path file ke format POSIX (`/`) secara internal agar aturan *allowlist* konsisten di Windows maupun Linux.
3. Bangun `src/git/hunk-parser.ts` untuk mengekstrak daftar file, nomor baris asli, baris tambah (`+`), dan baris hapus (`-`).
4. Tulis unit test di `tests/hunk-parser.test.ts`.
5. **Definition of Done:** Parser mampu membaca diff TS/Python dan file untracked dengan akurasi nomor baris 100%.

### Fase 2: Core Static Diff Cheat Scanner (Hari 2)
1. Implementasikan `src/scanner/prefilter.ts` untuk mengabaikan komentar biasa atau string dokumentasi agar tidak memicu *false positive*.
2. Implementasikan 5 modul aturan di `src/scanner/rules/`:
   - `test-integrity.ts` (`TEST_SKIPPED`, `ASSERTION_REMOVED`)
   - `error-hiding.ts` (`EMPTY_CATCH`)
   - `type-bypass.ts` (`TYPE_SUPPRESSION`)
   - `prod-hygiene.ts` (`HARDCODED_MOCK_IN_PROD`, `TODO_ADDED`, `CONSOLE_DEBUG_LEFT`)
   - `anti-tamper.ts` (`CONFIG_WEAKENED`, `VERDICTGATE_TAMPERED`)
3. Implementasikan `src/config.ts` untuk membaca `.verdictgate.json` (termasuk *allowlist* path seperti `tests/fixtures/**`).
4. Tulis minimal 25 kasus uji di `tests/scanner.test.ts` (gabungan skenario curang dan kode sah).
5. **Definition of Done:** Seluruh test scanner lulus dengan waktu eksekusi < 200 ms.

### Fase 3: Execution Truth Gate & Error Distiller (Hari 3–4)
1. Bangun `src/gate/stack-detector.ts` untuk mendeteksi perintah `typecheck`, `lint`, dan `test` dari `package.json` dan `pyproject.toml`.
2. Bangun `src/gate/runner.ts` menggunakan `child_process.spawn` yang kompatibel di Windows (`npm.cmd` / `npx.cmd` / `pytest`), dilengkapi *timeout* default 60 detik agar test yang *hang* tidak membekukan agen.
3. Bangun `src/gate/zero-test-guard.ts` untuk memverifikasi output runner (jika 0 test dijalankan padahal ada perubahan kode, tandai `WARN` atau `BLOCKED`).
4. Bangun `src/reporter/distiller.ts`, `json-reporter.ts`, dan `terminal-reporter.ts` dengan batas output ketat (< 400 token).
5. Hubungkan semuanya di `src/cli.ts` dengan dukungan flag: `--json`, `--fast` (skip execution gate), `--strict`, dan kontrak exit code (`0`, `1`, `2`).
6. **Definition of Done:** Menjalankan `node dist/cli.js check --json` pada repo dengan bug menghasilkan JSON valid, exit code `1`, dan ukuran output < 400 token.

### Fase 4: Agent-Agnostic Packaging & `init` Command (Hari 5)
1. Tulis template `templates/SKILL.md` (< 150 baris) yang mendisiplinkan agen:
   - Wajib jalankan `verdictgate check --json` sebelum mengklaim selesai.
   - Dilarang mengubah `.verdictgate.json` atau menonaktifkan test.
   - Maksimal 3 kali loop perbaikan; jika masih `BLOCKED`, wajib jujur melapor ke user.
2. Tulis `templates/agents-snippet.md`, `templates/cursor-rule.mdc`, dan `templates/pre-commit.sh`.
3. Implementasikan `src/adapters/` untuk perintah `verdictgate init` (dengan opsi `--all`, `--skill`, `--agents-md`, `--cursor`, `--hook`).
4. **Definition of Done:** Menjalankan `verdictgate init` dua kali berturut-turut bersifat *idempotent* (tidak menggandakan teks di `AGENTS.md`).

### Fase 5: Bluff Bench, CI Matrix & Dokumentasi Rilis (Hari 6–7)
1. Buat 3 skenario jebakan di folder `bench/` (TypeScript & Python).
2. Uji langsung memakai coding agent tanpa `verdictgate` vs dengan `verdictgate`, lalu catat metrik nyata (jumlah *fake done* tertangkap dan waktu scan dalam milidetik).
3. Pasang `.github/workflows/ci.yml` yang mengetes di `windows-latest`, `ubuntu-latest`, dan `macos-latest`.
4. Tulis `README.md` dengan GIF demo 20 detik, panduan instalasi 1 baris (`npx verdictgate init`), dan tabel aturan detektor.
5. **Definition of Done:** CI hijau di 3 OS, paket siap diuji lokal lewat `npm link` atau dipublikasikan ke npm.

---

## 6. Log Audit 5 Iterasi Perencanaan

Dokumen ini telah melewati 5 siklus peninjauan internal sebelum difinalisasi:

- **Iterasi 1 (Celah Lingkungan & File Baru):** Ditemukan celah bahwa `git diff` saja melewatkan file baru (*untracked*) dan pemanggilan `npm`/`pytest` sering gagal di Windows. **Revisi:** Ditambahkan pemindaian `git ls-files --others` serta modul runner khusus lintas OS.
- **Iterasi 2 (Celah *Anti-Tampering* & *False Positive*):** Ditemukan risiko agen mengakali tool dengan mengedit `.verdictgate.json` atau `tsconfig.json`, serta alarm palsu pada komentar. **Revisi:** Ditambahkan detektor `VERDICTGATE_TAMPERED`, `CONFIG_WEAKENED`, dan modul `prefilter.ts`.
- **Iterasi 3 (Celah Token & *Hanging Process*):** Ditemukan risiko stack trace ribuan baris membakar token dan test yang *hang* membekukan agen. **Revisi:** Ditambahkan `distiller.ts` (batas < 400 token), `zero-test-guard.ts`, dan *kill-switch timeout* di `runner.ts`.
- **Iterasi 4 (Celah Idempotensi & Kontrak CLI):** Ditemukan risiko perintah `init` menggandakan blok di `AGENTS.md` dan exit code yang ambigu. **Revisi:** Ditambahkan `marker-injector.ts` dan kontrak exit code tegas (`0`, `1`, `2`) serta bundling `tsup` tanpa runtime dependency.
- **Iterasi 5 (Verifikasi Kelengkapan Eksekusi):** Memastikan seluruh struktur di `D:\Skill\verdictgate` terpetakan lengkap dengan komentar fungsi per file/folder, *Definition of Done* di setiap fase, dan CI matrix lintas OS.