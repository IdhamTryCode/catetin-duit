import { type SupabaseClient } from '@supabase/supabase-js'
import { dayRangeUtc } from '@/lib/dates'
import { PLAN_LIMITS, VALID_TIMEZONES, DEFAULT_TIMEZONE, type Plan } from '@/lib/constants'

/**
 * Check whether a user can still create a transaction today based on their plan's
 * daily limit. Uses `created_at` (not `transaction_date`) so manually backdated
 * entries still count toward today's quota.
 *
 * @returns `{ allowed: true }` or `{ allowed: false, used, limit }`
 */
export async function checkDailyTransactionLimit(
  supabase: SupabaseClient,
  userId: string,
  plan: Plan,
  tz?: string | null,
): Promise<{ allowed: boolean; used: number; limit: number }> {
  // `plan` sudah hasil resolvePlan(subscription_status) — termasuk override promo.
  const limit = PLAN_LIMITS[plan].dailyTransactions

  // Pro plan has no limit — skip DB query entirely
  if (limit === Infinity) {
    return { allowed: true, used: 0, limit: Infinity }
  }

  // "Hari ini" mengikuti zona waktu user (default WIB), bukan hari UTC server —
  // sebelumnya kuota baru reset pukul 07:00 WIB.
  const { start: todayStart, end: todayEnd } = dayRangeUtc(
    tz && (VALID_TIMEZONES as readonly string[]).includes(tz) ? tz : DEFAULT_TIMEZONE,
  )

  const { count, error } = await supabase
    .from('transactions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .is('deleted_at', null)
    .gte('created_at', todayStart)
    .lt('created_at', todayEnd)

  if (error) {
    // Fail open — don't block users if the count query errors
    console.error('[checkDailyTransactionLimit] count error:', error.message)
    return { allowed: true, used: 0, limit }
  }

  const used = count ?? 0
  return { allowed: used < limit, used, limit }
}
