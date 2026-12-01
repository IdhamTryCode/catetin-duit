import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/utils/supabase/admin'
import {
  sendTrialReminderEmail,
  sendTrialExpiredEmail,
  sendPremiumExpiringEmail,
} from '@/lib/email'
import { TRIAL_REMINDER_DAYS, PREMIUM_REMINDER_DAYS } from '@/lib/constants'
import { getSettings, isPromoActive, saveSetting } from '@/lib/settings'
import { safeEqual } from '@/lib/security'
import { todayYmd } from '@/lib/dates'

// Banyak email dikirim berurutan dengan jeda; beri waktu cukup (Vercel Fluid: maks 300 dtk di Hobby).
export const maxDuration = 300

const TZ = 'Asia/Jakarta'

/**
 * Hanya menerima `Authorization: Bearer <CRON_SECRET>`.
 *
 * Vercel Cron otomatis mengirim header ini bila env CRON_SECRET diset. Header
 * `x-vercel-cron` TIDAK dipakai sebagai bukti: siapa pun bisa mengirimnya dari
 * luar, lalu memicu email pengingat berulang-ulang dan perubahan status.
 */
function isAuthorized(req: NextRequest): boolean {
  return safeEqual(req.headers.get('authorization') ?? '', `Bearer ${process.env.CRON_SECRET ?? ''}`) && !!process.env.CRON_SECRET
}

/** Hari kalender (WIB) dari hari ini sampai tanggal `iso`. +1 = besok, 0 = hari ini, negatif = lewat. */
function daysUntilWib(iso: string, today: string): number {
  const target = todayYmd(TZ, new Date(iso))
  return Math.round((Date.parse(`${target}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Jeda antar email: limit Resend free ~2 email/detik. */
const EMAIL_GAP_MS = 600

/**
 * GET /api/cron/daily
 *
 * Dijalankan harian oleh Vercel Cron (08:00 WIB):
 * 1. Pengingat trial H-3 & H-1.
 * 2. Trial lewat → 'trial_expired' + email.
 * 3. Pengingat Premium H-3 & H-1.
 * 4. Premium lewat → 'grace_period' (akses penuh selama graceDays) → 'cancelled'.
 * 5. Bersihkan rate_limits lama.
 *
 * Setiap user diproses dalam try/catch sendiri sehingga satu kegagalan tidak
 * menghentikan run. Error dicatat dengan user id (bukan email) karena ringkasan
 * run disimpan ke app_settings dan tampil di Admin → Sistem.
 */
export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createAdminClient()
  const settings = await getSettings()
  const promo = isPromoActive(settings)
  const price = settings.premiumPrice
  const now = new Date()
  const nowIso = now.toISOString()
  const today = todayYmd(TZ, now)
  const results = {
    trial_reminder: 0,
    trial_expired: 0,
    premium_expiring: 0,
    premium_grace: 0,
    premium_cancelled: 0,
    errors: [] as string[],
  }
  const fail = (step: string, id: string | null, e: unknown) =>
    results.errors.push(`${step}${id ? ` ${id}` : ''}: ${e instanceof Error ? e.message : String(e)}`)

  /** Kirim satu email; gagal → dicatat, tidak melempar. Mengembalikan true jika terkirim. */
  async function mail(step: string, id: string, fn: () => Promise<{ error: { message: string } | null }>) {
    try {
      const r = await fn()
      await sleep(EMAIL_GAP_MS)
      if (r.error) { fail(step, id, r.error.message); return false }
      return true
    } catch (e) {
      fail(step, id, e)
      return false
    }
  }

  // ─── 1. Trial reminder (H-3 dan H-1) ──────────────────────────────────────
  // Selama promo, trial tidak berakhir — pengingat & expiry dilewati.
  if (!promo) {
    const { data: trialUsers, error } = await supabase
      .from('profiles')
      .select('id, email, full_name, trial_ends_at')
      .eq('subscription_status', 'trial')
      .is('deleted_at', null)
      .gte('trial_ends_at', nowIso)

    if (error) fail('trial_query', null, error.message)
    for (const u of trialUsers ?? []) {
      const days = daysUntilWib(u.trial_ends_at, today)
      if (!(TRIAL_REMINDER_DAYS as readonly number[]).includes(days) || !u.email) continue
      if (await mail('trial_reminder', u.id, () =>
        sendTrialReminderEmail(u.email, u.full_name ?? 'Pengguna', days, u.trial_ends_at, price))) {
        results.trial_reminder++
      }
    }

    // ─── 2. Trial expired ───────────────────────────────────────────────────
    // Satu UPDATE bersyarat: hanya baris yang benar-benar berubah yang diberi email,
    // sehingga trial yang baru diperpanjang admin tidak ikut ter-expire, dan
    // email tidak terulang tiap hari bila update gagal.
    const { data: expired, error: expErr } = await supabase
      .from('profiles')
      .update({ subscription_status: 'trial_expired', updated_at: nowIso })
      .eq('subscription_status', 'trial')
      .lt('trial_ends_at', nowIso)
      .select('id, email, full_name, deleted_at')

    if (expErr) fail('trial_expire', null, expErr.message)
    for (const u of expired ?? []) {
      results.trial_expired++
      if (!u.email || u.deleted_at) continue
      await mail('trial_expired_email', u.id, () => sendTrialExpiredEmail(u.email, u.full_name ?? 'Pengguna', price))
    }
  }

  // ─── 3. Premium expiring (H-3 dan H-1) ────────────────────────────────────
  const { data: premiumUsers, error: premiumErr } = await supabase
    .from('profiles')
    .select('id, email, full_name, subscription_ends_at')
    .eq('subscription_status', 'premium')
    .is('deleted_at', null)
    .gte('subscription_ends_at', nowIso)

  if (premiumErr) fail('premium_query', null, premiumErr.message)
  for (const u of premiumUsers ?? []) {
    if (!u.subscription_ends_at || !u.email) continue
    const days = daysUntilWib(u.subscription_ends_at, today)
    if (!(PREMIUM_REMINDER_DAYS as readonly number[]).includes(days)) continue
    const endsAt = u.subscription_ends_at
    if (await mail('premium_expiring', u.id, () =>
      sendPremiumExpiringEmail(u.email, u.full_name ?? 'Pengguna', days, endsAt, price))) {
      results.premium_expiring++
    }
  }

  // ─── 4. Premium expiry: premium → grace_period → cancelled ─────────────────
  // Tahap grace → cancelled diproses dulu supaya satu user tidak melompati dua
  // tahap dalam satu kali jalan. Batas tenggang dihitung dari subscription_ends_at.
  const graceCutoff = new Date(now.getTime() - settings.graceDays * 24 * 60 * 60 * 1000).toISOString()

  const { data: graceEnded, error: graceErr } = await supabase
    .from('profiles')
    .update({ subscription_status: 'cancelled', updated_at: nowIso })
    .eq('subscription_status', 'grace_period')
    .lt('subscription_ends_at', graceCutoff)
    .select('id')

  if (graceErr) fail('grace_to_cancelled', null, graceErr.message)
  else results.premium_cancelled = graceEnded?.length ?? 0

  const { data: premiumEnded, error: endedErr } = await supabase
    .from('profiles')
    .update({ subscription_status: 'grace_period', updated_at: nowIso })
    .eq('subscription_status', 'premium')
    .lt('subscription_ends_at', nowIso)
    .select('id')

  if (endedErr) fail('premium_to_grace', null, endedErr.message)
  else results.premium_grace = premiumEnded?.length ?? 0

  // ─── 5. Bersihkan catatan rate limit yang sudah lama (tabel opsional) ──────
  await supabase
    .from('rate_limits' as never)
    .delete()
    .lt('window_start', new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString())

  const hasErrors = results.errors.length > 0
  console.log('[cron/daily]', results)
  // Ditampilkan di Admin → Sistem. Gagal simpan (tabel belum ada) tidak fatal.
  await saveSetting('cron_last_run', { at: new Date().toISOString(), promo, results })

  return NextResponse.json(
    { ok: !hasErrors, ...results },
    { status: hasErrors ? 207 : 200 },
  )
}
