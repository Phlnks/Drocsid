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
