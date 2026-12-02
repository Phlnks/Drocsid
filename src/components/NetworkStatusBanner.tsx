import { useEffect, useRef, useState } from 'react';
import { WifiOff, RefreshCw, CheckCircle2, AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import socket from '../lib/socket';

export default function NetworkStatusBanner() {
  const { t } = useTranslation();
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isSocketConnected, setIsSocketConnected] = useState(socket.connected);
  const [graceElapsed, setGraceElapsed] = useState(false);
  const [justReconnected, setJustReconnected] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);

  const hadVisibleOutageRef = useRef(false);
  const reconnectedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setGraceElapsed(true);
    }, 3500);

    const handleOnline = () => {
      setIsOnline(true);
      if (!socket.connected) {
        socket.connect();
      }
    };

    const handleOffline = () => {
      setIsOnline(false);
      hadVisibleOutageRef.current = true;
    };

    const handleConnect = () => {
      setIsSocketConnected(true);
      setIsRetrying(false);
      if (hadVisibleOutageRef.current) {
        hadVisibleOutageRef.current = false;
        setJustReconnected(true);
        if (reconnectedTimerRef.current) clearTimeout(reconnectedTimerRef.current);
        reconnectedTimerRef.current = setTimeout(() => {
          setJustReconnected(false);
        }, 2500);
      }
    };

    const handleDisconnect = () => {
      setIsSocketConnected(false);
    };

    const handleConnectError = () => {
      setIsSocketConnected(false);
      setIsRetrying(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);

    return () => {
      clearTimeout(timer);
      if (reconnectedTimerRef.current) clearTimeout(reconnectedTimerRef.current);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
    };
  }, []);

  const showOffline = !isOnline;
  const showSocketLost = isOnline && !isSocketConnected && graceElapsed;

  useEffect(() => {
    if (showOffline || showSocketLost) {
      hadVisibleOutageRef.current = true;
    }
  }, [showOffline, showSocketLost]);

  const handleManualRetry = () => {
    setIsRetrying(true);
    if (typeof navigator !== 'undefined') {
      setIsOnline(navigator.onLine);
    }
    if (!socket.connected) {
      socket.connect();
    }
    setTimeout(() => setIsRetrying(false), 1500);
  };

  if (!showOffline && !showSocketLost && !justReconnected) {
    return null;
  }

  if (justReconnected && isOnline && isSocketConnected) {
    return (
      <div
        role="status"
        className="w-full bg-emerald-600/95 text-white px-4 py-1.5 text-xs font-medium flex items-center justify-center gap-2 shrink-0 z-50 shadow-sm"
      >
        <CheckCircle2 className="w-4 h-4 shrink-0" />
        <span>{t('network.reconnected', 'Connexion rétablie')}</span>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className={`w-full px-4 py-1.5 text-xs font-medium flex items-center justify-center gap-3 shrink-0 z-50 shadow-sm ${
        showOffline
          ? 'bg-red-600/95 text-white'
          : 'bg-amber-600/95 text-zinc-950'
      }`}
    >
      <div className="flex items-center gap-2">
        {showOffline ? (
          <WifiOff className="w-4 h-4 shrink-0" />
        ) : (
          <AlertTriangle className="w-4 h-4 shrink-0" />
        )}
        <span>
          {showOffline
            ? t(
                'network.offline',
                'Vous êtes hors ligne. Vérifiez votre connexion Internet.'
              )
            : t(
                'network.realtimeDisconnected',
                'Connexion temps réel interrompue — reconnexion en cours...'
              )}
        </span>
      </div>

      <button
        type="button"
        onClick={handleManualRetry}
        disabled={isRetrying}
        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded font-semibold transition-colors ${
          showOffline
            ? 'bg-white/20 hover:bg-white/30 text-white'
            : 'bg-zinc-950/20 hover:bg-zinc-950/30 text-zinc-950'
        } disabled:opacity-60`}
      >
        <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} />
        <span>{t('network.retry', 'Réessayer')}</span>
      </button>
    </div>
  );
}
