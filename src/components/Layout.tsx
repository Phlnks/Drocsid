import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import ServerList from './ServerList';
import ChannelList from './ChannelList';
import ChatArea from './ChatArea';
import DMSidebar from './DMSidebar';
import DMChatArea from './DMChatArea';
import FriendsDashboard from './FriendsDashboard';
import WebRTCManager from './WebRTCManager';
import RightSidebar from './RightSidebar';
import ScreenShareViewer from './ScreenShareViewer';
import FocusedScreenShare from './FocusedScreenShare';
import MobileVoiceControl from './MobileVoiceControl';
import NotificationManager from './NotificationManager';
import MobileBottomNav from './MobileBottomNav';
import { useAppStore } from '../store/appStore';
import { useAuthStore } from '../store/authStore';
import ServerDataPreloader from './ServerDataPreloader';
import socket from '../lib/socket';
import UserControlPanel from './UserControlPanel';
import VoicePanel from './VoicePanel';
import ClipReadyToast from './ui/ClipReadyToast';
import UpdateNotification from './UpdateNotification';
import MutedMicAlert from './MutedMicAlert';
import QuickSwitcherModal from './QuickSwitcherModal';
import GlobalAnnouncementBanner from './GlobalAnnouncementBanner';
import { hasActiveEscapeHandlers } from '../lib/useEscapeKey';
import { markServerAsRead, markAllDmsAsRead } from '../lib/markAsRead';
import { useTranslation } from 'react-i18next';

export default function Layout() {
  const { t } = useTranslation();
  const { user, isImpersonating } = useAuthStore();
  const {
    selectedServerId,
    selectedDmId,
    activeStreamFocus,
    isStreamChatOpen,
    streamSplitLayout,
    streamChatSplitPct,
    setStreamChatSplitPct,
    localScreenShareStream,
    remoteScreenShares,
    isRightSidebarOpen,
    isMobileNavOpen,
    setVoiceParticipants,
    connectedVoiceChannelId,
    mobileTab,
  } = useAppStore();
  const [isQuickSwitcherOpen, setIsQuickSwitcherOpen] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [isResizingSplit, setIsResizingSplit] = useState(false);

  const focusedStream = activeStreamFocus
    ? (activeStreamFocus === user?.id ? localScreenShareStream : remoteScreenShares[activeStreamFocus])
    : null;
  const hasFocusedStream = Boolean(activeStreamFocus && focusedStream);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsQuickSwitcherOpen((prev) => !prev);
      }
    };
    const handleOpenQuickSwitcher = () => setIsQuickSwitcherOpen(true);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('drocsid:open-quick-switcher', handleOpenQuickSwitcher);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('drocsid:open-quick-switcher', handleOpenQuickSwitcher);
    };
  }, []);

  useEffect(() => {
    if (!user?.id || isImpersonating) return;

    const handleMarkReadShortcut = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (document.fullscreenElement) return;
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== 'Escape' && e.code !== 'Escape') return;
      if (hasActiveEscapeHandlers()) return;

      e.preventDefault();
      if (selectedServerId) {
        void markServerAsRead(user.id, selectedServerId, true);
      } else {
        void markAllDmsAsRead(user.id, true);
      }
    };

    window.addEventListener('keydown', handleMarkReadShortcut);
    return () => window.removeEventListener('keydown', handleMarkReadShortcut);
  }, [user?.id, isImpersonating, selectedServerId]);

  useEffect(() => {
    socket.emit('request-voice-states');
    
    const handleConnect = () => {
      socket.emit('request-voice-states');
    };

    const handleVoiceParticipantsUpdate = (data: { channelId: string, participants: any[] }) => {
      console.log(`[Socket] Réception d'une mise à jour de la liste des participants vocaux (Source de vérité = Serveur/LiveKit Webhook) :`, data);
	    setVoiceParticipants(data.channelId, data.participants);
    };

    socket.on('connect', handleConnect);
    socket.on('voice-participants-update', handleVoiceParticipantsUpdate);

    return () => {
      socket.off('connect', handleConnect);
      socket.off('voice-participants-update', handleVoiceParticipantsUpdate);
    };
  }, [setVoiceParticipants]);

  return (
    <div className="flex flex-col h-full w-full bg-zinc-900 text-zinc-100 overflow-hidden relative overscroll-none">
      <GlobalAnnouncementBanner />
      <div className="flex flex-1 min-h-0 overflow-hidden relative">
      <ServerDataPreloader />
      <WebRTCManager />
      <NotificationManager />
      <ScreenShareViewer />
      <MobileVoiceControl />
      <UpdateNotification />
      <MutedMicAlert />
      <ClipReadyToast />
      
      {/* Navigation (ServerList + ChannelList/DMSidebar) */}
      <div className={`flex flex-col h-full w-full md:w-[312px] bg-zinc-950 flex-shrink-0 border-r border-zinc-800/50 pb-[60px] md:pb-0 ${isMobileNavOpen ? 'flex' : 'hidden'} md:flex`}>
        <div className="flex flex-1 min-h-0 overflow-hidden relative">
          
          {/* Desktop Left-most Server Bar OR Mobile 'servers' tab */}
          <div className={`${mobileTab === 'servers' ? 'flex' : 'hidden'} md:flex shrink-0 z-10 bg-zinc-950 h-full`}>
            <ServerList />
          </div>
 
          {/* Mobile content wrapper (hidden on desktop) */}
          <div className={`flex-1 min-h-0 overflow-hidden flex flex-col w-full h-full bg-zinc-900 md:hidden ${mobileTab === 'servers' ? 'rounded-tl-2xl' : ''}`}>
             {mobileTab === 'profile' ? (
                <div className="flex-1 flex flex-col pt-6 px-4 gap-4">
                  <h2 className="text-2xl font-bold">{t('userPanel.profileAndSettings', 'Profil & Paramètres')}</h2>
                  <div className="rounded-xl bg-zinc-950 border border-zinc-800">
                     <UserControlPanel menuPlacement="bottom" />
                  </div>
                  <p className="text-zinc-500 text-sm mt-4 px-2">
                    {t('userPanel.clickProfileHint', 'Cliquez sur votre profil pour ouvrir les paramètres complets.')}
                  </p>
                </div>
             ) : mobileTab === 'notifications' ? (
                <div className="flex-1 flex flex-col overflow-hidden">
                  <RightSidebar forceTab="notifications" />
                </div>
             ) : mobileTab === 'messages' ? (
                <DMSidebar />             
             ) : mobileTab === 'channels' ? (
                 <ChannelList />
             ) : (
                <ChannelList />
             )}
          </div>

          {/* Desktop content wrapper (hidden on mobile) */}
          <div className="hidden md:flex flex-1 min-h-0 overflow-hidden flex-col">
              {selectedServerId === null ? <DMSidebar /> : <ChannelList />}
          </div>
        </div>

        {connectedVoiceChannelId && <VoicePanel />}
        <div className="hidden md:block">
          <UserControlPanel />
        </div>
      </div>

      <MobileBottomNav />

      {/* Main Content (ChatArea/DMChatArea/FriendsDashboard + optional FocusedScreenShare split) */}
      <div
        ref={splitContainerRef}
        className={`flex-1 h-full min-w-0 min-h-0 ${!isMobileNavOpen ? 'flex' : 'hidden'} md:flex flex-col ${
          hasFocusedStream && isStreamChatOpen && streamSplitLayout === 'horizontal'
            ? 'md:flex-row'
            : 'md:flex-col'
        } ${isResizingSplit ? 'select-none' : ''}`}
      >
        {hasFocusedStream && (
          <div
            className={
              isStreamChatOpen
                ? 'flex flex-col min-w-0 min-h-0 h-[38%] min-h-[180px] shrink-0 md:h-auto md:min-h-0 md:flex-1 md:shrink'
                : 'flex flex-col flex-1 min-w-0 min-h-0'
            }
          >
            <FocusedScreenShare />
          </div>
        )}

        {hasFocusedStream && isStreamChatOpen && (
          <div
            role="separator"
            aria-orientation={streamSplitLayout === 'horizontal' ? 'vertical' : 'horizontal'}
            onPointerDown={(e) => {
              e.preventDefault();
              setIsResizingSplit(true);
              const handleMove = (ev: PointerEvent) => {
                const container = splitContainerRef.current;
                if (!container) return;
                const rect = container.getBoundingClientRect();
                if (streamSplitLayout === 'horizontal') {
                  if (rect.width <= 0) return;
                  const chatWidth = rect.right - ev.clientX;
                  setStreamChatSplitPct((chatWidth / rect.width) * 100);
                } else {
                  if (rect.height <= 0) return;
                  const chatHeight = rect.bottom - ev.clientY;
                  setStreamChatSplitPct((chatHeight / rect.height) * 100);
                }
              };
              const handleUp = () => {
                setIsResizingSplit(false);
                window.removeEventListener('pointermove', handleMove);
                window.removeEventListener('pointerup', handleUp);
              };
              window.addEventListener('pointermove', handleMove);
              window.addEventListener('pointerup', handleUp);
            }}
            className={`hidden md:flex items-center justify-center bg-zinc-900 hover:bg-indigo-500/70 transition-colors shrink-0 z-10 ${
              streamSplitLayout === 'horizontal'
                ? 'w-1.5 cursor-col-resize border-l border-zinc-800'
                : 'h-1.5 cursor-row-resize border-t border-zinc-800'
            }`}
            title={t('voice.resizePanel', 'Redimensionner le panneau')}
          >
            <div
              className={`rounded-full bg-zinc-600 ${
                streamSplitLayout === 'horizontal' ? 'w-0.5 h-8' : 'h-0.5 w-8'
              }`}
            />
          </div>
        )}

        {(!hasFocusedStream || isStreamChatOpen) && (
          <div
            style={
              hasFocusedStream
                ? ({ ['--stream-chat-size' as any]: `${streamChatSplitPct}%` } as React.CSSProperties)
                : undefined
            }
            className={
              hasFocusedStream
                ? streamSplitLayout === 'horizontal'
                  ? 'flex flex-1 min-w-0 min-h-0 md:flex-none md:w-[var(--stream-chat-size)] md:min-w-[280px] md:max-w-[65%] border-t md:border-t-0 border-zinc-800'
                  : 'flex flex-1 min-w-0 min-h-0 md:flex-none md:h-[var(--stream-chat-size)] md:min-h-[220px] md:max-h-[65%] border-t md:border-t-0 border-zinc-800'
                : 'flex flex-1 min-w-0 min-h-0'
            }
          >
            {selectedServerId === null ? (
              selectedDmId ? <DMChatArea key={`dm-${selectedDmId}`} /> : <FriendsDashboard />
            ) : (
              <ChatArea key={`server-${selectedServerId}`} />
            )}
          </div>
        )}
      </div>

      {/* Right Sidebar */}
      <AnimatePresence>
        {isRightSidebarOpen && (selectedServerId !== null || selectedDmId !== null) && (
          <motion.div 
            initial={{ x: '100%', opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '100%', opacity: 0 }}
            transition={{ type: 'spring', damping: 25, stiffness: 200 }}
            className={`absolute right-0 top-0 bottom-0 z-40 md:relative flex w-full md:w-72 bg-zinc-900 md:bg-transparent`}
          >
            <RightSidebar />
          </motion.div>
        )}
      </AnimatePresence>
      </div>
      <QuickSwitcherModal
        isOpen={isQuickSwitcherOpen}
        onClose={() => setIsQuickSwitcherOpen(false)}
      />
    </div>
  );
}
