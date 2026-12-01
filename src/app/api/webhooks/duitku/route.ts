import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { addDays } from 'date-fns'
import { createAdminClient } from '@/utils/supabase/admin'
import { sendPaymentSuccessEmail, sendPaymentFailedEmail } from '@/lib/email'
import { SUBSCRIPTION_DURATION_DAYS } from '@/lib/constants'
import { safeEqual } from '@/lib/security'

interface DuitkuCallbackPayload {
  merchantCode: string
  amount: string
  merchantOrderId: string
  productDetail: string
  additionalParam: string
  paymentCode: string
  resultCode: string
  merchantUserId: string
  reference: string
  signature: string
  publisherOrderId?: string
  settlementDate?: string
}

/** Premium baru berakhir: ditambah dari tanggal berjalan (jika masih aktif) atau dari sekarang. */
function extendFrom(currentEnd: string | null | undefined, days: number): string {
  const now = new Date()
  const cur = currentEnd ? new Date(currentEnd) : null
  return addDays(cur && cur > now ? cur : now, days).toISOString()
}

const fail = (msg: string, detail?: string) => {
  console.error('[duitku/webhook]', msg, detail ?? '')
  // 500 → Duitku mengirim ulang callback; jangan balas sukses kalau data belum tersimpan.
  return NextResponse.json({ error: msg }, { status: 500 })
}

/**
 * POST /api/webhooks/duitku
 *
 * Callback Duitku setelah percobaan pembayaran.
 * Signature: MD5(merchantCode + amount + merchantOrderId + apiKey).
 * resultCode: '00' = sukses, '01' = pending, lainnya = gagal.
 *
 * Hanya field yang ditandatangani (merchantCode, amount, merchantOrderId) yang
 * dipercaya untuk identitas pembayaran. Idempotensi memakai UPDATE bersyarat
 * `merchant_order_id = ? AND status <> 'paid'`: callback ganda / bersamaan hanya
 * satu yang mendapat baris kembali, jadi Premium tidak terkredit dua kali.
 * user_id diambil dari baris payments, bukan dari string order id.
 */
export async function POST(request: NextRequest) {
  const apiKey = process.env.DUITKU_API_KEY
  const merchantCode = process.env.DUITKU_MERCHANT_CODE

  if (!apiKey || !merchantCode) {
    return NextResponse.json({ error: 'Server configuration error' }, { status: 500 })
  }

  // Duitku sends application/x-www-form-urlencoded
  const formData = await request.formData()
  const payload: Partial<DuitkuCallbackPayload> = {}
  formData.forEach((value, key) => {
    (payload as Record<string, string>)[key] = value.toString()
  })

  const { merchantCode: mc, amount, merchantOrderId, resultCode, signature, reference } = payload

  if (!mc || !amount || !merchantOrderId || !resultCode || !signature || !reference) {
    return NextResponse.json({ error: 'Bad Parameter' }, { status: 400 })
  }

  // Validate signature: MD5(merchantCode + amount + merchantOrderId + apiKey)
  const expectedSignature = crypto
    .createHash('md5')
    .update(`${mc}${amount}${merchantOrderId}${apiKey}`)
    .digest('hex')

  if (!safeEqual(signature, expectedSignature) || mc !== merchantCode) {
    return NextResponse.json({ message: 'Invalid signature' }, { status: 401 })
  }

  const supabase = createAdminClient()

  const { data: payment, error: findErr } = await supabase
    .from('payments')
    .select('id, user_id, amount, status')
    .eq('merchant_order_id', merchantOrderId)
    .maybeSingle()

  if (findErr) return fail('Gagal membaca payment', findErr.message)
  if (!payment) {
    // Order tidak dikenal: jangan beri Premium. 200 supaya Duitku berhenti mengulang.
    console.error('[duitku/webhook] order tidak dikenal', merchantOrderId)
    return NextResponse.json({ success: false, message: 'Unknown order' })
  }
  if (payment.status === 'paid') {
    return NextResponse.json({ success: true, message: 'Already processed' })
  }

  const nowIso = new Date().toISOString()
  const isPaid = resultCode === '00'

  if (!isPaid) {
    const newStatus = resultCode === '01' ? 'pending' : 'failed'
    const { error } = await supabase
      .from('payments')
      .update({ status: newStatus, raw_webhook_payload: payload, updated_at: nowIso })
      .eq('id', payment.id)
      .neq('status', 'paid')
    if (error) return fail('Gagal memperbarui payment', error.message)

    if (newStatus === 'failed' && payment.status !== 'failed') {
      const { data: profile } = await supabase.from('profiles').select('email, full_name').eq('id', payment.user_id).single()
      if (profile?.email) {
        const r = await sendPaymentFailedEmail(profile.email, profile.full_name ?? profile.email).catch((e) => ({ error: e as Error }))
        if (r.error) console.error('[duitku/webhook] email gagal', r.error.message)
      }
    }
    return NextResponse.json({ success: true })
  }

  // Nominal yang dibayar harus sama dengan tagihan yang kita buat.
  if (Number(amount) !== Number(payment.amount)) {
    console.error('[duitku/webhook] nominal tidak cocok', merchantOrderId, amount, payment.amount)
    await supabase.from('payments')
      .update({ status: 'failed', raw_webhook_payload: { ...payload, _error: 'amount_mismatch' }, updated_at: nowIso })
      .eq('id', payment.id)
      .neq('status', 'paid')
    return NextResponse.json({ success: false, message: 'Amount mismatch' })
  }

  // Klaim pembayaran secara atomik: hanya satu callback yang mendapat baris.
  const { data: claimed, error: claimErr } = await supabase
    .from('payments')
    .update({ status: 'paid', paid_at: nowIso, raw_webhook_payload: payload, updated_at: nowIso })
    .eq('id', payment.id)
    .neq('status', 'paid')
    .select('id, user_id')

  if (claimErr) return fail('Gagal menandai payment', claimErr.message)
  if (!claimed?.length) return NextResponse.json({ success: true, message: 'Already processed' })

  const userId = claimed[0].user_id
  const { data: profile, error: profErr } = await supabase
    .from('profiles')
    .select('email, full_name, subscription_status, subscription_ends_at')
    .eq('id', userId)
    .single()

  const subscriptionEndsAt = extendFrom(
    profile?.subscription_status === 'premium' || profile?.subscription_status === 'grace_period'
      ? profile.subscription_ends_at
      : null,
    SUBSCRIPTION_DURATION_DAYS,
  )
  const update: Record<string, unknown> = {
    subscription_status: 'premium',
    subscription_ends_at: subscriptionEndsAt,
    updated_at: nowIso,
  }
  if (profile?.subscription_status !== 'premium') update.subscription_started_at = nowIso

  const { error: upErr } = profErr
    ? { error: profErr }
    : await supabase.from('profiles').update(update).eq('id', userId)

  if (upErr) {
    // Kembalikan klaim supaya callback ulang dari Duitku bisa memproses lagi.
    await supabase.from('payments').update({ status: 'pending', paid_at: null, updated_at: nowIso }).eq('id', payment.id)
    return fail('Gagal mengaktifkan Premium', upErr.message)
  }

  if (profile?.email) {
    const r = await sendPaymentSuccessEmail(
      profile.email,
      profile.full_name ?? profile.email,
      Number(amount),
      reference,
      subscriptionEndsAt,
    ).catch((e) => ({ error: e as Error }))
    if (r.error) console.error('[duitku/webhook] email gagal', r.error.message)
  }

  return NextResponse.json({ success: true })
}
