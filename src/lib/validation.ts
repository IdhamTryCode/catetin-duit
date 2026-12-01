import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { MAX_AMOUNT } from '@/lib/amount'
import { addDaysYmd, isValidYmd, todayYmd } from '@/lib/dates'

/** Batas paling awal tanggal transaksi yang masuk akal. */
const MIN_DATE = '2000-01-01'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(s: unknown): s is string {
  return typeof s === 'string' && UUID_RE.test(s)
}

/** String kosong / null / undefined → null, selain itu apa adanya. */
const emptyToNull = (v: unknown) => (v === '' || v === undefined || v === null ? null : v)

/**
 * Skema input transaksi bersama (web form, server action, REST API).
 * Tanggal boleh mundur sampai 2000 dan maju sampai 1 tahun (mis. tagihan terjadwal).
 */
export const transactionInputSchema = z.object({
  type: z.enum(['income', 'expense'], { error: 'Jenis transaksi tidak valid' }),
  amount: z.coerce
    .number({ error: 'Jumlah wajib diisi' })
    .int('Jumlah harus bilangan bulat')
    .min(1, 'Jumlah harus lebih dari 0')
    .max(MAX_AMOUNT, 'Jumlah terlalu besar'),
  transaction_date: z
    .string({ error: 'Tanggal wajib diisi' })
    .refine(isValidYmd, 'Tanggal tidak valid')
    .refine((d) => d >= MIN_DATE && d <= addDaysYmd(todayYmd(), 366), 'Tanggal di luar rentang yang diizinkan'),
  description: z.preprocess(
    emptyToNull,
    z.string().trim().max(500, 'Deskripsi maksimal 500 karakter').nullable(),
  ),
  category_id: z.preprocess(
    emptyToNull,
    z.string().regex(UUID_RE, 'Kategori tidak valid').nullable(),
  ),
})

export type TransactionInput = z.infer<typeof transactionInputSchema>

/** Pesan error pertama dari hasil safeParse, untuk ditampilkan ke user. */
export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'Input tidak valid'
}

/**
 * Pastikan kategori milik user (atau kategori default, user_id null) dan, bila
 * `type` diberikan, jenisnya cocok. Mencegah transaksi menunjuk kategori user lain.
 * `categoryId` null/kosong selalu lolos (transaksi tanpa kategori).
 */
export async function assertCategoryOwned(
  supabase: SupabaseClient,
  userId: string,
  categoryId: string | null | undefined,
  type?: 'income' | 'expense',
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!categoryId) return { ok: true }
  if (!isUuid(categoryId)) return { ok: false, error: 'Kategori tidak valid' }

  const { data, error } = await supabase
    .from('categories')
    .select('id, type, user_id')
    .eq('id', categoryId)
    .or(`user_id.eq.${userId},user_id.is.null`)
    .maybeSingle()

  if (error) {
    console.error('[assertCategoryOwned]', error.message)
    return { ok: false, error: 'Gagal memeriksa kategori' }
  }
  if (!data) return { ok: false, error: 'Kategori tidak ditemukan' }
  if (type && (data.type === 'income' || data.type === 'expense') && data.type !== type) {
    return { ok: false, error: 'Kategori tidak sesuai dengan jenis transaksi' }
  }
  return { ok: true }
}
