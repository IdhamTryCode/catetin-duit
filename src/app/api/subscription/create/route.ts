import { NextResponse } from 'next/server'
import crypto from 'crypto'
import { createClient } from '@/utils/supabase/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { PAYMENT_EXPIRY_MINUTES } from '@/lib/constants'
import { getSettings, isPromoActive } from '@/lib/settings'

const IS_SANDBOX = process.env.NODE_ENV !== 'production'

/**
 * POST /api/subscription/create
 *
 * Creates a Duitku payment invoice for a 1-month Premium subscription.
 *
 * Request signature format (x-duitku-signature header):
 *   SHA256(merchantCode + timestamp + apiKey)
 *
 * The merchantOrderId encodes the user and timestamp for traceability:
 *   Format: SUB_{userId}_{Date.now()}
 *
 * On success, returns { payment_url, reference } and redirects the user
 * to the Duitku-hosted payment page. The webhook handler at
 * /api/webhooks/duitku will handle the payment result callback.
 */
export async function POST() {
  // Promo gratis aktif → semua fitur sudah terbuka, pembayaran dinonaktifkan.
  const settings = await getSettings()
  const SUBSCRIPTION_PRICE = settings.premiumPrice
  if (isPromoActive(settings)) {
    return NextResponse.json(
      { error: 'Semua fitur sedang gratis selama masa promo. Tidak perlu berlangganan.' },
      { status: 403 },
    )
  }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const apiKey = process.env.DUITKU_API_KEY
  const merchantCode = process.env.DUITKU_MERCHANT_CODE

  if (!apiKey || !merchantCode) {
    return NextResponse.json({ error: 'Payment gateway not configured' }, { status: 500 })
  }

  const merchantOrderId = `SUB_${user.id}_${Date.now()}`
  const timestamp = Date.now().toString()

  // SHA256(merchantCode + timestamp + apiKey) — Duitku request signature
  const signature = crypto
    .createHash('sha256')
    .update(`${merchantCode}${timestamp}${apiKey}`)
    .digest('hex')

  const appUrl = process.env.NEXT_PUBLIC_APP_URL
  if (!appUrl) {
    return NextResponse.json({ error: 'NEXT_PUBLIC_APP_URL belum diset' }, { status: 500 })
  }
  const baseUrl = IS_SANDBOX
    ? 'https://api-sandbox.duitku.com/api/merchant/createInvoice'
    : 'https://api-prod.duitku.com/api/merchant/createInvoice'

  const fullName = (user.user_metadata?.full_name as string | undefined) ?? ''
  const nameParts = fullName.split(' ')
  const firstName = nameParts[0] ?? fullName
  const lastName = nameParts.slice(1).join(' ') || firstName

  const duitkuRes = await fetch(baseUrl, {
    method: 'POST',
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'x-duitku-signature': signature,
      'x-duitku-timestamp': timestamp,
      'x-duitku-merchantcode': merchantCode,
    },
    body: JSON.stringify({
      paymentAmount: SUBSCRIPTION_PRICE,
      merchantOrderId,
      productDetails: 'Catetin Duit Premium 1 Bulan',
      email: user.email,
      customerVaName: fullName || user.email,
      itemDetails: [
        { name: 'Catetin Duit Premium 1 Bulan', price: SUBSCRIPTION_PRICE, quantity: 1 },
      ],
      customerDetail: {
        firstName,
        lastName,
        email: user.email,
      },
      callbackUrl: `${appUrl}/api/webhooks/duitku`,
      returnUrl: `${appUrl}/dashboard/subscription`,
      expiryPeriod: PAYMENT_EXPIRY_MINUTES,
    }),
  })

  const duitkuData = await duitkuRes.json().catch(() => null) as {
    statusCode?: string
    statusMessage?: string
    reference?: string
    paymentUrl?: string
  } | null

  if (!duitkuRes.ok || !duitkuData || duitkuData.statusCode !== '00' || !duitkuData.reference || !duitkuData.paymentUrl) {
    console.error('[subscription/create] Duitku gagal', duitkuRes.status, duitkuData?.statusMessage)
    return NextResponse.json({ error: duitkuData?.statusMessage ?? 'Gagal membuat tagihan pembayaran' }, { status: 502 })
  }

  // Simpan tagihan pending. Webhook hanya mengaktifkan Premium untuk order yang
  // tercatat di sini, jadi kegagalan insert harus menggagalkan request.
  // Wajib service role murni: client berbasis cookie berjalan sebagai user dan
  // INSERT ke payments dicabut untuk role authenticated.
  const { error: insertErr } = await createAdminClient().from('payments').insert({
    user_id: user.id,
    gateway_reference: duitkuData.reference,
    merchant_order_id: merchantOrderId,
    idempotency_key: duitkuData.reference,
    amount: SUBSCRIPTION_PRICE,
    status: 'pending',
    payment_method: 'DUITKU',
    expires_at: new Date(Date.now() + PAYMENT_EXPIRY_MINUTES * 60 * 1000).toISOString(),
  })
  if (insertErr) {
    console.error('[subscription/create] insert payment gagal', insertErr.message)
    return NextResponse.json({ error: 'Gagal menyimpan tagihan. Coba lagi.' }, { status: 500 })
  }

  return NextResponse.json({
    payment_url: duitkuData.paymentUrl,
    reference: duitkuData.reference,
  })
}
