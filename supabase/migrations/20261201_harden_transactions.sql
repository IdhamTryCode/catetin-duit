-- KEAMANAN: kunci kolom transaksi yang tidak boleh diatur user lewat API Supabase langsung.
--
-- Browser memegang JWT user + anon key (publik), jadi user bisa memanggil
-- PostgREST tanpa lewat web. RLS hanya membatasi BARIS milik sendiri; tanpa
-- trigger ini user bisa:
--   - mengisi created_at mundur supaya transaksi tidak terhitung kuota harian;
--   - memalsukan source ('telegram'), ai_confidence, raw_message;
--   - mengisi dedupe_key milik chat orang lain sehingga transaksi bot orang
--     itu dianggap duplikat dan dibuang;
--   - menautkan transaksi ke kategori milik user lain.
--
-- Pola sama dengan protect_profile_columns (20261001_protect_profiles.sql):
-- hanya request ber-JWT user (authenticated/anon) yang dibatasi. Server
-- (service_role: bot Telegram, admin, cron) dan SQL Editor tidak terpengaruh.
--
-- CATATAN: batas kuota paket (transaksi/hari, jumlah kategori) BELUM ditegakkan
-- di database — masih di aplikasi. Butuh skema dasar lengkap untuk aman.
--
-- Idempoten: aman dijalankan ulang. Jalankan manual di Supabase SQL Editor.

CREATE OR REPLACE FUNCTION public.protect_transaction_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  jwt_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
BEGIN
  IF jwt_role NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF NEW.user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Tidak boleh menulis transaksi milik user lain' USING ERRCODE = '42501';
  END IF;

  -- Kategori harus milik sendiri atau kategori bawaan (user_id NULL).
  IF NEW.category_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.category_id IS DISTINCT FROM OLD.category_id)
     AND NOT EXISTS (
       SELECT 1 FROM public.categories c
       WHERE c.id = NEW.category_id
         AND (c.user_id = NEW.user_id OR c.user_id IS NULL)
     ) THEN
    RAISE EXCEPTION 'Kategori tidak valid' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.source := 'web';
    NEW.dedupe_key := NULL;
    NEW.ai_confidence := NULL;
    NEW.raw_message := NULL;
    NEW.deleted_at := NULL;
    NEW.deleted_by := NULL;
    RETURN NEW;
  END IF;

  -- UPDATE oleh user: kolom asal-usul transaksi selalu dikembalikan.
  NEW.id := OLD.id;
  NEW.user_id := OLD.user_id;
  NEW.created_at := OLD.created_at;
  NEW.source := OLD.source;
  NEW.dedupe_key := OLD.dedupe_key;
  NEW.ai_confidence := OLD.ai_confidence;
  NEW.raw_message := OLD.raw_message;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_transaction_columns ON public.transactions;
CREATE TRIGGER protect_transaction_columns
  BEFORE INSERT OR UPDATE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.protect_transaction_columns();

-- Dedupe bot cukup unik per user (kunci sudah memuat chat_id). Indeks global
-- lama membuat satu user bisa "memblokir" kunci milik user lain.
-- Buat indeks baru dulu, baru hapus yang lama, supaya tidak ada jeda tanpa pelindung.
CREATE UNIQUE INDEX IF NOT EXISTS transactions_user_dedupe_key_uidx
  ON public.transactions (user_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

DROP INDEX IF EXISTS public.transactions_dedupe_key_uidx;
