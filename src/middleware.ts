import { type NextRequest } from 'next/server'
import { updateSession } from '@/utils/supabase/middleware'

export async function middleware(request: NextRequest) {
  return await updateSession(request)
}

export const config = {
  matcher: [
    // Webhook (Telegram/Duitku) & cron memakai secret sendiri, bukan sesi cookie:
    // dilewati supaya tiap hit tidak memanggil Supabase getUser() tanpa guna.
    '/((?!_next/static|_next/image|favicon.ico|api/webhooks|api/cron|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
