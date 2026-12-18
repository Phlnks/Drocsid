import { PanelBottomClose, PanelRightClose } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../../store/appStore';
import { useAuthStore } from '../../store/authStore';
import { Tooltip } from './Tooltip';

interface StreamChatHideButtonProps {
  className?: string;
  showLabel?: boolean;
}

export default function StreamChatHideButton({
  className = '',
  showLabel = false,
}: StreamChatHideButtonProps) {
  const { t } = useTranslation();
  const { user } = useAuthStore();
  const {
    activeStreamFocus,
    localScreenShareStream,
    remoteScreenShares,
    isStreamChatOpen,
    setIsStreamChatOpen,
    streamSplitLayout,
  } = useAppStore();

  const focusedStream = activeStreamFocus
    ? activeStreamFocus === user?.id
      ? localScreenShareStream
      : remoteScreenShares[activeStreamFocus]
    : null;

  if (!focusedStream || !isStreamChatOpen) return null;

  const DesktopIcon =
    streamSplitLayout === 'vertical' ? PanelBottomClose : PanelRightClose;

  return (
    <Tooltip content={t('voice.hideChatTooltip', 'Replier le panneau de chat')} side="bottom">
      <button
        type="button"
        onClick={() => setIsStreamChatOpen(false)}
        aria-label={t('voice.hideChat', 'Masquer chat')}
        className={`inline-flex items-center gap-1.5 p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/50 transition-colors shrink-0 ${className}`}
      >
        <PanelBottomClose className="w-5 h-5 md:hidden" />
        <DesktopIcon className="w-5 h-5 hidden md:block" />
        {showLabel && (
          <span className="hidden xl:inline text-xs font-medium">
            {t('voice.hideChat', 'Masquer chat')}
          </span>
        )}
      </button>
    </Tooltip>
  );
}
