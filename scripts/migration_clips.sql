-- Migration idempotente : activation des clips & enregistrements par serveur et par salon
-- À exécuter dans l'éditeur SQL Supabase (self-hosted ou cloud)

ALTER TABLE public.servers
  ADD COLUMN IF NOT EXISTS clips_enabled boolean DEFAULT true;

UPDATE public.servers
  SET clips_enabled = true
  WHERE clips_enabled IS NULL;

-- NULL = hériter du paramètre du serveur, true = autorisé, false = interdit
ALTER TABLE public.channels
  ADD COLUMN IF NOT EXISTS clips_enabled boolean DEFAULT NULL;

-- Colonnes manquantes identifiées lors de l'audit du schéma
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS voice_state jsonb DEFAULT NULL;

ALTER TABLE public.dms
  ADD COLUMN IF NOT EXISTS type text DEFAULT 'dm'::text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'dms_type_check'
  ) THEN
    ALTER TABLE public.dms
      ADD CONSTRAINT dms_type_check CHECK (type = ANY (ARRAY['dm'::text, 'group'::text]));
  END IF;
END $$;
