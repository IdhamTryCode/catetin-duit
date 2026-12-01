'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/utils/supabase/server'
import { isValidTimezone } from '@/lib/utils'

/**
 * Update the authenticated user's profile (name and timezone).
 * Validates timezone at runtime before persisting to the database.
 */
export async function updateProfile(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Unauthorized' }

  const full_name = String(formData.get('full_name') ?? '').trim()
  const timezone = String(formData.get('timezone') ?? '')

  if (full_name.length > 100) return { error: 'Nama maksimal 100 karakter' }

  if (!isValidTimezone(timezone)) {
    return { error: 'Zona waktu tidak valid' }
  }

  const { error } = await supabase
    .from('profiles')
    .update({
      full_name: full_name || null,
      timezone,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id)

  if (error) {
    console.error('[settings/updateProfile]', error.message)
    return { error: 'Gagal menyimpan profil. Coba lagi.' }
  }

  revalidatePath('/dashboard/settings')
  return { success: true }
}

/**
 * Disconnect the authenticated user's Telegram account.
 * Sets telegram_chat_id to null in the profiles table.
 */
export async function disconnectTelegram() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Unauthorized' }

  const { error } = await supabase
    .from('profiles')
    .update({ telegram_chat_id: null, updated_at: new Date().toISOString() })
    .eq('id', user.id)

  if (error) {
    console.error('[settings/disconnectTelegram]', error.message)
    return { error: 'Gagal memutuskan Telegram. Coba lagi.' }
  }

  revalidatePath('/dashboard/settings')
  revalidatePath('/dashboard/telegram')
  return { success: true }
}
