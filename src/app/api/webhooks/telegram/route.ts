import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { sendMessage, sendTyping, type TelegramUpdate } from '@/lib/telegram/api'
import { parseMessage } from '@/lib/telegram/parse'
import {
  MSG,
  alreadyConnected,
  findProfileByChatId,
  handleConnect,
  handleHistory,
  handleSummary,
  handleParsed,
  subscriptionBlocked,
  type CategoryRow,
} from '@/lib/telegram/handlers'
import { promoActive } from '@/lib/settings'
import { escapeHtml, safeEqual } from '@/lib/security'
import { rateLimitDb } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// Jalur terburuk: typing + LLM (20 dtk) + beberapa query + sendMessage. Beri ruang
// supaya fungsi tidak dibunuh di tengah (Telegram lalu mengirim ulang update).
export const maxDuration = 60

/**
 * POST /api/webhooks/telegram
 *
 * Handler pesan Telegram. Menggantikan jalur lama (VM → OpenClaw → agent LLM
 * yang merangkai command shell → script node → Supabase).
 *
 * Perbedaan penting dari jalur lama:
 * - LLM hanya dipakai untuk mengurai teks bebas menjadi JSON, satu panggilan,
 *   hasilnya divalidasi zod. Ia tidak pernah menyusun balasan, sehingga tidak
 *   bisa mengarang "berhasil dicatat" untuk transaksi yang tidak tersimpan.
 * - Perintah (/start, /connect, /riwayat, /ringkasan, /bantuan) sepenuhnya
 *   deterministik, tidak menyentuh LLM sama sekali.
 * - Tidak ada shell, jadi pesan berisi tanda kutip tidak bisa merusak apa pun.
 * - Service role key tinggal di sini, bukan di VM.
 *
 * Keamanan: Telegram mengirim header secret yang diset saat setWebhook.
 * Request tanpa header yang cocok ditolak.
 *
 * Selalu balas 200 supaya Telegram tidak mengirim ulang update yang sama;
 * kegagalan dilaporkan ke pengguna lewat pesan, bukan lewat status HTTP.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET
  if (!secret || !safeEqual(request.headers.get('x-telegram-bot-api-secret-token') ?? '', secret)) {
    return NextResponse.json({ ok: false }, { status: 401 })
  }

  let update: TelegramUpdate
  try {
    update = await request.json()
  } catch {
    return NextResponse.json({ ok: true })
  }

  const msg = update.message
  const chatId = msg?.chat?.id
  const text = msg?.text?.trim()

  if (!chatId || msg?.from?.is_bot) {
    return NextResponse.json({ ok: true })
  }

  try {
    if (!text) {
      // Foto/stiker/file/suara: jangan didiamkan, beri tahu cara yang benar.
      if (msg?.photo || msg?.document || msg?.voice || msg?.sticker || msg?.caption) {
        await sendMessage(chatId, MSG.mediaUnsupported)
      }
      return NextResponse.json({ ok: true })
    }
    await handleUpdate(chatId, text, update)
  } catch (err) {
    console.error('[telegram] handler error:', err)
    try {
      await sendMessage(chatId, MSG.genericError)
    } catch {
      // Pengguna tidak terjangkau; sudah tercatat di log.
    }
  }

  return NextResponse.json({ ok: true })
}

async function handleUpdate(chatId: number, text: string, update: TelegramUpdate) {
  const db = createAdminClient()

  const [rawCmd, ...rest] = text.split(/\s+/)
  const cmd = rawCmd.toLowerCase().replace(/@[\w_]+$/, '') // buang @namabot
  const arg = rest.join(' ')

  // /start dan /connect tidak butuh profil — justru untuk membuatnya.
  if (cmd === '/start' || cmd === '/connect') {
    if (!arg.trim() || /^(connect|start|mulai)$/i.test(arg.trim())) {
      // /start tanpa kode: sapa pengguna yang sudah terhubung, panduan untuk yang belum.
      const existing = await findProfileByChatId(db, chatId)
      if (existing) return sendMessage(chatId, alreadyConnected(existing))
      return sendMessage(chatId, await handleConnect(db, chatId, arg))
    }
    // Batasi percobaan kode per chat (cegah tebak-tebakan kode).
    if (!(await rateLimitDb(`tg:connect:${chatId}`, 10, 3600))) {
      return sendMessage(chatId, MSG.tooManyConnect)
    }
    await sendTyping(chatId)
    return sendMessage(chatId, await handleConnect(db, chatId, arg))
  }

  if (cmd === '/bantuan' || cmd === '/help') {
    return sendMessage(chatId, MSG.help)
  }

  const profile = await findProfileByChatId(db, chatId)
  // subscriptionBlocked() membaca env promo; promo dari Admin → Pengaturan dicek di sini
  // (dibaca sekali per pesan, hanya jika status user memang diblokir).
  const blocked = async (p: NonNullable<typeof profile>) => subscriptionBlocked(p) && !(await promoActive())
  if (!profile) {
    return sendMessage(chatId, MSG.notConnected)
  }

  if (cmd === '/riwayat') {
    await sendTyping(chatId)
    if (await blocked(profile)) return sendMessage(chatId, MSG.blocked)
    return sendMessage(chatId, await handleHistory(db, profile))
  }

  if (cmd === '/ringkasan') {
    await sendTyping(chatId)
    if (await blocked(profile)) return sendMessage(chatId, MSG.blocked)
    return sendMessage(chatId, await handleSummary(db, profile))
  }

  // Perintah tak dikenal — jangan diteruskan ke LLM sebagai transaksi.
  if (cmd.startsWith('/')) {
    return sendMessage(chatId, `❓ Perintah tidak dikenal.\n\n${MSG.help}`)
  }

  if (await blocked(profile)) {
    return sendMessage(chatId, MSG.blocked)
  }

  // Setiap pesan bebas = 1 panggilan LLM berbayar. Batasi per chat supaya satu
  // user tidak bisa menguras kuota; angka ini jauh di atas pemakaian wajar.
  // Dua jendela: semburan (15/menit) dan total harian (300/hari) per chat.
  const [burstOk, dailyOk] = await Promise.all([
    rateLimitDb(`tg:min:${chatId}`, 15, 60),
    rateLimitDb(`tg:day:${chatId}`, 300, 86_400),
  ])
  if (!burstOk || !dailyOk) {
    return sendMessage(chatId, '⏳ Terlalu banyak pesan dalam waktu singkat. Coba lagi sebentar ya.')
  }

  await sendTyping(chatId)

  // Kategori user (bawaan + kustom) dikirim ke LLM supaya pilihannya dari daftar nyata.
  // Daftar yang sama dipakai lagi saat menyimpan (tanpa query ulang).
  const { data: userCats } = await db
    .from('categories')
    .select('id, name, type, user_id')
    .or(`user_id.is.null,user_id.eq.${profile.id}`)
    .order('name')
  const cats = (userCats ?? []) as CategoryRow[]
  const result = await parseMessage(
    text,
    cats.map((c) => ({ name: c.name, type: c.type, custom: !!c.user_id })),
  )
  if (!result.ok || !result.parsed) {
    console.error('[telegram] parse gagal:', result.error, `(${result.elapsedMs}ms)`)
    if (result.unavailable) {
      await alertOwner(`LLM tidak bisa dipakai: ${result.error ?? 'unknown'}`)
      return sendMessage(chatId, MSG.parserDown)
    }
    return sendMessage(chatId, MSG.cannotParse)
  }

  // Idempotensi: message_id unik per chat, jadi update yang terkirim dua kali
  // tidak menghasilkan transaksi ganda (lihat unique index dedupe_key).
  const dedupeKey = `tg:${chatId}:${update.message?.message_id ?? Date.now()}`

  const reply = await handleParsed(db, profile, result.parsed, text, dedupeKey, cats)
  return sendMessage(chatId, reply)
}

/**
 * Peringatan ke pemilik bot (env TELEGRAM_OWNER_CHAT_ID), maksimal 1x per jam,
 * supaya gangguan LLM (kunci dicabut, kredit habis, provider down) cepat
 * ketahuan — bukan dari keluhan pengguna. Tidak pernah melempar error.
 */
async function alertOwner(problem: string) {
  const owner = Number(process.env.TELEGRAM_OWNER_CHAT_ID)
  if (!owner) return
  try {
    if (!(await rateLimitDb('tg:alert:llm', 1, 3600))) return
    const at = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
    await sendMessage(owner, `🚨 <b>Catetin Duit — bot gangguan</b>\n\n${escapeHtml(problem)}\n\n<i>${at} WIB</i>`)
  } catch (err) {
    console.error('[telegram] alert owner gagal:', err)
  }
}
