import { useEffect, useState } from 'react';
import { useAppStore } from '../store/appStore';
import { useAuthStore } from '../store/authStore';
import { supabase } from '../supabase';
import VideoPlayer from './VideoPlayer';
import { Minimize2, X, Columns2, Rows2, MessageSquare, PanelRightClose, PanelBottomClose } from 'lucide-react';
import { useEscapeKey } from '../lib/useEscapeKey';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Tooltip } from './ui/Tooltip';

export default function FocusedScreenShare() {
  const { t } = useTranslation();
  const { user: currentUser } = useAuthStore();
  const {
    activeStreamFocus,
    setActiveStreamFocus,
    remoteScreenShares,
    remoteScreenShareAudioTracks,
    localScreenShareStream,
    setViewingScreenShares,
    streamVolume,
    isStreamVolumeMuted,
    setStreamVolume,
    setIsStreamVolumeMuted,
    isStreamChatOpen,
    setIsStreamChatOpen,
    streamSplitLayout,
    setStreamSplitLayout,
  } = useAppStore();

  const [streamerName, setStreamerName] = useState(() => t('common.user', 'Utilisateur'));

  const isOwnStream = activeStreamFocus === currentUser?.id;

  const stream = isOwnStream
    ? localScreenShareStream
    : (activeStreamFocus ? remoteScreenShares[activeStreamFocus] : null);

  const hasSeparateRemoteAudio =
    !!activeStreamFocus &&
    !isOwnStream &&
    !!remoteScreenShareAudioTracks[activeStreamFocus];

  useEffect(() => {
    if (activeStreamFocus && activeStreamFocus !== currentUser?.id) {
      supabase
        .from('profiles')
        .select('username, display_name')
        .eq('id', activeStreamFocus)
        .single()
        .then(({ data }) => {
          if (data) {
            setStreamerName(data.username || data.display_name || t('common.user', 'Utilisateur'));
          }
        });
    } else if (activeStreamFocus === currentUser?.id) {
      setStreamerName(t('voice.yourScreenShare', "Votre partage d'écran"));
    } else {
      setStreamerName(t('common.user', 'Utilisateur'));
    }
  }, [activeStreamFocus, currentUser, t]);

  const handleClose = () => {
    setActiveStreamFocus(null);
    if (activeStreamFocus) {
      setViewingScreenShares(prev => {
        const next = new Set(prev);
        next.delete(activeStreamFocus);
        return next;
      });
    }

    if (window.innerWidth < 768) {
      useAppStore.getState().setIsMobileNavOpen(true);
    }
  };

  const handleMinimize = () => {
    setActiveStreamFocus(null);
  };

  useEscapeKey(Boolean(stream && activeStreamFocus), () => {
    if (document.fullscreenElement || (document as any).webkitFullscreenElement) {
      return;
    }
    if (window.innerWidth < 768) {
      handleClose();
    } else {
      handleMinimize();
    }
  }, 10);

  if (!stream || !activeStreamFocus) return null;

  const CollapseChatIcon = streamSplitLayout === 'vertical' ? PanelBottomClose : PanelRightClose;

  return (
    <div className="flex-1 bg-black flex flex-col min-w-0 min-h-0 relative group/focus">
      <div className="absolute top-0 left-0 right-0 p-3 md:p-4 bg-gradient-to-b from-black/85 via-black/45 to-transparent z-20 flex items-center justify-between gap-2 md:opacity-0 md:group-hover/focus:opacity-100 focus-within:opacity-100 opacity-100 transition-opacity duration-200">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0 animate-pulse" />
          <span className="text-white text-sm md:text-base font-medium drop-shadow-md truncate">
            {isOwnStream
              ? t('voice.yourScreenShare', "Votre partage d'écran")
              : t('voice.streamBy', { name: streamerName, defaultValue: 'Stream de {{name}}' })}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Disposition vue scindée (desktop) */}
          <div className="hidden md:flex items-center bg-black/55 border border-white/10 rounded-full p-0.5 backdrop-blur-sm">
            <Tooltip content={t('voice.splitHorizontal', 'Vue scindée côte à côte (chat à droite)')} side="bottom">
              <button
                type="button"
                onClick={() => {
                  setStreamSplitLayout('horizontal');
                  if (!isStreamChatOpen) setIsStreamChatOpen(true);
                }}
                className={clsx(
                  'p-1.5 rounded-full transition-colors',
                  isStreamChatOpen && streamSplitLayout === 'horizontal'
                    ? 'bg-indigo-500 text-white'
                    : 'text-zinc-300 hover:text-white hover:bg-white/10'
                )}
              >
                <Columns2 className="w-4 h-4" />
              </button>
            </Tooltip>
            <Tooltip content={t('voice.splitVertical', 'Vue scindée empilée (chat en bas)')} side="bottom">
              <button
                type="button"
                onClick={() => {
                  setStreamSplitLayout('vertical');
                  if (!isStreamChatOpen) setIsStreamChatOpen(true);
                }}
                className={clsx(
                  'p-1.5 rounded-full transition-colors',
                  isStreamChatOpen && streamSplitLayout === 'vertical'
                    ? 'bg-indigo-500 text-white'
                    : 'text-zinc-300 hover:text-white hover:bg-white/10'
                )}
              >
                <Rows2 className="w-4 h-4" />
              </button>
            </Tooltip>
          </div>

          {/* Bouton Replier / Déplier le chat */}
          <Tooltip
            content={
              isStreamChatOpen
                ? t('voice.hideChatTooltip', 'Replier le panneau de chat')
                : t('voice.showChatTooltip', 'Afficher le panneau de chat')
            }
            side="bottom"
          >
            <button
              type="button"
              onClick={() => setIsStreamChatOpen(!isStreamChatOpen)}
              className={clsx(
                'flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium border backdrop-blur-sm transition-colors',
                isStreamChatOpen
                  ? 'bg-black/55 border-white/15 text-zinc-100 hover:bg-black/80'
                  : 'bg-indigo-500 border-indigo-400 text-white hover:bg-indigo-600'
              )}
            >
              {isStreamChatOpen ? (
                <CollapseChatIcon className="w-4 h-4" />
              ) : (
                <MessageSquare className="w-4 h-4" />
              )}
              <span className="hidden sm:inline">
                {isStreamChatOpen
                  ? t('voice.hideChat', 'Masquer chat')
                  : t('voice.showChat', 'Afficher chat')}
              </span>
            </button>
          </Tooltip>

          <Tooltip content={t('voice.minimizeToPip', 'Réduire en vignette flottante')} side="bottom">
            <button
              type="button"
              onClick={handleMinimize}
              className="hidden md:flex p-2 rounded-full bg-black/55 border border-white/10 text-white hover:bg-black/80 transition-colors backdrop-blur-sm"
            >
              <Minimize2 className="w-4 h-4" />
            </button>
          </Tooltip>

          <Tooltip content={t('common.closeStream', 'Fermer le stream')} shortcut="Esc" side="bottom">
            <button
              type="button"
              onClick={handleClose}
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-full bg-red-500 text-white hover:bg-red-600 transition-colors shadow-lg"
            >
              <span className="text-xs font-bold md:hidden">{t('voice.leaveShort', 'Quitter')}</span>
              <X className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Bouton discret pour rouvrir le chat si replié (desktop quand non survolé) */}
      {!isStreamChatOpen && (
        <Tooltip content={t('voice.showChatTooltip', 'Afficher le panneau de chat')} side="left">
          <button
            type="button"
            onClick={() => setIsStreamChatOpen(true)}
            className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-zinc-900/85 hover:bg-indigo-500 text-zinc-100 border border-zinc-700/80 shadow-lg text-xs font-medium backdrop-blur-sm absolute top-3 right-3 z-10 opacity-90 group-hover/focus:opacity-0 pointer-events-auto group-hover/focus:pointer-events-none transition-all"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            {t('voice.chatLabel', 'Chat')}
          </button>
        </Tooltip>
      )}

      <div className="flex-1 relative min-w-0 min-h-0">
        <VideoPlayer
          stream={stream}
          muted={isOwnStream}
          showVolumeControls={!isOwnStream}
          forceHasAudio={hasSeparateRemoteAudio}
          externalVolume={streamVolume}
          externalMuted={isStreamVolumeMuted}
          onVolumeChange={setStreamVolume}
          onToggleMuted={() => setIsStreamVolumeMuted(!isStreamVolumeMuted)}
          controlsMode="always"
          showFullscreenButton={true}
          allowDoubleClickFullscreen={true}
        />
      </div>
    </div>
  );
}