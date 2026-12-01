import * as Sentry from '@sentry/nextjs'
import type { Metadata, Viewport } from 'next'
import { JetBrains_Mono, Plus_Jakarta_Sans } from 'next/font/google'
import './globals.css'
import { Toaster } from '@/components/ui/sonner'

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  variable: '--font-sans',
  weight: ['300', '400', '500', '600', '700', '800'],
})

const jetBrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  weight: ['500', '600'],
})

// viewportFit 'cover' supaya env(safe-area-inset-*) terisi di iPhone (bottom nav tidak tertutup home bar).
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export function generateMetadata(): Metadata {
  return {
    title: 'Catetin Duit — Asisten Keuangan AI via Telegram',
    description: 'Catat transaksi keuangan otomatis via Telegram dengan AI. Dashboard web interaktif untuk laporan keuangan pribadi kamu.',
    icons: {
      icon: '/favicon.ico',
    },
    other: {
      ...Sentry.getTraceData(),
    },
  }
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning: ekstensi browser (translate, dark mode, dll.) sering
    // menyisipkan atribut ke <html>/<body> sebelum React hydrate. Hanya berlaku
    // untuk atribut kedua elemen ini, bukan isi halaman.
    <html lang="id" className={`${plusJakartaSans.variable} ${jetBrainsMono.variable}`} suppressHydrationWarning>
      <body className="font-sans antialiased" suppressHydrationWarning>
        {children}
        <Toaster richColors position="top-right" />
      </body>
    </html>
  )
}
