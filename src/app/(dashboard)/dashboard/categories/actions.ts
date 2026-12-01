'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/utils/supabase/server'
import { PLAN_LIMITS, resolvePlan } from '@/lib/constants'
import { z } from 'zod'
import { promoActive } from '@/lib/settings'

const categorySchema = z.object({
  name: z.string().trim().min(1, 'Nama kategori wajib diisi').max(50, 'Nama terlalu panjang'),
  type: z.enum(['income', 'expense', 'both']),
  icon: z.string().max(10, 'Icon terlalu panjang').optional(),
})

/** Pesan ramah untuk error database; detail asli hanya ke log. */
function dbErrorMessage(error: { code?: string; message: string }, context: string): string {
  if (error.code === '23505') return 'Kategori dengan nama ini sudah ada.'
  if (error.code === '23503') return 'Kategori masih dipakai transaksi. Pindahkan transaksinya dulu.'
  console.error(`[categories/${context}]`, error.message)
  return 'Gagal menyimpan kategori. Coba lagi.'
}

const isUuid = (v: unknown): v is string => typeof v === 'string' && z.uuid().safeParse(v).success

/** Count how many custom (non-default) categories a user has */
async function getUserCategoryCount(supabase: Awaited<ReturnType<typeof createClient>>, userId: string) {
  const { count } = await supabase
    .from('categories')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('is_default', false)
  return count ?? 0
}

export async function createCategory(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Unauthorized' }

  // ── Plan gate ─────────────────────────────────────────────────────────────
  const { data: profile } = await supabase
    .from('profiles')
    .select('subscription_status')
    .eq('id', user.id)
    .single()

  const plan = resolvePlan(profile?.subscription_status, await promoActive())
  const limit = PLAN_LIMITS[plan].customCategories

  if (limit === 0) {
    return { error: 'Akses kamu sedang terbatas. Upgrade ke Premium untuk membuat kategori kustom.' }
  }

  if (limit !== Infinity) {
    const count = await getUserCategoryCount(supabase, user.id)
    if (count >= limit) {
      return { error: `Kamu sudah mencapai batas ${limit} kategori kustom. Upgrade ke Premium untuk kategori tak terbatas.` }
    }
  }

  const parsed = categorySchema.safeParse({
    name: formData.get('name'),
    type: formData.get('type'),
    icon: formData.get('icon') || undefined,
  })
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { error } = await supabase.from('categories').insert({
    user_id: user.id,
    name: parsed.data.name,
    type: parsed.data.type,
    icon: parsed.data.icon ?? null,
    is_default: false,
  })

  if (error) return { error: dbErrorMessage(error, 'create') }

  revalidatePath('/dashboard/categories')
  revalidatePath('/dashboard/transactions/new')
  return { success: true }
}

export async function updateCategory(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Unauthorized' }

  const id = formData.get('id')
  if (!isUuid(id)) return { error: 'ID kategori tidak ditemukan' }

  const parsed = categorySchema.safeParse({
    name: formData.get('name'),
    type: formData.get('type'),
    icon: formData.get('icon') || undefined,
  })
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { data, error } = await supabase
    .from('categories')
    .update({
      name: parsed.data.name,
      type: parsed.data.type,
      icon: parsed.data.icon ?? null,
    })
    .eq('id', id)
    .eq('user_id', user.id) // pastikan hanya bisa edit milik sendiri
    .select('id')

  if (error) return { error: dbErrorMessage(error, 'update') }
  if (!data?.length) return { error: 'Kategori tidak ditemukan' }

  revalidatePath('/dashboard/categories')
  revalidatePath('/dashboard/transactions/new')
  return { success: true }
}

export async function deleteCategory(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Unauthorized' }

  const id = formData.get('id')
  if (!isUuid(id)) return { error: 'ID kategori tidak ditemukan' }

  const { data, error } = await supabase
    .from('categories')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id) // hanya bisa hapus milik sendiri (bukan default)
    .select('id')

  if (error) return { error: dbErrorMessage(error, 'delete') }
  if (!data?.length) return { error: 'Kategori tidak ditemukan' }

  revalidatePath('/dashboard/categories')
  revalidatePath('/dashboard/transactions/new')
  return { success: true }
}
