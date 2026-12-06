import { io } from "socket.io-client";
import { getFreshAccessToken } from "../supabase";

// Load initial config from localStorage to support instance switching
const getInitialSocketUrl = () => {
  const currentId = localStorage.getItem('drocsid-current-instance-id') || 'default';
  const instancesRaw = localStorage.getItem('drocsid-instances');
  
  if (instancesRaw) {
    try {
      const instances = JSON.parse(instancesRaw);
      const current = instances.find((i: any) => i.id === currentId);
      if (current) {
        return current.socketUrl;
      }
    } catch (e) {
      console.error('Failed to parse instances for socket initialization', e);
    }
  }

  if (import.meta.env.VITE_BACKEND_URL) {
    return import.meta.env.VITE_BACKEND_URL;
  } else if (window.location.origin === 'file://' || window.location.origin === 'drocsid://app') {
    // Fallback for built Electron app if VITE_BACKEND_URL is missing
    return 'http://localhost:3000'; 
  }
  return window.location.origin;
};

const backendUrl = getInitialSocketUrl();

let forceRefreshNextConnect = false;

const socket = io(backendUrl, {
  autoConnect: false,
  transports: ['websocket'], // FORCE WebSockets
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
  timeout: 20000,
  auth: async (cb) => {
    const shouldForce = forceRefreshNextConnect;
    forceRefreshNextConnect = false;
    const token = await getFreshAccessToken(shouldForce);
    cb({ token: token || '' });
  },
});

socket.on('connect', () => {
  forceRefreshNextConnect = false;
  console.log('Socket connected successfully to:', backendUrl);
});

socket.on('connect_error', (error) => {
  if (error?.message?.includes('Unauthorized')) {
    forceRefreshNextConnect = true;
  }
  console.error('Socket connection error:', error.message, 'URL:', backendUrl);
});

export default socket;
