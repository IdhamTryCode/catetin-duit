/**
 * Pembungkus tipis Telegram Bot API.
 */

const API = 'https://api.telegram.org'

function token(): string {
  const t = process.env.TELEGRAM_BOT_TOKEN
  if (!t) throw new Error('TELEGRAM_BOT_TOKEN belum diset')
  return t
}

async function call(method: string, payload: unknown, timeoutMs = 10_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${API}/bot${token()}/${method}`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const body = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))
    if (!body?.ok) console.error(`[telegram] ${method} gagal:`, body?.error_code, body?.description)
    return body
  } finally {
    clearTimeout(timer)
  }
}

/** Batas aman panjang pesan (Telegram menolak > 4096 karakter). */
const MAX_LEN = 4000

/** Ubah teks HTML Telegram menjadi teks polos (untuk fallback tanpa parse_mode). */
function htmlToPlain(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}

/** Potong pesan panjang tanpa memutus tag/entity HTML di tengah. */
function clampHtml(text: string): string {
  if (text.length <= MAX_LEN) return text
  // Potong di batas baris supaya tag pembuka-penutup (selalu satu baris) tetap utuh.
  const cut = text.slice(0, MAX_LEN - 20)
  const lastNl = cut.lastIndexOf('\n')
  return (lastNl > 0 ? cut.slice(0, lastNl) : cut) + '\n\n…(terpotong)'
}

/**
 * Kirim pesan dengan format HTML. Semua teks dari pengguna/LLM/DB WAJIB sudah
 * di-escape (lihat `esc` di format.ts). Kalau Telegram tetap menolak format
 * ("can't parse entities"), kirim ulang sekali sebagai teks polos supaya
 * pengguna tidak dibiarkan tanpa balasan.
 */
export async function sendMessage(chatId: number, text: string) {
  const html = clampHtml(text)
  const body = await call('sendMessage', {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  })
  if (!body?.ok && body?.error_code === 400) {
    return call('sendMessage', {
      chat_id: chatId,
      text: htmlToPlain(html),
      disable_web_page_preview: true,
    })
  }
  return body
}

/**
 * Indikator "sedang mengetik". Telegram menampilkannya ~5 detik.
 * Dipanggil sebelum kerja berat supaya bot tidak terasa mati.
 */
export async function sendTyping(chatId: number) {
  try {
    await call('sendChatAction', { chat_id: chatId, action: 'typing' }, 5_000)
  } catch {
    // Indikator mengetik tidak pernah boleh menggagalkan pemrosesan pesan.
  }
}

export interface TelegramUpdate {
  update_id: number
  message?: {
    message_id: number
    chat: { id: number }
    from?: { id: number; is_bot?: boolean; first_name?: string }
    text?: string
    caption?: string
    photo?: unknown[]
    document?: unknown
    voice?: unknown
    sticker?: unknown
    date: number
  }
}
