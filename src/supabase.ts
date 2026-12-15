import { createClient } from '@supabase/supabase-js';

// Load initial config from localStorage to support instance switching
export const resetInstanceConfig = () => {
  localStorage.removeItem('drocsid-current-instance-id');
  localStorage.setItem('drocsid-current-instance-id', 'default');
  window.location.reload();
};

const getInitialConfig = () => {
  const currentId = localStorage.getItem('drocsid-current-instance-id') || 'default';
  const instancesRaw = localStorage.getItem('drocsid-instances');
  
  if (instancesRaw) {
    try {
      const instances = JSON.parse(instancesRaw);
      const current = instances.find((i: any) => i.id === currentId);
      if (current) {
        return {
          url: current.supabaseUrl,
          key: current.supabaseAnonKey
        };
      }
    } catch (e) {
      console.error('Failed to parse instances for supabase initialization', e);
    }
  }

  return {
    url: import.meta.env.VITE_SUPABASE_URL || '',
    key: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || ''
  };
};

const config = getInitialConfig();
const supabaseUrl = config.url;
const supabaseAnonKey = config.key;

export const getSupabaseConfig = () => ({
  url: supabaseUrl,
  anonKey: supabaseAnonKey,
});

// Generate a unique storage key based on the project reference to avoid session conflicts between instances
const getProjectRef = (url: string) => {
  if (!url) return 'default';
  try {
    const hostname = new URL(url).hostname;
    return hostname.split('.')[0];
  } catch (e) {
    return 'default';
  }
};

const projectRef = getProjectRef(supabaseUrl);
const storageKey = `drocsid-auth-${projectRef}`;

if (!supabaseUrl || !supabaseAnonKey) {
  console.error('Supabase URL or Anon Key is missing. Please check your environment variables or instance settings.');
} else {
  console.log(`Supabase initialized for project: ${projectRef}`);
}

const DUMMY_URL = 'https://dummy.supabase.co';
const DUMMY_KEY = 'dummy-key';

const authLockQueues = new Map<string, Promise<void>>();

const inProcessAuthLock = async <R>(
  name: string,
  _acquireTimeout: number,
  fn: () => Promise<R>
): Promise<R> => {
  const prev = authLockQueues.get(name) ?? Promise.resolve();

  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });

  const nextTail = prev.then(() => current, () => current);
  authLockQueues.set(name, nextTail);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (authLockQueues.get(name) === nextTail) {
      authLockQueues.delete(name);
    }
  }
};

export const supabase = createClient(supabaseUrl || DUMMY_URL, supabaseAnonKey || DUMMY_KEY, {
  auth: {
    storageKey: storageKey,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
    storage: window.localStorage,
    lock: inProcessAuthLock
  }
});

export async function getFreshAccessToken(forceRefresh = false): Promise<string | null> {
  try {
    let { data: { session } } = await supabase.auth.getSession();
    if (!session) return null;

    const isNearExpiry = session.expires_at ? session.expires_at * 1000 < Date.now() + 120000 : false;
    if (forceRefresh || isNearExpiry) {
      const { data, error } = await supabase.auth.refreshSession();
      if (!error && data?.session) {
        session = data.session;
      } else if (error) {
        console.warn('[Auth] refreshSession failed:', error.message);
        const status = (error as any)?.status;
        if (forceRefresh && (status === 400 || status === 401 || status === 403 || /refresh|session/i.test(error.message))) {
          return null;
        }
      }
    }

    return session?.access_token || null;
  } catch {
    return null;
  }
}
