import { useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Mic, MicOff, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store/appStore';
import { playUnmuteSound } from '../lib/sounds';

const AUTO_HIDE_MS = 6000;

export default function MutedMicAlert() {
  const { t } = useTranslation();
  const {
    connectedVoiceChannelId,
    isVoiceMuted,
    isDeafened,
    isMutedMicAlertVisible,
    setIsMutedMicAlertVisible,
    setIsVoiceMuted,
  } = useAppStore();

  const shouldShow =
    !!connectedVoiceChannelId &&
    isMutedMicAlertVisible &&
    isVoiceMuted &&
    !isDeafened;

  useEffect(() => {
    if (!shouldShow) return;
    const timer = setTimeout(() => {
      setIsMutedMicAlertVisible(false);
    }, AUTO_HIDE_MS);
    return () => clearTimeout(timer);
  }, [shouldShow, setIsMutedMicAlertVisible]);

  const handleUnmute = () => {
    playUnmuteSound();
    setIsVoiceMuted(false);
    setIsMutedMicAlertVisible(false);
  };

  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[9995] px-4 w-full max-w-md pointer-events-none">
      <AnimatePresence>
        {shouldShow && (
          <motion.div
            initial={{ opacity: 0, y: -16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.96 }}
            transition={{ duration: 0.2 }}
            className="pointer-events-auto flex items-center gap-3 p-3.5 rounded-xl bg-zinc-900/95 border border-amber-500/40 backdrop-blur-md shadow-2xl"
          >
            <div className="p-2 rounded-lg bg-amber-500/15 text-amber-400 border border-amber-500/30 shrink-0">
              <MicOff className="w-5 h-5" />
            </div>

            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-zinc-100 leading-tight">
                {t('voice.mutedMicAlertTitle')}
              </div>
              <div className="text-xs text-zinc-400 mt-0.5 leading-snug">
                {t('voice.mutedMicAlertDesc')}
              </div>
            </div>

            <button
              type="button"
              onClick={handleUnmute}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold transition-colors shrink-0 shadow-sm"
            >
              <Mic className="w-3.5 h-3.5" />
              <span>{t('voice.unmuteMic')}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsMutedMicAlertVisible(false)}
              className="p-1 text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 rounded-md transition-colors shrink-0"
              title={t('common.close')}
              aria-label={t('common.close')}
            >
              <X className="w-4 h-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
