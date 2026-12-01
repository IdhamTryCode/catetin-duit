import { NextRequest, NextResponse } from 'next/server'
import { getAuthFromRequest } from '@/utils/supabase/server'
import { todayYmd } from '@/lib/dates'
import { resolvePlan } from '@/lib/constants'
import { promoActive } from '@/lib/settings'
import { csvSafeText } from '@/lib/security'

/** Escape a CSV cell value — wraps in quotes and escapes inner quotes */
function csvCell(value: string | number | null | undefined): string {
  // Angka (mis. -25000) dibiarkan; teks dari user dinetralkan dari formula injection.
  const str = value == null ? '' : typeof value === 'number' ? String(value) : csvSafeText(String(value))
  return `"${str.replace(/"/g, '""')}"`
}

export async function GET(request: NextRequest) {
  const { supabase, user } = await getAuthFromRequest(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // ── Plan gate: akses terbatas (trial berakhir) tidak bisa export ──────────────────────────────────────
  const { data: profile } = await supabase
    .from('profiles')
    .select('subscription_status, timezone')
    .eq('id', user.id)
    .single()

  if (resolvePlan(profile?.subscription_status, await promoActive()) === 'free') {
    return NextResponse.json(
      { error: 'Fitur export CSV tersedia untuk Trial dan Premium.' },
      { status: 403 },
    )
  }

  // ── Fetch all transactions ──────────────────────────────────────────────────
  // PostgREST membatasi 1000 baris per request, jadi ambil per halaman.
  const PAGE = 1000
  const MAX_ROWS = 50_000
  const transactions: {
    amount: number
    type: string
    description: string | null
    transaction_date: string
    source: string
    categories: unknown
  }[] = []

  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await supabase
      .from('transactions')
      .select('id, amount, type, description, transaction_date, source, created_at, categories(name)')
      .eq('user_id', user.id)
      .is('deleted_at', null)
      .order('transaction_date', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + PAGE - 1)

    if (error) {
      console.error('[export/csv]', error.message)
      return NextResponse.json({ error: 'Gagal mengekspor transaksi' }, { status: 500 })
    }
    transactions.push(...(data ?? []))
    if (!data || data.length < PAGE) break
  }

  // ── Build CSV ──────────────────────────────────────────────────────────────
  const headers = ['Tanggal', 'Jenis', 'Kategori', 'Deskripsi', 'Jumlah (Rp)', 'Sumber']

  const rows = transactions.map((tx) => {
    const category = tx.categories as { name: string } | null
    return [
      csvCell(tx.transaction_date?.slice(0, 10) ?? ''),
      csvCell(tx.type === 'income' ? 'Pemasukan' : 'Pengeluaran'),
      csvCell(category?.name ?? ''),
      csvCell(tx.description),
      csvCell(tx.type === 'income' ? tx.amount : -tx.amount),
      csvCell(tx.source),
    ].join(',')
  })

  const csv = [headers.map(csvCell).join(','), ...rows].join('\r\n')

  const filename = `catetin-duit-${todayYmd(profile?.timezone || undefined)}.csv`

  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  })
}
