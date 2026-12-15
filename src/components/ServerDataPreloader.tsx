import { useEffect } from 'react';
import { supabase } from '../supabase';
import { useAppStore } from '../store/appStore';
import { useAuthStore } from '../store/authStore';
import { getAudioUrl } from '../lib/audioCache';

export default function ServerDataPreloader() {
  const { selectedServerId, serverDataCache, ensureServerData, setServerSounds, setCanUseSoundboard } = useAppStore();
  const { user } = useAuthStore();
  const cachedServerEntry = selectedServerId ? serverDataCache[selectedServerId] : undefined;

  useEffect(() => {
    if (!selectedServerId) {
      setServerSounds([]);
      setCanUseSoundboard(false);
      return;
    }

    let isMounted = true;
    ensureServerData(selectedServerId, { currentUserId: user?.id }).catch((error) => {
      if (isMounted) {
        console.error("ServerDataPreloader: Error fetching data:", error);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [selectedServerId, user?.id, ensureServerData, setServerSounds, setCanUseSoundboard]);

  useEffect(() => {
    if (!selectedServerId || !cachedServerEntry) return;

    const sounds = Array.isArray(cachedServerEntry.server?.soundboard_sounds)
      ? cachedServerEntry.server.soundboard_sounds
      : [];
    setServerSounds(sounds);
    sounds.forEach((sound: any) => {
      getAudioUrl(sound.url).catch(() => {});
    });

    if (user?.id) {
      const isMember =
        cachedServerEntry.server?.owner_id === user.id ||
        cachedServerEntry.members.some((m: any) => m.user_id === user.id);
      setCanUseSoundboard(Boolean(isMember));
    } else {
      setCanUseSoundboard(false);
    }
  }, [selectedServerId, cachedServerEntry, user?.id, setServerSounds, setCanUseSoundboard]);

  return null;
}
