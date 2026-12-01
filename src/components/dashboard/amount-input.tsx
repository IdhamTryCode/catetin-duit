'use client'

import { parseAmountInput } from '@/lib/amount'
import { formatIDR } from '@/lib/utils'
import { cn } from '@/lib/utils'

/**
 * Input nominal rupiah. Menerima "25000", "25.000", "25rb", "1,5jt", dll.
 * Angka polos otomatis diberi pemisah ribuan; di bawahnya tampil pratinjau
 * nilai yang akan disimpan, jadi "25rb" tidak lagi tersimpan sebagai Rp 25.
 * Nilai yang disimpan = parseAmountInput(value).
 */
export function AmountInput({
  value,
  onChange,
  className,
  autoFocus,
  id,
  name,
}: {
  value: string
  onChange: (value: string) => void
  className?: string
  autoFocus?: boolean
  id?: string
  name?: string
}) {
  const parsed = parseAmountInput(value)

  function handleChange(raw: string) {
    // Hanya angka (+ titik pemisah ribuan) → format ulang "25000" jadi "25.000".
    // Saat mengetik/menghapus satu digit, kelompok terakhir bisa 2 atau 4 digit.
    // Kelompok terakhir 1 digit ("1.5") dibiarkan: mungkin desimal untuk "1.5jt".
    const groups = raw.split('.')
    const looksLikeThousands =
      groups.length === 1 ||
      (groups.slice(1, -1).every((g) => g.length === 3) && [2, 3, 4].includes(groups[groups.length - 1].length))
    if (/^[\d.]*$/.test(raw) && looksLikeThousands) {
      const digits = raw.replace(/\./g, '').replace(/^0+(?=\d)/, '')
      onChange(digits ? new Intl.NumberFormat('id-ID').format(Number(digits)) : '')
      return
    }
    onChange(raw)
  }

  return (
    <>
      <input
        id={id}
        name={name}
        value={value}
        onChange={(e) => handleChange(e.target.value)}
        inputMode="text"
        autoComplete="off"
        placeholder="25.000 atau 25rb"
        className={className}
        autoFocus={autoFocus}
        aria-invalid={value !== '' && parsed === null}
      />
      {value !== '' && (
        <span className={cn('text-[13px] font-medium', parsed === null ? 'text-cd-expense' : 'text-cd-muted-2')}>
          {parsed === null ? 'Nominal belum valid — contoh: 25000, 25rb, 1,5jt' : `= ${formatIDR(parsed)}`}
        </span>
      )}
    </>
  )
}
