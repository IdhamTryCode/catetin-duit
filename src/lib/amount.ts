/** Batas atas nominal satu transaksi (Rp 1 triliun). */
export const MAX_AMOUNT = 1_000_000_000_000

/**
 * Ubah input nominal gaya Indonesia menjadi angka rupiah bulat.
 *
 * Diterima: "25000", "25.000", "25rb", "25 ribu", "25k", "1,5jt", "1.5 juta",
 * "2 miliar", "Rp 1.500.000". Titik/koma tanpa sufiks dianggap pemisah
 * ribuan ("1.500.000" → 1500000). Mengembalikan null jika tidak bisa dibaca
 * atau di luar 1..MAX_AMOUNT.
 */
export function parseAmountInput(raw: string): number | null {
  const s = raw.toLowerCase().replace(/rp\.?/g, '').replace(/\s+/g, '').trim()
  if (!s) return null

  const m = s.match(/^(\d+(?:[.,]\d+)*)(rb|ribu|k|jt|juta|miliar|milyar)?$/)
  if (!m) return null
  const [, num, suffix] = m

  let value: number
  if (suffix) {
    // Dengan sufiks, koma/titik terakhir = desimal ("1,5jt", "2.5rb"); pemisah lain = ribuan.
    // Pengecualian: titik diikuti tepat 3 digit = pemisah ribuan ("2.500rb" = 2,5 juta).
    const lastSep = Math.max(num.lastIndexOf(','), num.lastIndexOf('.'))
    const thousandsDot = lastSep !== -1 && num[lastSep] === '.' && num.length - lastSep - 1 === 3
    const normalized =
      lastSep === -1 || thousandsDot
        ? num.replace(/[.,]/g, '')
        : num.slice(0, lastSep).replace(/[.,]/g, '') + '.' + num.slice(lastSep + 1)
    const mult =
      suffix === 'rb' || suffix === 'ribu' || suffix === 'k' ? 1_000
      : suffix === 'jt' || suffix === 'juta' ? 1_000_000
      : 1_000_000_000
    value = Number(normalized) * mult
  } else {
    value = Number(num.replace(/[.,]/g, ''))
  }

  if (!Number.isFinite(value)) return null
  value = Math.round(value)
  if (value < 1 || value > MAX_AMOUNT) return null
  return value
}

/** Format angka untuk ditampilkan di input: 25000 → "25.000". */
export function formatAmountInput(n: number): string {
  return new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 }).format(n)
}
