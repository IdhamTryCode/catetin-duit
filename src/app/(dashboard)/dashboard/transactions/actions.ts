'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/utils/supabase/server'
import { checkDailyTransactionLimit } from '@/lib/plan'
import { resolvePlan } from '@/lib/constants'
import { promoActive } from '@/lib/settings'
import { assertCategoryOwned, firstIssue, isUuid, transactionInputSchema } from '@/lib/validation'

/**
 * Hasil server action transaksi. Action TIDAK memanggil redirect(): pemanggil
 * (modal / form halaman) yang menentukan navigasi, supaya modal tetap terbuka
 * dan input tidak hilang kalau penyimpanan gagal.
 */
export type ActionResult = { ok: true } | { ok?: false; error: string }

function revalidate() {
  revalidatePath('/dashboard', 'layout')
}

function readForm(formData: FormData) {
  return transactionInputSchema.safeParse({
    amount: formData.get('amount'),
    type: formData.get('type'),
    description: formData.get('description'),
    category_id: formData.get('category_id'),
    transaction_date: formData.get('transaction_date'),
  })
}

export async function createTransaction(formData: FormData): Promise<ActionResult> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Sesi berakhir, silakan masuk lagi' }

  const parsed = readForm(formData)
  if (!parsed.success) return { error: firstIssue(parsed.error) }

  // ── Batas transaksi harian sesuai plan (hari dihitung di zona waktu user) ──
  const { data: profile } = await supabase
    .from('profiles')
    .select('subscription_status, timezone')
    .eq('id', user.id)
    .single()

  const plan = resolvePlan(profile?.subscription_status, await promoActive())
  const { allowed, used, limit } = await checkDailyTransactionLimit(supabase, user.id, plan, profile?.timezone)
  if (!allowed) {
    return {
      error: `Batas transaksi harian sudah tercapai (${used}/${limit}). Upgrade ke Premium untuk pencatatan tanpa batas.`,
    }
  }

  const cat = await assertCategoryOwned(supabase, user.id, parsed.data.category_id, parsed.data.type)
  if (!cat.ok) return { error: cat.error }

  const { error } = await supabase.from('transactions').insert({
    user_id: user.id,
    amount: parsed.data.amount,
    type: parsed.data.type,
    description: parsed.data.description,
    category_id: parsed.data.category_id,
    transaction_date: parsed.data.transaction_date,
    source: 'web',
  })

  if (error) {
    console.error('[createTransaction]', error.message)
    return { error: 'Gagal menyimpan transaksi. Coba lagi.' }
  }

  revalidate()
  return { ok: true }
}

export async function updateTransaction(formData: FormData): Promise<ActionResult> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Sesi berakhir, silakan masuk lagi' }

  const id = formData.get('id')
  if (!isUuid(id)) return { error: 'Transaksi tidak valid' }

  const parsed = readForm(formData)
  if (!parsed.success) return { error: firstIssue(parsed.error) }

  const cat = await assertCategoryOwned(supabase, user.id, parsed.data.category_id, parsed.data.type)
  if (!cat.ok) return { error: cat.error }

  const { data: updated, error } = await supabase
    .from('transactions')
    .update({
      amount: parsed.data.amount,
      type: parsed.data.type,
      description: parsed.data.description,
      category_id: parsed.data.category_id,
      transaction_date: parsed.data.transaction_date,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('user_id', user.id)
    .is('deleted_at', null)
    .select('id')

  if (error) {
    console.error('[updateTransaction]', error.message)
    return { error: 'Gagal menyimpan perubahan. Coba lagi.' }
  }
  if (!updated || updated.length === 0) return { error: 'Transaksi tidak ditemukan atau tidak memiliki akses' }

  revalidate()
  return { ok: true }
}

/** Hapus (soft delete). Bisa dibatalkan dengan restoreTransaction. */
export async function deleteTransaction(formData: FormData): Promise<ActionResult> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Sesi berakhir, silakan masuk lagi' }

  const id = formData.get('id')
  if (!isUuid(id)) return { error: 'Transaksi tidak valid' }

  const { data, error } = await supabase
    .from('transactions')
    .update({ deleted_at: new Date().toISOString(), deleted_by: user.id })
    .eq('id', id)
    .eq('user_id', user.id)
    .is('deleted_at', null)
    .select('id')

  if (error) {
    console.error('[deleteTransaction]', error.message)
    return { error: 'Gagal menghapus transaksi. Coba lagi.' }
  }
  if (!data || data.length === 0) return { error: 'Transaksi tidak ditemukan' }

  revalidate()
  return { ok: true }
}

/** Batalkan penghapusan (tombol "Urungkan" di toast). */
export async function restoreTransaction(id: string): Promise<ActionResult> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Sesi berakhir, silakan masuk lagi' }
  if (!isUuid(id)) return { error: 'Transaksi tidak valid' }

  const { data, error } = await supabase
    .from('transactions')
    .update({ deleted_at: null, deleted_by: null })
    .eq('id', id)
    .eq('user_id', user.id)
    .not('deleted_at', 'is', null)
    .select('id')

  if (error) {
    console.error('[restoreTransaction]', error.message)
    return { error: 'Gagal mengembalikan transaksi' }
  }
  if (!data || data.length === 0) return { error: 'Transaksi tidak ditemukan' }

  revalidate()
  return { ok: true }
}
