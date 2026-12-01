'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { type Category } from '@/types'
import { CdModal, FIELD, LABEL, TypeToggle } from '@/components/dashboard/modal'
import { BTN_PRIMARY, BTN_SECONDARY } from '@/components/dashboard/ui'
import { AmountInput } from '@/components/dashboard/amount-input'
import { parseAmountInput } from '@/lib/amount'
import { todayYmd } from '@/lib/dates'
import { createTransaction } from './actions'

/** Tombol "+ Tambah Manual" + modal. Memakai server action createTransaction yang sama. */
export function AddTransaction({
  categories,
  timezone,
  label = '+ Tambah Manual',
}: {
  categories: Category[]
  /** Zona waktu profil user, untuk tanggal default "hari ini". */
  timezone: string
  label?: string
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [type, setType] = useState<'expense' | 'income'>('expense')
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [date, setDate] = useState('')
  const [saving, setSaving] = useState(false)
  const lastCategory = useRef<Record<'expense' | 'income', string>>({ expense: '', income: '' })

  const options = categories.filter((c) => c.type === type || c.type === 'both')

  function openModal() {
    setType('expense')
    setAmount('')
    setDescription('')
    setCategoryId('')
    lastCategory.current = { expense: '', income: '' }
    // Hari ini menurut zona waktu user, bukan UTC (sebelum 07:00 WIB UTC masih kemarin).
    setDate(todayYmd(timezone))
    setOpen(true)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const value = parseAmountInput(amount)
    if (value === null) {
      toast.error('Nominal belum valid — contoh: 25000, 25rb, 1,5jt')
      return
    }
    setSaving(true)
    const fd = new FormData()
    fd.append('amount', String(value))
    fd.append('type', type)
    fd.append('description', description)
    fd.append('category_id', categoryId)
    fd.append('transaction_date', date)
    // Modal baru ditutup setelah tersimpan; kalau gagal, isian tetap ada untuk dicoba lagi.
    try {
      const result = await createTransaction(fd)
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      setOpen(false)
      toast.success('Transaksi tersimpan')
      router.refresh()
    } catch {
      toast.error('Koneksi bermasalah. Coba lagi.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button type="button" onClick={openModal} className={BTN_PRIMARY}>
        {label}
      </button>
      <CdModal open={open} onOpenChange={setOpen} title="Tambah Transaksi">
        <form onSubmit={submit} className="flex flex-col gap-[18px]">
          <TypeToggle
            value={type}
            onChange={(v) => {
              if (v === type) return
              // Ingat pilihan kategori per jenis supaya tidak hilang saat bolak-balik
              lastCategory.current[type] = categoryId
              setType(v)
              setCategoryId(lastCategory.current[v])
            }}
          />
          <label className={LABEL}>
            Nominal
            <AmountInput value={amount} onChange={setAmount} className={`${FIELD} text-xl font-bold`} autoFocus />
          </label>
          <label className={LABEL}>
            Keterangan
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Beli kopi" maxLength={500} className={FIELD} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className={LABEL}>
              Kategori
              <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={FIELD}>
                <option value="">Tanpa kategori</option>
                {options.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={LABEL}>
              Tanggal
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required className={FIELD} />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className={BTN_SECONDARY}>
              Batal
            </button>
            <button type="submit" disabled={saving} className={BTN_PRIMARY}>
              {saving ? 'Menyimpan…' : 'Simpan'}
            </button>
          </div>
        </form>
      </CdModal>
    </>
  )
}
