import { useState, useEffect } from 'react';
import { Eye, Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const previewCache = new Map<string, any | null>();
const pendingPreviewRequests = new Map<string, Promise<any | null>>();

const SENSITIVE_PARAM_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'auth',
  'authorization',
  'key',
  'api_key',
  'apikey',
  'secret',
  'password',
  'passwd',
  'pwd',
  'sig',
  'signature',
  'x-amz-signature',
  'x-amz-credential',
  'invite',
  'session',
  'session_id',
  'jwt',
  'code',
  'otp',
  'reset',
]);

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home')
  ) {
    return true;
  }

  // IPv4 loopback, private, link-local, or unspecified
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // IPv6 loopback / link-local / ULA
  if (host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true;
  }

  return false;
}

function parseSafePreviewTarget(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return null;
    }
    if (/^\/invite(\/|$)/i.test(parsed.pathname)) {
      return null;
    }
    for (const [paramKey] of parsed.searchParams.entries()) {
      const lowerKey = paramKey.toLowerCase();
      if (SENSITIVE_PARAM_KEYS.has(lowerKey) || lowerKey.includes('token') || lowerKey.includes('secret')) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

async function fetchMicrolinkMetadata(url: string): Promise<any | null> {
  if (previewCache.has(url)) {
    return previewCache.get(url) ?? null;
  }

  let pending = pendingPreviewRequests.get(url);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await fetch(`https://api.microlink.io?url=${encodeURIComponent(url)}`);
        if (!res.ok) {
          previewCache.set(url, null);
          return null;
        }
        const json = await res.json();
        if (json.status === 'success' && json.data) {
          previewCache.set(url, json.data);
          return json.data;
        }
        previewCache.set(url, null);
        return null;
      } catch {
        previewCache.set(url, null);
        return null;
      } finally {
        pendingPreviewRequests.delete(url);
      }
    })();

    pendingPreviewRequests.set(url, pending);
  }

  return pending;
}

interface LinkPreviewProps {
  url: string;
  isPrivate?: boolean;
}

export default function LinkPreview({ url, isPrivate = false }: LinkPreviewProps) {
  const { t } = useTranslation();
  const safeTarget = parseSafePreviewTarget(url);
  const hasCached = previewCache.has(url);

  const [manualLoadAllowed, setManualLoadAllowed] = useState(false);
  const [data, setData] = useState<any>(() => (hasCached ? previewCache.get(url) : null));
  const [loading, setLoading] = useState(() => Boolean(safeTarget && (!isPrivate || hasCached) && !hasCached));

  const shouldFetch = Boolean(safeTarget && (!isPrivate || manualLoadAllowed || hasCached));

  useEffect(() => {
    setManualLoadAllowed(false);
    if (!safeTarget) {
      setData(null);
      setLoading(false);
      return;
    }
    if (previewCache.has(url)) {
      setData(previewCache.get(url));
      setLoading(false);
      return;
    }
    setData(null);
    setLoading(!isPrivate);
  }, [url, isPrivate, safeTarget?.href]);

  useEffect(() => {
    if (!shouldFetch) {
      setLoading(false);
      return;
    }

    if (previewCache.has(url)) {
      setData(previewCache.get(url));
      setLoading(false);
      return;
    }

    let isMounted = true;
    setLoading(true);

    void fetchMicrolinkMetadata(url).then((result) => {
      if (!isMounted) return;
      setData(result);
      setLoading(false);
    });

    return () => {
      isMounted = false;
    };
  }, [url, shouldFetch]);

  if (!safeTarget) return null;

  if (isPrivate && !manualLoadAllowed && !hasCached) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setManualLoadAllowed(true);
        }}
        className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-zinc-800/70 hover:bg-zinc-800 border border-zinc-700/60 text-[11px] text-zinc-400 hover:text-zinc-200 transition-colors w-fit"
        title={t(
          'chatArea.loadPrivateLinkPreviewTooltip',
          'Par confidentialité, les aperçus externes ne sont pas chargés automatiquement en MP.'
        )}
      >
        <Lock className="w-3 h-3 text-zinc-500 shrink-0" />
        <span>
          {t('chatArea.loadLinkPreviewFor', {
            host: safeTarget.hostname,
            defaultValue: `Charger l'aperçu ({{host}})`,
          })}
        </span>
        <Eye className="w-3 h-3 text-indigo-400 shrink-0" />
      </button>
    );
  }

  if (loading) return null;
  if (!data || (!data.title && !data.image)) return null;

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-2 flex flex-col max-w-md bg-zinc-800/50 rounded-md overflow-hidden border border-zinc-700/50 hover:bg-zinc-800 transition-colors"
    >
      <div className="p-3">
        <div className="text-zinc-300 font-semibold text-sm truncate">{data.title || data.publisher}</div>
        {data.description && (
          <div className="text-zinc-400 text-xs mt-1 line-clamp-2">{data.description}</div>
        )}
      </div>
      {data.image?.url && (
        <img
          src={data.image.url}
          alt="Preview"
          className="w-full max-h-64 object-cover border-t border-zinc-700/50"
          referrerPolicy="no-referrer"
        />
      )}
    </a>
  );
}
