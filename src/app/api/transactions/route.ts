import { NextRequest, NextResponse } from 'next/server'
import { getAuthFromRequest } from '@/utils/supabase/server'
import { checkDailyTransactionLimit } from '@/lib/plan'
import { resolvePlan } from '@/lib/constants'
import { promoActive } from '@/lib/settings'
import { assertCategoryOwned, firstIssue, transactionInputSchema } from '@/lib/validation'

/** Angka bulat dari query string, dijepit ke [min, max]; nilai tidak valid → fallback. */
function intParam(raw: string | null, fallback: number, min: number, max: number): number {
  const n = Number(raw)
  if (raw === null || !Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

export async function GET(request: NextRequest) {
  const { supabase, user } = await getAuthFromRequest(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(request.url)
  const type = searchParams.get('type')
  const page = intParam(searchParams.get('page'), 1, 1, 100_000)
  const limit = intParam(searchParams.get('limit'), 20, 1, 100)
  const offset = (page - 1) * limit

  let query = supabase
    .from('transactions')
    .select('*, categories(name, icon)', { count: 'exact' })
    .eq('user_id', user.id)
    .is('deleted_at', null)
    .order('transaction_date', { ascending: false })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)

  if (type === 'income' || type === 'expense') query = query.eq('type', type)

  const { data, count, error } = await query
  if (error) {
    console.error('[api/transactions GET]', error.message)
    return NextResponse.json({ error: 'Gagal memuat transaksi' }, { status: 500 })
  }

  return NextResponse.json({ data, count, page, limit })
}

export async function POST(request: NextRequest) {
  const { supabase, user } = await getAuthFromRequest(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Body JSON tidak valid' }, { status: 400 })
  }

  const parsed = transactionInputSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 })
  const input = parsed.data

  const owned = await assertCategoryOwned(supabase, user.id, input.category_id, input.type)
  if (!owned.ok) return NextResponse.json({ error: owned.error }, { status: 400 })

  // ── Enforce daily transaction limit based on user's plan ──────────────────
  const { data: profile } = await supabase
    .from('profiles')
    .select('subscription_status, timezone')
    .eq('id', user.id)
    .single()

  const plan = resolvePlan(profile?.subscription_status, await promoActive())
  const { allowed, used, limit } = await checkDailyTransactionLimit(supabase, user.id, plan, profile?.timezone)

  if (!allowed) {
    return NextResponse.json(
      { error: `Batas transaksi harian sudah tercapai (${used}/${limit}).`, used, limit },
      { status: 429 },
    )
  }

  const { data, error } = await supabase
    .from('transactions')
    .insert({
      user_id: user.id,
      amount: input.amount,
      type: input.type,
      description: input.description,
      category_id: input.category_id,
      transaction_date: input.transaction_date,
      source: 'web',
    })
    .select()
    .single()

  if (error) {
    console.error('[api/transactions POST]', error.message)
    return NextResponse.json({ error: 'Gagal menyimpan transaksi' }, { status: 500 })
  }
  return NextResponse.json(data, { status: 201 })
}
