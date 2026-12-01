# Runbook — operasional Catetin Duit

Catatan operasional produksi. Riwayat lama (OpenClaw, insiden OOM 26 Sep 2026)
ada di riwayat git folder ini sebelum 28 Sep 2026.

## Arsitektur

```
Telegram → webhook → Vercel /api/webhooks/telegram
   ├─ /start /connect /riwayat /ringkasan /bantuan → kode biasa, tanpa LLM
   └─ teks bebas → 1× panggilan LLM (JSON) → validasi zod → Supabase

Vercel Cron (01:00 UTC / 08:00 WIB) → /api/cron/daily
   ├─ pengingat trial H-3/H-1 (email)            ┐ dilewati saat
   ├─ trial lewat → trial_expired (email)        ┘ FREE_PROMO aktif
   ├─ pengingat Premium H-3/H-1 (email)
   └─ premium lewat → grace_period (3 hari) → cancelled
```

Bot memblokir status `trial_expired` dan `cancelled`, juga `trial` yang
`trial_ends_at`-nya sudah lewat walau cron belum jalan (kecuali promo aktif).
Web tetap bisa dibuka, dengan akses terbatas.

Balasan bot memakai `parse_mode: HTML`; semua teks dari pengguna/LLM/DB di-escape.
Kalau Telegram tetap menolak format, pesan dikirim ulang sebagai teks polos.

### Alert gangguan LLM

Set env opsional `TELEGRAM_OWNER_CHAT_ID` (chat id pemilik, angka) di Vercel.
Saat LLM tidak bisa dipakai (kunci dicabut, kredit habis, provider down,
timeout), pengguna mendapat pesan "bot sedang gangguan" — bukan "pesan tidak
dimengerti" — dan pemilik mendapat alert Telegram maksimal 1x per jam.

## VM (opsional, di luar jalur produksi)

VM hanya menjalankan pemeliharaan. Kalau VM mati, pengguna tetap terlayani.
Script ada di `scripts/`, dipasang di VM pada `~/openclaw/catetin-duit-agent/`
dengan `.env` berisi variabel dari `.env.example`.

```
0  3 * * *  scripts/keepalive-supabase.sh   # jaga Supabase free-tier (juga ada GitHub Action)
0  4 * * *  scripts/rotate-logs.sh          # rotasi log
*/10 * * * * scripts/healthcheck.sh         # pantau webhook, alert ke Telegram owner
```

`healthcheck.sh` memeriksa: webhook terdaftar tanpa error, antrean tidak
menumpuk, endpoint webhook membalas 401 untuk request tanpa secret, dan
Supabase terjangkau. Alert di-throttle 1 jam per jenis masalah.
Jalankan manual: `bash scripts/healthcheck.sh` (exit 0 = sehat).

## Webhook Telegram

```bash
# Secret lewat header (jangan di URL — URL tercatat di log & history shell)
AUTH="Authorization: Bearer $CRON_SECRET"
URL=https://www.catetinduit.de/api/webhooks/telegram/setup

curl -X POST   -H "$AUTH" "$URL"          # daftarkan (pesan yang antre TIDAK dibuang)
curl -X POST   -H "$AUTH" "$URL?drop=1"   # daftarkan + buang antrean lama
curl           -H "$AUTH" "$URL"          # cek status
curl -X DELETE -H "$AUTH" "$URL"          # hapus = bot BERHENTI menjawab
```

Token bot Telegram tidak kedaluwarsa, tapi langsung mati bila di-revoke di
@BotFather. Setelah ganti token atau `TELEGRAM_WEBHOOK_SECRET` di Vercel:
redeploy, lalu jalankan POST di atas lagi.

Tes cepat setelah deploy: kirim `/bantuan`, `/riwayat`, `beli kopi 25rb` ke bot.

## Cron harian

Terdaftar lewat `vercel.json` → Vercel → Settings → Cron Jobs. Tombol **Run**
untuk menjalankan manual; hasilnya di Logs, cari `[cron/daily]`.
Tanpa `CRON_SECRET` di env Vercel, panggilan cron ditolak 401.

**Jangan jalankan `/api/cron/daily` dari laptop.** `.env.local` biasanya tidak
berisi `NEXT_PUBLIC_FREE_PROMO`, sehingga cron lokal mengubah status user di
database produksi dan mengirim email sungguhan.

## Panel admin (/admin)

- **Users** → filter status, akan habis ≤3 hari, Telegram. **Kelola** membuka
  detail user: catat pembayaran manual (Premium +N bulan, opsional email
  konfirmasi), perpanjang trial, set Premium sampai tanggal, ubah status/role,
  putuskan Telegram, reset kode connect (buka kunci & batas 3/jam).
- **Pembayaran** → semua pembayaran (tabel `payments`) + riwayat aksi admin
  (tabel `audit_logs`).
- **Broadcast** → pengumuman ke user via bot dan/atau email, per segmen status.
- **Sistem** → status webhook, run cron terakhir, chat per hari & perkiraan biaya LLM.
- **Pengaturan** → promo (+ tanggal berakhir), harga Premium, masa tenggang.
  Berlaku langsung tanpa redeploy. Butuh migrasi `20260928_app_settings.sql`.

## Promo gratis

Diatur dari **Admin → Pengaturan** (bisa diberi tanggal berakhir otomatis).
Env `NEXT_PUBLIC_FREE_PROMO=true` di Vercel tetap ada sebagai saklar darurat
yang selalu menang; biarkan `false` supaya pengaturan admin yang berlaku.
Saat promo berakhir, run cron berikutnya menandai trial yang sudah lewat
sebagai `trial_expired` dan mengirim email ke mereka sekaligus.

## Aktivasi Premium manual (pembayaran via WhatsApp)

Admin → Users → Kelola → **Catat & aktifkan Premium**. Pembayaran tercatat di
`payments`, Premium diperpanjang dari tanggal berakhir yang masih berjalan.
