import { NextRequest, NextResponse } from 'next/server'
import { getAuthFromRequest } from '@/utils/supabase/server'
import { assertCategoryOwned, firstIssue, isUuid, transactionInputSchema } from '@/lib/validation'

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'ID tidak valid' }, { status: 400 })

  const { supabase, user } = await getAuthFromRequest(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Body JSON tidak valid' }, { status: 400 })
  }

  // Semua field opsional, tapi yang dikirim wajib lolos aturan yang sama dengan POST.
  const parsed = transactionInputSchema.partial().safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 })
  const input = parsed.data
  const raw = (body ?? {}) as Record<string, unknown>

  if (input.category_id) {
    // Cocokkan jenis kategori dengan jenis baru, atau jenis transaksi yang tersimpan.
    let type = input.type
    if (!type) {
      const { data: current } = await supabase
        .from('transactions')
        .select('type')
        .eq('id', id)
        .eq('user_id', user.id)
        .maybeSingle()
      if (current?.type === 'income' || current?.type === 'expense') type = current.type
    }
    const owned = await assertCategoryOwned(supabase, user.id, input.category_id, type)
    if (!owned.ok) return NextResponse.json({ error: owned.error }, { status: 400 })
  }

  const { data, error } = await supabase
    .from('transactions')
    .update({
      ...(input.amount !== undefined && { amount: input.amount }),
      ...(input.type !== undefined && { type: input.type }),
      ...('description' in raw && { description: input.description ?? null }),
      ...('category_id' in raw && { category_id: input.category_id ?? null }),
      ...(input.transaction_date !== undefined && { transaction_date: input.transaction_date }),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('user_id', user.id)
    .is('deleted_at', null)
    .select()
    .maybeSingle()

  if (error) {
    console.error('[api/transactions PATCH]', error.message)
    return NextResponse.json({ error: 'Gagal memperbarui transaksi' }, { status: 500 })
  }
  if (!data) return NextResponse.json({ error: 'Transaksi tidak ditemukan' }, { status: 404 })
  return NextResponse.json(data)
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'ID tidak valid' }, { status: 400 })

  const { supabase, user } = await getAuthFromRequest(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data, error } = await supabase
    .from('transactions')
    .update({
      deleted_at: new Date().toISOString(),
      deleted_by: user.id,
    })
    .eq('id', id)
    .eq('user_id', user.id)
    .is('deleted_at', null)
    .select('id')

  if (error) {
    console.error('[api/transactions DELETE]', error.message)
    return NextResponse.json({ error: 'Gagal menghapus transaksi' }, { status: 500 })
  }
  if (!data?.length) return NextResponse.json({ error: 'Transaksi tidak ditemukan' }, { status: 404 })
  return NextResponse.json({ success: true })
}
