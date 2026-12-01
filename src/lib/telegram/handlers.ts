/**
 * Handler perintah dan penyimpanan transaksi.
 *
 * Semua fungsi di sini deterministik — tidak ada LLM. Hanya penguraian
 * transaksi bebas yang memakai LLM, dan itu terjadi di `parse.ts`, hasilnya
 * sudah divalidasi zod sebelum sampai ke sini.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Parsed } from './parse'
import { escapeHtml as esc } from '@/lib/security'

/**
 * Semua balasan bot dikirim dengan parse_mode HTML (lihat api.ts). Teks apa pun
 * yang berasal dari pengguna, LLM, atau database WAJIB lewat `esc()`; markup
 * hanya <b>, <i>, <code> di template tetap.
 */

/** Potong teks panjang untuk balasan (deskripsi bisa sampai 500 karakter). */
function short(text: string, max = 80): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

/** Kategori yang dipakai saat menyimpan transaksi. */
export interface CategoryRow {
  id: string
  name: string
  type: string
  user_id: string | null
}

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://catetin-duit.vercel.app'
const BLOCKED_STATUSES = ['trial_expired', 'cancelled']
// Samakan dengan konstanta aplikasi (src/lib/constants.ts): satu saklar,
// satu nama. Kalau berbeda, promo aktif di web tapi bot tetap memblokir.
const FREE_PROMO = process.env.NEXT_PUBLIC_FREE_PROMO === 'true'
const TZ = process.env.USER_DEFAULT_TIMEZONE || 'Asia/Jakarta'

const CODE_RE = /^[A-Z0-9]{6}$/
/** Kata dari deep link lama `t.me/bot?start=connect` — bukan kode. */
const NOT_A_CODE = new Set(['CONNECT', 'START', 'MULAI'])

export interface Profile {
  id: string
  full_name: string | null
  subscription_status: string
  trial_ends_at?: string | null
  telegram_chat_id?: number | null
}

export function formatRupiah(amount: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(amount)
}

export function todayInTz(tz: string = TZ): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

export function addDaysToYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() + delta)
  return [
    dt.getUTCFullYear(),
    String(dt.getUTCMonth() + 1).padStart(2, '0'),
    String(dt.getUTCDate()).padStart(2, '0'),
  ].join('-')
}

function dateLabel(offset: number | undefined): string | null {
  if (offset === undefined || offset === 0) return null
  if (offset === -1) return 'kemarin'
  if (offset === -7) return 'minggu lalu'
  return `${-offset} hari lalu`
}

/** "2026-10-02" -> "2 Okt 2026" (tanpa pergeseran zona waktu). */
function formatYmdLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('id-ID', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  })
}

export function subscriptionBlocked(profile: Profile, now: Date = new Date()): boolean {
  if (FREE_PROMO) return false
  if (BLOCKED_STATUSES.includes(profile.subscription_status)) return true
  // Trial yang sudah lewat tapi belum diubah cron harian (jalan 08:00 WIB, atau gagal)
  // tetap diblokir, sama seperti di web.
  return (
    profile.subscription_status === 'trial' &&
    !!profile.trial_ends_at &&
    new Date(profile.trial_ends_at).getTime() < now.getTime()
  )
}

export const MSG = {
  notConnected:
    `❌ Akun Telegram kamu belum terhubung.\n\n` +
    `Daftar di: ${APP_URL}/register\n` +
    `Lalu hubungkan di: ${APP_URL}/dashboard/telegram`,
  blocked:
    `🔒 Langganan kamu sudah berakhir.\n\n` +
    `Perpanjang Premium di:\n${APP_URL}/dashboard/subscription`,
  welcome:
    `Halo! 👋 Selamat datang di <b>Catetin Duit</b>.\n\n` +
    `Untuk menghubungkan akun:\n` +
    `1. Daftar atau login di: ${APP_URL}/register\n` +
    `2. Buka halaman Telegram di dashboard\n` +
    `3. Salin kode 6 karakter yang muncul\n` +
    `4. Kirim ke sini: <code>/connect KODE_KAMU</code>\n\n` +
    `Belum punya akun? Daftar gratis di: ${APP_URL}/register`,
  badCode:
    `❌ Kode harus 6 karakter (huruf & angka).\n\n` +
    `Ambil kode baru di: ${APP_URL}/dashboard/telegram`,
  help:
    `📖 <b>Panduan Catetin Duit</b>\n\n` +
    `Catat keuangan cukup dengan chat biasa!\n\n` +
    `📌 <b>Cara Mencatat:</b>\n` +
    `• Pengeluaran: <i>beli makan siang 35rb</i>\n` +
    `• Pemasukan: <i>terima bayaran client 2jt</i>\n` +
    `• Beberapa: <i>beli bensin 50rb dan dapat gofood 500rb</i>\n\n` +
    `📊 <b>Perintah:</b>\n` +
    `/riwayat — 5 transaksi terakhir\n` +
    `/ringkasan — Ringkasan keuangan bulan ini\n` +
    `/bantuan — Panduan ini\n` +
    `/connect KODE — Hubungkan ulang akun\n\n` +
    `🌐 <b>Dashboard Web:</b>\n${APP_URL}/dashboard\n\n` +
    `💡 <b>Tips:</b>\n` +
    `• Bot paham singkatan: rb = ribu, jt = juta\n` +
    `• Bisa catat beberapa transaksi sekaligus\n` +
    `• Edit & hapus tersedia di dashboard web`,
  genericError: '❌ Terjadi kesalahan. Coba lagi beberapa saat.',
  cannotParse:
    'Hmm, aku tidak bisa mendeteksi transaksi dari pesan itu.\n\n' +
    'Coba tulis seperti: <i>beli kopi 25rb</i> atau <i>gajian 5 juta</i>.',
  /** Layanan pengurai (LLM) sedang tidak bisa dihubungi — bukan salah pengguna. */
  parserDown:
    '⚠️ Bot sedang gangguan sebentar, pesanmu belum tercatat.\n\n' +
    'Coba kirim ulang beberapa menit lagi, atau catat lewat dashboard:\n' +
    `${APP_URL}/dashboard/transactions`,
  mediaUnsupported:
    '📷 Maaf, aku belum bisa membaca foto, stiker, file, atau pesan suara.\n\n' +
    'Ketik saja transaksinya, misalnya: <i>beli kopi 25rb</i>',
  tooManyConnect:
    '⏳ Terlalu banyak percobaan menghubungkan akun. Coba lagi dalam 1 jam.',
}

/** Balasan /start untuk chat yang sudah terhubung. */
export function alreadyConnected(profile: Profile): string {
  const name = profile.full_name ? esc(profile.full_name.split(' ')[0]) : 'Kamu'
  return (
    `Halo ${name}! 👋 Telegram ini sudah terhubung ke <b>Catetin Duit</b>.\n\n` +
    `Langsung kirim transaksi, misalnya <i>beli kopi 25rb</i>.\n\n` +
    MSG.help
  )
}

export async function findProfileByChatId(
  db: SupabaseClient,
  chatId: number,
): Promise<Profile | null> {
  // limit(1) bukan single(): kalau sampai ada dua profil dengan chat_id sama,
  // kita ingin tetap melayani, bukan melempar "multiple rows".
  const { data } = await db
    .from('profiles')
    .select('id, full_name, subscription_status, trial_ends_at, telegram_chat_id')
    .eq('telegram_chat_id', chatId)
    .is('deleted_at', null)
    .limit(1)
  return data?.[0] ?? null
}

// ── /connect ────────────────────────────────────────────────────────────────

export async function handleConnect(
  db: SupabaseClient,
  chatId: number,
  rawCode: string,
): Promise<string> {
  const code = rawCode.toUpperCase().trim()

  if (!code || NOT_A_CODE.has(code)) return MSG.welcome
  if (!CODE_RE.test(code)) return MSG.badCode

  const { data: rows } = await db
    .from('connect_codes')
    .select('id, user_id, attempt_count, expires_at, used_at')
    .eq('code', code)
    .limit(1)

  const cc = rows?.[0]
  if (!cc) return `❌ Kode tidak valid.\n\nBuat kode baru di: ${APP_URL}/dashboard/telegram`

  const bump = async () => {
    await db
      .from('connect_codes')
      .update({ attempt_count: (cc.attempt_count ?? 0) + 1 })
      .eq('id', cc.id)
  }

  if ((cc.attempt_count ?? 0) >= 5) {
    return `❌ Kode terkunci karena terlalu banyak percobaan gagal.\n\nBuat kode baru di: ${APP_URL}/dashboard/telegram`
  }
  if (cc.used_at) {
    await bump()
    return `❌ Kode sudah pernah digunakan.\n\nBuat kode baru di: ${APP_URL}/dashboard/telegram`
  }
  if (new Date(cc.expires_at) < new Date()) {
    await bump()
    return `❌ Kode sudah kadaluarsa.\n\nBuat kode baru di: ${APP_URL}/dashboard/telegram`
  }

  const { data: profiles } = await db
    .from('profiles')
    .select('id, full_name, subscription_status, trial_ends_at, telegram_chat_id')
    .eq('id', cc.user_id)
    .limit(1)

  const profile = profiles?.[0]
  if (!profile) {
    await bump()
    return '❌ Akun tidak ditemukan. Pastikan kamu sudah terdaftar di web.'
  }

  if (profile.telegram_chat_id && profile.telegram_chat_id !== chatId) {
    await bump()
    return `⚠️ Akun ini sudah terhubung dengan Telegram lain.\nPutuskan koneksi lama di: ${APP_URL}/dashboard/settings`
  }

  // Arah sebaliknya: chat ini sudah dipakai akun web lain.
  const { data: others } = await db
    .from('profiles')
    .select('id')
    .eq('telegram_chat_id', chatId)
    .neq('id', profile.id)
    .limit(1)

  if (others && others.length > 0) {
    await bump()
    return `⚠️ Telegram ini sudah terhubung ke akun Catetin Duit yang lain.\n\nPutuskan dulu di: ${APP_URL}/dashboard/settings`
  }

  // Tandai kode terpakai SECARA ATOMIK sebelum menautkan profil: dua /connect
  // bersamaan dengan kode yang sama hanya bisa dimenangkan satu.
  const { data: claimed, error: claimErr } = await db
    .from('connect_codes')
    .update({ used_at: new Date().toISOString() })
    .eq('id', cc.id)
    .is('used_at', null)
    .select('id')
  if (claimErr) return MSG.genericError
  if (!claimed || claimed.length === 0) {
    return `❌ Kode sudah pernah digunakan.\n\nBuat kode baru di: ${APP_URL}/dashboard/telegram`
  }

  const { error } = await db
    .from('profiles')
    .update({ telegram_chat_id: chatId, updated_at: new Date().toISOString() })
    .eq('id', profile.id)

  if (error) {
    // Kembalikan kode supaya pengguna bisa mencoba lagi dengan kode yang sama.
    await db.from('connect_codes').update({ used_at: null }).eq('id', cc.id)
    return MSG.genericError
  }

  const name = profile.full_name ? esc(profile.full_name.split(' ')[0]) : 'Kamu'
  const trialEnd = profile.trial_ends_at
    ? new Date(profile.trial_ends_at).toLocaleDateString('id-ID', {
        day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ,
      })
    : '-'

  return (
    `Halo ${name}! 🎉 Akun berhasil terhubung ke <b>Catetin Duit</b>.\n\n` +
    `Sekarang kamu bisa langsung catat keuangan:\n\n` +
    `📌 <b>Cara Pakai:</b>\n` +
    `• Pengeluaran: <i>beli makan siang 35rb</i>\n` +
    `• Pemasukan: <i>gajian 5 juta</i>\n\n` +
    `📊 <b>Perintah:</b>\n` +
    `/riwayat — Transaksi terakhir\n` +
    `/ringkasan — Ringkasan bulan ini\n` +
    `/bantuan — Panduan lengkap\n\n` +
    (profile.subscription_status === 'trial' ? `🗓️ Trial aktif hingga: <b>${trialEnd}</b>\n` : '') +
    `Dashboard: ${APP_URL}/dashboard`
  )
}

// ── /riwayat ────────────────────────────────────────────────────────────────

export async function handleHistory(db: SupabaseClient, profile: Profile): Promise<string> {
  const { data, error } = await db
    .from('transactions')
    .select('id, type, amount, description, transaction_date, categories(name)')
    .eq('user_id', profile.id)
    .is('deleted_at', null)
    .order('transaction_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(5)

  if (error) return MSG.genericError
  if (!data || data.length === 0) {
    return `📭 Belum ada transaksi yang dicatat.\n\nMulai dengan kirim pesan seperti:\n<i>beli kopi 25rb</i> atau <i>gajian 5 juta</i>`
  }

  const lines = data.map((tx) => {
    const emoji = tx.type === 'income' ? '📈' : '📉'
    const cat = (tx.categories as { name?: string } | null)?.name || 'Lainnya'
    // transaction_date = 'yyyy-MM-dd' (tanpa jam) → format sebagai UTC supaya tidak bergeser.
    const date = new Date(`${tx.transaction_date.slice(0, 10)}T00:00:00Z`).toLocaleDateString('id-ID', {
      day: 'numeric', month: 'short', timeZone: 'UTC',
    })
    return `${emoji} <b>${esc(short(tx.description ?? '-'))}</b>\n   ${formatRupiah(tx.amount)} · ${esc(cat)} · ${date}`
  })

  return (
    `📋 <b>5 Transaksi Terakhir</b>\n\n` +
    lines.join('\n\n') +
    `\n\nLihat semua: ${APP_URL}/dashboard/transactions`
  )
}

// ── /ringkasan ──────────────────────────────────────────────────────────────

export async function handleSummary(db: SupabaseClient, profile: Profile): Promise<string> {
  const today = todayInTz()
  const [year, month] = today.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const start = `${year}-${String(month).padStart(2, '0')}-01`
  const end = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
  const monthName = new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('id-ID', {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  })

  const { data, error } = await db
    .from('transactions')
    .select('type, amount, categories(name)')
    .eq('user_id', profile.id)
    .is('deleted_at', null)
    .gte('transaction_date', start)
    .lte('transaction_date', end)

  if (error) return MSG.genericError
  if (!data || data.length === 0) {
    return `📊 <b>Ringkasan ${monthName}</b>\n\nBelum ada transaksi bulan ini.\n\nMulai catat dengan kirim pesan seperti:\n<i>beli kopi 25rb</i>`
  }

  let income = 0
  let expense = 0
  const byCat: Record<string, number> = {}

  for (const tx of data) {
    if (tx.type === 'income') {
      income += tx.amount
    } else {
      expense += tx.amount
      const cat = (tx.categories as { name?: string } | null)?.name || 'Lainnya'
      byCat[cat] = (byCat[cat] || 0) + tx.amount
    }
  }

  const net = income - expense
  const top = Object.entries(byCat)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([n, a]) => `   • ${esc(n)}: ${formatRupiah(a)}`)
    .join('\n')

  return (
    `📊 <b>Ringkasan ${monthName}</b>\n\n` +
    `💰 Pemasukan: <b>${formatRupiah(income)}</b>\n` +
    `💸 Pengeluaran: <b>${formatRupiah(expense)}</b>\n` +
    `${net >= 0 ? '📈' : '📉'} Net Cashflow: <b>${formatRupiah(net)}</b>\n\n` +
    (top ? `📂 <b>Pengeluaran Terbesar:</b>\n${top}\n\n` : '') +
    `Total transaksi: ${data.length}\n` +
    `Dashboard lengkap: ${APP_URL}/dashboard`
  )
}

// ── simpan transaksi / buat kategori ────────────────────────────────────────

export async function handleParsed(
  db: SupabaseClient,
  profile: Profile,
  parsed: Parsed,
  rawMessage: string,
  dedupeKey: string,
  categories?: CategoryRow[],
): Promise<string> {
  if (parsed.action === 'non_financial') return esc(parsed.message)

  if (parsed.action === 'create_category') {
    const name = parsed.name.trim()
    // ilike tanpa wildcard: escape % dan _ supaya "a_b" tidak cocok dengan "axb".
    const { data: existing } = await db
      .from('categories')
      .select('id, name')
      .ilike('name', name.replace(/[\\%_]/g, (c) => `\\${c}`))
      .or(`user_id.is.null,user_id.eq.${profile.id}`)
      .limit(1)

    if (existing && existing.length > 0) {
      return `ℹ️ Kategori <b>${esc(existing[0].name)}</b> sudah ada di daftarmu.`
    }

    const { error } = await db.from('categories').insert({
      user_id: profile.id,
      name,
      type: parsed.type,
      icon: parsed.icon || null,
      is_default: false,
    })

    if (error) return '❌ Gagal menambahkan kategori. Coba lagi ya.'
    return `✅ Kategori <b>${esc(`${parsed.icon ? parsed.icon + ' ' : ''}${name}`)}</b> berhasil ditambahkan!`
  }

  const today = todayInTz()
  const saved: Array<{ text: string }> = []
  let duplicates = 0

  // Kategori bawaan + milik user. Route sudah mengambilnya untuk prompt LLM;
  // query ulang hanya jika tidak diberikan.
  const allCats: CategoryRow[] =
    categories ??
    ((
      await db
        .from('categories')
        .select('id, name, type, user_id')
        .or(`user_id.is.null,user_id.eq.${profile.id}`)
    ).data as CategoryRow[] | null) ??
    []
  const resolveCategory = (name: string, type: 'income' | 'expense') => {
    const fits = (allCats ?? []).filter((c) => c.type === type || c.type === 'both')
    const wanted = name.trim().toLowerCase()
    // Nama dari LLM harus ada DAN sesuai jenis transaksi; kustom menang atas bawaan.
    const exact = fits.filter((c) => c.name.toLowerCase() === wanted).sort((a, b) => Number(!!b.user_id) - Number(!!a.user_id))[0]
    if (exact) return exact
    // Tidak cocok → jangan simpan tanpa kategori; pakai "… Lain" sesuai jenis.
    const fallback = type === 'income' ? 'pemasukan lain' : 'pengeluaran lain'
    return fits.find((c) => c.name.toLowerCase() === fallback) ?? null
  }

  for (let i = 0; i < parsed.transactions.length; i++) {
    const tx = parsed.transactions[i]
    const date =
      tx.transaction_date ??
      (tx.date_offset !== undefined ? addDaysToYmd(today, tx.date_offset) : today)

    const category = resolveCategory(tx.category, tx.type)

    const { error } = await db.from('transactions').insert({
      user_id: profile.id,
      type: tx.type,
      amount: tx.amount,
      category_id: category?.id ?? null,
      description: tx.description,
      source: 'telegram',
      raw_message: rawMessage,
      ai_confidence: tx.confidence,
      needs_review: tx.confidence < 0.7 || tx.review,
      transaction_date: date,
      dedupe_key: `${dedupeKey}:${i}`,
    })

    if (error && error.code !== '23505') {
      console.error('[telegram] insert gagal:', error.message)
      continue
    }
    // 23505 = unique_violation → update Telegram terkirim ulang (mis. timeout).
    // Transaksinya SUDAH tersimpan: tetap tampilkan sebagai tercatat, jangan
    // bilang gagal — kalau tidak, pengguna mengetik ulang dan tercatat dobel.
    if (error) duplicates++

    // Selalu sebut tanggalnya kalau bukan hari ini, supaya user bisa langsung
    // melihat (dan mengoreksi) bila tanggal yang ditangkap keliru.
    const label = date === today ? null : dateLabel(tx.date_offset) ?? formatYmdLabel(date)
    saved.push({
      text:
        `${tx.type === 'income' ? '📈' : '📉'} <b>${esc(short(tx.description))}</b> — ${formatRupiah(tx.amount)}\n` +
        `   <i>${esc(category?.name ?? tx.category)}</i>${label ? ` · ${label}` : ''}` +
        (tx.review ? ' · ⚠️ cek lagi' : ''),
    })
  }

  if (saved.length === 0) {
    return '❌ Gagal menyimpan transaksi. Coba lagi ya.'
  }

  const plural = saved.length > 1 ? `${saved.length} transaksi` : 'Transaksi'
  const head =
    duplicates === saved.length ? `✅ ${plural} sudah tercatat sebelumnya.` : `✅ ${plural} berhasil dicatat!`
  let reply = `${head}\n\n` + saved.map((s) => s.text).join('\n\n')

  if (parsed.action === 'save_transactions' && parsed.clarification) {
    reply += `\n\n❓ ${esc(parsed.clarification)}`
  } else {
    reply += `\n\nLihat semua: ${APP_URL}/dashboard/transactions`
  }

  return reply
}
