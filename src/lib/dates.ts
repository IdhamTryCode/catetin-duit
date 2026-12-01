import { fromZonedTime } from 'date-fns-tz'
import { DEFAULT_TIMEZONE } from '@/lib/constants'

/**
 * Helper tanggal berbasis zona waktu user (default WIB).
 *
 * Server Vercel berjalan di UTC, jadi `new Date().toISOString().slice(0, 10)`
 * atau `format(new Date(), 'yyyy-MM-dd')` memberi tanggal KEMARIN antara
 * 00:00–07:00 WIB. Semua "hari ini" / "bulan ini" wajib lewat helper di sini.
 */

/** Tanggal hari ini di zona `tz`, format `yyyy-MM-dd`. */
export function todayYmd(tz: string = DEFAULT_TIMEZONE, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

/** Geser tanggal `yyyy-MM-dd` sebanyak `delta` hari (kalender, tanpa efek zona waktu). */
export function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + delta))
  return dt.toISOString().slice(0, 10)
}

/** Awal & akhir hari ini di zona `tz`, sebagai instant UTC (ISO) untuk filter kolom timestamptz. */
export function dayRangeUtc(tz: string = DEFAULT_TIMEZONE, now: Date = new Date()): { start: string; end: string } {
  const today = todayYmd(tz, now)
  const start = fromZonedTime(`${today}T00:00:00`, tz)
  const end = fromZonedTime(`${addDaysYmd(today, 1)}T00:00:00`, tz)
  return { start: start.toISOString(), end: end.toISOString() }
}

/**
 * Batas bulan berjalan di zona `tz` sebagai tanggal `yyyy-MM-dd`, untuk filter
 * kolom `transaction_date`. `end` eksklusif (tanggal 1 bulan berikutnya).
 * `offset` -1 = bulan lalu, dst.
 */
export function monthRangeYmd(
  tz: string = DEFAULT_TIMEZONE,
  offset = 0,
  now: Date = new Date(),
): { start: string; end: string; year: number; month: number } {
  const [y, m] = todayYmd(tz, now).split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 + offset, 1))
  const next = new Date(Date.UTC(y, m + offset, 1))
  return {
    start: first.toISOString().slice(0, 10),
    end: next.toISOString().slice(0, 10),
    year: first.getUTCFullYear(),
    month: first.getUTCMonth() + 1,
  }
}

/** True jika string `yyyy-MM-dd` adalah tanggal kalender yang valid (menolak 2026-02-30). */
export function isValidYmd(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}
