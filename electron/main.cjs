const { app, BrowserWindow, shell, ipcMain, desktopCapturer, Tray, Menu, MenuItem, clipboard, globalShortcut, Notification, nativeImage, protocol, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { spawn } = require('child_process');
const { uIOhook, UiohookKey } = require('uiohook-napi');

// Reverse map for uIOhook keycodes -> String (e.g. 'Space', 'A', 'Alt')
const uiohookToKeyString = {};
for (const [keyName, code] of Object.entries(UiohookKey)) {
  uiohookToKeyString[code] = keyName;
}

const contextMenuLabels = {
  fr: {
    addToDictionary: 'Ajouter au dictionnaire',
    noSuggestions: 'Aucune suggestion trouvée',
    cut: 'Couper',
    copy: 'Copier',
    paste: 'Coller',
    selectAll: 'Tout sélectionner'
  },
  en: {
    addToDictionary: 'Add to Dictionary',
    noSuggestions: 'No suggestions found',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    selectAll: 'Select All'
  },
  es: {
    addToDictionary: 'Añadir al diccionario',
    noSuggestions: 'Sin sugerencias',
    cut: 'Cortar',
    copy: 'Copiar',
    paste: 'Pegar',
    selectAll: 'Seleccionar todo'
  }
};

const {
  Room,
  AudioSource,
  AudioFrame,
  LocalAudioTrack,
  TrackPublishOptions,
  TrackSource,
  dispose,
} = require('@livekit/rtc-node');

let autoUpdater = null;
try {
  const updaterModule = require('electron-updater');
  autoUpdater = updaterModule.autoUpdater;
} catch (e) {
  console.warn('[main] electron-updater non chargé:', e.message);
}

console.log('[main] loaded');

let livekitAppAudioConfig = {
  url: process.env.LIVEKIT_URL || null,
  token: null,
};

let livekitAudioRoom = null;
let livekitAppAudioSource = null;
let livekitAppAudioTrack = null;
let livekitAppAudioPublication = null;
let livekitAppAudioConnected = false;

const debugLogPath = path.join(app.getPath('temp'), 'drocsid-main.log');
const debugLog = (msg) => {
  try {
    fs.appendFileSync(debugLogPath, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
};

// Force app name early
app.name = 'Drocsid';

// Register custom protocol as privileged before app is ready
protocol.registerSchemesAsPrivileged([
  { scheme: 'drocsid', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
]);

let mainWindow = null;
let tray = null;
let isQuitting = false;

function createWindow() {
  // Use logo.png for taskbar window icon
  const possibleIcons = [
    path.join(__dirname, '../public/logo.png'),
    path.join(__dirname, '../logo.png'),
    path.join(process.resourcesPath, 'public/logo.png'),
    path.join(process.resourcesPath, 'logo.png'),
    path.join(process.resourcesPath, 'app/public/logo.png'),
    path.join(__dirname, '../public/favicon.png'),
    path.join(__dirname, 'icon.png')
  ];
  const iconPath = possibleIcons.find(p => fs.existsSync(p)) || possibleIcons[0];

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 800,
    minHeight: 600,
    icon: iconPath,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.cjs'),
      backgroundThrottling: false,
      spellcheck: true,
    },
    autoHideMenuBar: true,
    fullscreenable: true,
    title: "Drocsid",
  });

  // Spellchecker configuration based on user selected language
  try {
    const currentLang = getAppLanguage();
    const spellcheckLangs = currentLang === 'fr' 
      ? ['fr', 'fr-FR', 'en-US'] 
      : currentLang === 'es' 
        ? ['es', 'es-ES', 'en-US'] 
        : ['en-US', 'fr'];
    mainWindow.webContents.session.setSpellCheckerLanguages(spellcheckLangs);
  } catch (e) {
    debugLog(`[Spellcheck] Lang setup failed: ${e?.message || e}`);
  }

  // Native context menu for spell checking and standard text editing
  mainWindow.webContents.on('context-menu', (event, params) => {
    if (params.isEditable || (params.dictionarySuggestions && params.dictionarySuggestions.length > 0)) {
      const lang = getAppLanguage();
      const labels = contextMenuLabels[lang] || contextMenuLabels.fr;
      const menu = new Menu();

      // 1. Spellcheck suggestions
      if (params.dictionarySuggestions && params.dictionarySuggestions.length > 0) {
        for (const suggestion of params.dictionarySuggestions) {
          menu.append(new MenuItem({
            label: suggestion,
            click: () => mainWindow.webContents.replaceMisspelling(suggestion)
          }));
        }
        if (params.misspelledWord) {
          menu.append(new MenuItem({
            label: `${labels.addToDictionary} "${params.misspelledWord}"`,
            click: () => mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
          }));
        }
        menu.append(new MenuItem({ type: 'separator' }));
      } else if (params.misspelledWord) {
        menu.append(new MenuItem({
          label: labels.noSuggestions,
          enabled: false
        }));
        menu.append(new MenuItem({
          label: `${labels.addToDictionary} "${params.misspelledWord}"`,
          click: () => mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
        }));
        menu.append(new MenuItem({ type: 'separator' }));
      }

      // 2. Standard edit actions
      menu.append(new MenuItem({
        label: labels.cut,
        role: 'cut',
        enabled: params.editFlags.canCut
      }));
      menu.append(new MenuItem({
        label: labels.copy,
        role: 'copy',
        enabled: params.editFlags.canCopy
      }));
      menu.append(new MenuItem({
        label: labels.paste,
        role: 'paste',
        enabled: params.editFlags.canPaste
      }));
      menu.append(new MenuItem({ type: 'separator' }));
      menu.append(new MenuItem({
        label: labels.selectAll,
        role: 'selectAll',
        enabled: params.editFlags.canSelectAll
      }));

      menu.popup({ window: mainWindow });
    }
  });

  if (process.platform === 'win32') {
    app.setAppUserModelId("com.drocsid.app");
  }

  const startUrl = process.env.ELECTRON_START_URL || `drocsid://app/index.html`;
  
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  const handleAuthRedirect = (event, url) => {
    // Catch Supabase OAuth redirects either to .run.app, .onrender.com or custom domains
    const isAuthCallback = (url.includes('#access_token=') || url.includes('?code='));
    const isKnownDomain = url.includes('.run.app') || url.includes('.onrender.com') || url.includes('localhost:3000') || url.includes('drocsid://');
    
    if (isAuthCallback && isKnownDomain) {
      event.preventDefault();
      const urlObj = new URL(url);
      const finalUrl = `${startUrl}${urlObj.search}${urlObj.hash}`;
      mainWindow.loadURL(finalUrl);
      return;
    }

    // Safety fallback: Prevent navigating mainWindow away to raw external media/archive files
    if (url.match(/\.(png|jpg|jpeg|gif|webp|svg|mp4|webm|mp3|wav|ogg|pdf|zip|exe|tar|gz)$/i)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  };

  mainWindow.webContents.on('will-navigate', handleAuthRedirect);
  mainWindow.webContents.on('will-redirect', handleAuthRedirect);

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      return false;
    }
  });

  const allowedPermissions = [
    'media',
    'mediaKeySystem',
    'microphone',
    'camera',
    'notifications',
    'clipboard-read',
    'clipboard-sanitized-write',
    'fullscreen'
  ];

  mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    if (allowedPermissions.includes(permission)) {
      callback(true);
    } else {
      callback(false);
    }
  });

  mainWindow.webContents.session.setPermissionCheckHandler((webContents, permission) => {
    return allowedPermissions.includes(permission);
  });

  mainWindow.loadURL(startUrl);

  mainWindow.on('focus', () => syncVoiceOverlayWindow());
  mainWindow.on('blur', () => syncVoiceOverlayWindow());
  mainWindow.on('minimize', () => syncVoiceOverlayWindow());
  mainWindow.on('restore', () => syncVoiceOverlayWindow());
  mainWindow.on('show', () => syncVoiceOverlayWindow());
  mainWindow.on('hide', () => syncVoiceOverlayWindow());
  mainWindow.on('closed', () => {
    destroyVoiceOverlayWindow();
  });
}

function createTray() {
  const possibleIcons = [
    path.join(__dirname, '../public/logo.png'),
    path.join(__dirname, '../public/logo-bg.png'),
    path.join(__dirname, '../public/favicon.png'),
    path.join(__dirname, '../logo-opaque.png'),
    path.join(__dirname, '../logo.png'),
    path.join(__dirname, '../favicon.png'),
    path.join(__dirname, '../public/favicon.ico'),
    path.join(__dirname, 'icon.png'),
    path.join(process.resourcesPath, 'public/logo-bg.png'),
    path.join(process.resourcesPath, 'logo-opaque.png'),
    path.join(process.resourcesPath, 'logo.png'),
    path.join(process.resourcesPath, 'favicon.png'),
    path.join(process.resourcesPath, 'app/public/logo-bg.png'),
    path.join(process.resourcesPath, 'app/logo-opaque.png'),
    path.join(process.resourcesPath, 'app/logo.png'),
    path.join(process.resourcesPath, 'app/favicon.png')
  ];
  const iconPath = possibleIcons.find(p => fs.existsSync(p));
  
  if (!iconPath) {
    console.error("Could not find icon for tray. Tray might be invisible.");
    // Log available resources and current path to help debug
    console.log("Current __dirname:", __dirname);
    if (fs.existsSync(process.resourcesPath)) {
        console.log("Resources path:", process.resourcesPath);
        try {
            console.log("Resources path contents:", fs.readdirSync(process.resourcesPath));
            const appPath = path.join(process.resourcesPath, 'app');
            if (fs.existsSync(appPath)) {
                console.log("App path contents:", fs.readdirSync(appPath));
            }
        } catch (e) {
            console.log("Error reading resources path:", e);
        }
    }
    tray = new Tray(nativeImage.createEmpty());
  } else {
    console.log("Found tray icon at:", iconPath);
    let img = nativeImage.createFromPath(iconPath);
    if (img.getSize().width > 32) img = img.resize({ width: 24, height: 24 });
    tray = new Tray(img);
  }

  const contextMenu = Menu.buildFromTemplate([
    { label: 'Ouvrir Drocsid', click: () => mainWindow.show() },
    { type: 'separator' },
    { label: 'Quitter', click: () => {
        isQuitting = true;
        app.quit();
      } 
    }
  ]);
  tray.setToolTip('Drocsid');
  tray.setContextMenu(contextMenu);
  tray.on('click', () => {
    mainWindow.show();
  });
}

// ─── Tray Icons Cache ──────────────────────────────────────────────────────
function loadTrayIcons() {
  const load = (names) => {
    const bases = [
      path.join(__dirname, '../public'),
      path.join(__dirname, '../public/tray'),
      path.join(__dirname, '../dist'),
      path.join(__dirname, '../dist/tray'),
      path.join(__dirname, '..'), // For some electron builder setups
      path.join(process.resourcesPath, 'app.asar/dist'),
      path.join(process.resourcesPath, 'app.asar/public'),
      path.join(process.resourcesPath, 'app/dist'),
      path.join(process.resourcesPath, 'app/public'),
      path.join(process.resourcesPath, 'app'),
    ];
    
    for (const base of bases) {
      if (fs.existsSync(base)) {
        for (const name of names) {
          const p = path.join(base, name);
          if (fs.existsSync(p)) {
             try {
               let img = nativeImage.createFromPath(p);
               if (!img.isEmpty()) {
                 const size = img.getSize();
                 if (size.width > 64 || size.width === 0) {
                   img = img.resize({ width: 24, height: 24 });
                 }
                 return img;
               }
             } catch (e) {
               console.error("Error loading image:", e);
             }
          }
        }
      }
    }
    
    // Fallback to basic app icons if specific state icon not found
    for (const base of bases) {
      if (fs.existsSync(base)) {
        for (const name of ['favicon.ico', 'favicon.png', 'logo.png', 'logo-bg.png']) {
          const p = path.join(base, name);
          if (fs.existsSync(p)) {
             try {
               let img = nativeImage.createFromPath(p);
               if (!img.isEmpty()) {
                 const size = img.getSize();
                 if (size.width > 64 || size.width === 0) {
                   img = img.resize({ width: 24, height: 24 });
                 }
                 return img;
               }
             } catch (e) {
               console.error("Error loading fallback image:", e);
             }
          }
        }
      }
    }
    
    return nativeImage.createEmpty();
  };

  return {
    default:   load(['tray-default.png', 'favicon.png', 'logo.png']),
    muted:     load(['tray-muted.png', 'favicon.png', 'logo.png']),
    deafened:  load(['tray-deafened.png', 'favicon.png', 'logo.png']),
    speaking:  load(['tray-speaking-on.png', 'tray-speaking.png', 'favicon.png', 'logo.png']),
    silent:    load(['tray-speaking-off.png', 'tray-silent.png', 'favicon.png', 'logo.png']),
  };
}

let trayIcons = null;
let lastTrayVisualKey = null;
let lastTrayMenuKey = null;

// ─── IPC — mise à jour de l'icône tray ────────────────────────────────────
ipcMain.on('tray-update', (_event, state) => {
  if (!tray) return;
  if (!trayIcons) trayIcons = loadTrayIcons();

  const inVoice = !!state?.inVoice;
  const isMuted = !!state?.isMuted;
  const isDeafened = !!state?.isDeafened;
  const isSpeaking = !!state?.isSpeaking;

  const visualKey = `${inVoice}|${isDeafened}|${isMuted}|${isSpeaking}`;
  if (visualKey !== lastTrayVisualKey) {
    lastTrayVisualKey = visualKey;

    if (!inVoice) {
      tray.setImage(trayIcons.default);
      tray.setToolTip('Drocsid');
    } else if (isDeafened) {
      tray.setImage(trayIcons.deafened);
      tray.setToolTip('Drocsid — Sourdine active');
    } else if (isMuted) {
      tray.setImage(trayIcons.muted);
      tray.setToolTip('Drocsid — Micro coupé');
    } else {
      tray.setImage(isSpeaking ? trayIcons.speaking : trayIcons.silent);
      tray.setToolTip(isSpeaking ? 'Drocsid — En train de parler' : 'Drocsid — En communication');
    }
  }

  const menuKey = `${inVoice}|${isDeafened}|${isMuted}`;
  if (menuKey !== lastTrayMenuKey) {
    lastTrayMenuKey = menuKey;

    // Build context menu based on state (never rebuilt on speaking transitions)
    const menuTemplate = [
      { label: 'Ouvrir Drocsid', click: () => { if (mainWindow) mainWindow.show(); } },
      { type: 'separator' }
    ];

    if (inVoice) {
      menuTemplate.push({
        label: isMuted ? 'Activer le micro' : 'Rendre muet',
        click: () => { if (mainWindow) mainWindow.webContents.send('toggle-mute-global'); }
      });
      menuTemplate.push({
        label: isDeafened ? 'Désactiver la sourdine' : 'Mettre en sourdine',
        click: () => { if (mainWindow) mainWindow.webContents.send('toggle-deafen-global'); }
      });
      menuTemplate.push({
        label: 'Déconnexion',
        click: () => { if (mainWindow) mainWindow.webContents.send('disconnect-voice-global'); }
      });
      menuTemplate.push({ type: 'separator' });
    }

    menuTemplate.push({
      label: 'Quitter',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    });

    tray.setContextMenu(Menu.buildFromTemplate(menuTemplate));
  }
});

let uiohookAvailable = false;
let latestShortcuts = {};

function applyGlobalShortcutFallback() {
  globalShortcut.unregisterAll();
  if (uiohookAvailable) return;

  const tryRegister = (accel, channel) => {
    if (!accel || typeof accel !== 'string') return;
    if (accel.startsWith('Mouse ')) return;
    try {
      globalShortcut.register(accel, () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(channel);
        }
      });
    } catch (e) {
      console.warn(`[ShortcutFallback] Failed to register "${accel}":`, e?.message || e);
    }
  };

  tryRegister(latestShortcuts?.mute, 'toggle-mute-global');
  tryRegister(latestShortcuts?.deafen, 'toggle-deafen-global');
  tryRegister(latestShortcuts?.clipAudio, 'clip-audio-global');
  tryRegister(latestShortcuts?.clipVideo, 'clip-video-global');
}

ipcMain.handle('is-uiohook-available', () => uiohookAvailable);

// Global Shortcuts dynamic configuration
ipcMain.on('update-shortcuts', (event, shortcuts) => {
  latestShortcuts = shortcuts || {};
  applyGlobalShortcutFallback();
});

// Badges
ipcMain.on('set-badge', (event, count) => {
  if (app.setBadgeCount) {
    app.setBadgeCount(count);
  }
});

// Notifications
ipcMain.on('show-notification', (event, { title, body }) => {
  new Notification({ title, body, icon: path.join(__dirname, '../public/logo.png') }).show();
});

ipcMain.on('set-launch-at-startup', (event, enabled) => {
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: app.getPath('exe'),
  });
});

// ─── Translucent In-Game Voice Overlay ─────────────────────────────────────
let voiceOverlayWindow = null;
let voiceOverlayReady = false;
let voiceOverlayBoundsKey = '';
let overlayZOrderTimer = null;
let voiceOverlayState = {
  enabled: true,
  onlyWhenUnfocused: true,
  position: 'top-left',
  opacity: 0.72,
  inVoice: false,
  channelName: '',
  participants: [],
};

function stopOverlayZOrderKeepAlive() {
  if (overlayZOrderTimer) {
    clearInterval(overlayZOrderTimer);
    overlayZOrderTimer = null;
  }
}

function startOverlayZOrderKeepAlive() {
  if (overlayZOrderTimer) return;
  overlayZOrderTimer = setInterval(() => {
    if (
      voiceOverlayWindow &&
      !voiceOverlayWindow.isDestroyed() &&
      voiceOverlayWindow.isVisible()
    ) {
      try {
        voiceOverlayWindow.setAlwaysOnTop(true, 'screen-saver', 1);
      } catch {}
    } else {
      stopOverlayZOrderKeepAlive();
    }
  }, 3000);
}

function destroyVoiceOverlayWindow() {
  stopOverlayZOrderKeepAlive();
  voiceOverlayReady = false;
  voiceOverlayBoundsKey = '';
  if (voiceOverlayWindow && !voiceOverlayWindow.isDestroyed()) {
    try {
      voiceOverlayWindow.destroy();
    } catch {}
  }
  voiceOverlayWindow = null;
}

function computeVoiceOverlayBounds(position, totalParticipants) {
  const MAX_VISIBLE = 10;
  const visibleCount = Math.max(1, Math.min(MAX_VISIBLE, totalParticipants || 0));
  const overflowCount = Math.max(0, (totalParticipants || 0) - MAX_VISIBLE);

  const width = 268;
  const height = 64 + visibleCount * 34 + (overflowCount > 0 ? 24 : 0);
  const margin = 16;

  let area = { x: 0, y: 0, width: 1280, height: 720 };
  try {
    const primary = screen.getPrimaryDisplay();
    if (primary) {
      area = primary.workArea || primary.bounds || area;
    }
  } catch {}

  const pos = position || 'top-left';
  let x = area.x + margin;
  let y = area.y + margin;

  if (pos === 'top-right') {
    x = area.x + area.width - width - margin;
    y = area.y + margin;
  } else if (pos === 'bottom-left') {
    x = area.x + margin;
    y = area.y + area.height - height - margin;
  } else if (pos === 'bottom-right') {
    x = area.x + area.width - width - margin;
    y = area.y + area.height - height - margin;
  }

  return {
    x: Math.round(Math.max(area.x, x)),
    y: Math.round(Math.max(area.y, y)),
    width,
    height,
  };
}

function ensureVoiceOverlayWindow() {
  if (voiceOverlayWindow && !voiceOverlayWindow.isDestroyed()) {
    return voiceOverlayWindow;
  }

  voiceOverlayReady = false;
  voiceOverlayBoundsKey = '';

  const initialBounds = computeVoiceOverlayBounds(
    voiceOverlayState.position,
    voiceOverlayState.participants?.length || 1
  );

  voiceOverlayWindow = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    x: initialBounds.x,
    y: initialBounds.y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'overlay-preload.cjs'),
      backgroundThrottling: false,
    },
  });

  voiceOverlayWindow.setIgnoreMouseEvents(true, { forward: true });
  voiceOverlayWindow.setAlwaysOnTop(true, 'screen-saver', 1);
  voiceOverlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  voiceOverlayWindow.webContents.once('did-finish-load', () => {
    voiceOverlayReady = true;
    if (voiceOverlayWindow && !voiceOverlayWindow.isDestroyed()) {
      voiceOverlayWindow.webContents.send('voice-overlay:data', voiceOverlayState);
    }
  });

  voiceOverlayWindow.on('closed', () => {
    voiceOverlayWindow = null;
    voiceOverlayReady = false;
    voiceOverlayBoundsKey = '';
    stopOverlayZOrderKeepAlive();
  });

  voiceOverlayWindow.loadFile(path.join(__dirname, 'overlay.html'));
  return voiceOverlayWindow;
}

function syncVoiceOverlayWindow() {
  if (isQuitting) {
    destroyVoiceOverlayWindow();
    return;
  }

  const isEnabled = voiceOverlayState.enabled !== false;
  const participantsCount = Array.isArray(voiceOverlayState.participants)
    ? voiceOverlayState.participants.length
    : 0;
  const hasVoice = Boolean(voiceOverlayState.inVoice && participantsCount > 0);
  const onlyWhenUnfocused = voiceOverlayState.onlyWhenUnfocused !== false;

  const isMainFocused = Boolean(
    mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      !mainWindow.isMinimized() &&
      mainWindow.isFocused()
  );

  const shouldShow = isEnabled && hasVoice && (!onlyWhenUnfocused || !isMainFocused);

  if (!shouldShow) {
    stopOverlayZOrderKeepAlive();
    if (voiceOverlayWindow && !voiceOverlayWindow.isDestroyed()) {
      if (voiceOverlayReady) {
        voiceOverlayWindow.webContents.send('voice-overlay:data', {
          ...voiceOverlayState,
          inVoice: false,
        });
      }
      if (voiceOverlayWindow.isVisible()) {
        voiceOverlayWindow.hide();
      }
    }
    return;
  }

  const win = ensureVoiceOverlayWindow();
  const bounds = computeVoiceOverlayBounds(voiceOverlayState.position, participantsCount);
  const boundsKey = `${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}`;
  if (boundsKey !== voiceOverlayBoundsKey) {
    voiceOverlayBoundsKey = boundsKey;
    try {
      win.setBounds(bounds, false);
    } catch {}
  }

  if (voiceOverlayReady) {
    win.webContents.send('voice-overlay:data', voiceOverlayState);
  }

  if (!win.isVisible()) {
    win.showInactive();
  }
  try {
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setAlwaysOnTop(true, 'screen-saver', 1);
  } catch {}
  startOverlayZOrderKeepAlive();
}

ipcMain.on('voice-overlay:update', (_event, payload) => {
  if (!payload || typeof payload !== 'object') return;
  voiceOverlayState = {
    enabled: payload.enabled !== false,
    onlyWhenUnfocused: payload.onlyWhenUnfocused !== false,
    position: payload.position || 'top-left',
    opacity: typeof payload.opacity === 'number' ? payload.opacity : 0.72,
    inVoice: Boolean(payload.inVoice),
    channelName: typeof payload.channelName === 'string' ? payload.channelName : '',
    participants: Array.isArray(payload.participants) ? payload.participants : [],
  };
  syncVoiceOverlayWindow();
});

// --- File-backed localStorage sync for session resilience ---
const storageFilePath = path.join(app.getPath('userData'), 'drocsid-settings.json');
let writeTimeout = null;
let storageCache = null;

function readStorage() {
  if (storageCache) return storageCache;
  try {
    if (fs.existsSync(storageFilePath)) {
      const content = fs.readFileSync(storageFilePath, 'utf8');
      storageCache = JSON.parse(content);
      return storageCache;
    }
  } catch (err) {
    console.error('[Electron Storage] Error reading storage file:', err);
  }
  storageCache = {};
  return storageCache;
}

function getAppLanguage() {
  let lang = 'fr';
  try {
    const storage = readStorage();
    const storedLang = storage['drocsid-language'] || storage['i18nextLng'] || (app.getLocale ? app.getLocale() : 'fr');
    if (storedLang) {
      if (storedLang.startsWith('en')) lang = 'en';
      else if (storedLang.startsWith('es')) lang = 'es';
      else lang = 'fr';
    }
  } catch (e) {}
  return lang;
}

function writeStorageDebounced() {
  if (writeTimeout) clearTimeout(writeTimeout);
  writeTimeout = setTimeout(() => {
    try {
      const dir = path.dirname(storageFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(storageFilePath, JSON.stringify(storageCache, null, 2), 'utf8');
    } catch (err) {
      console.error('[Electron Storage] Error writing storage file:', err);
    }
  }, 200); // 200ms debounce
}

ipcMain.handle('get-saved-storage', () => {
  return readStorage();
});

ipcMain.on('save-storage-key', (event, { key, value }) => {
  const data = readStorage();
  data[key] = value;
  writeStorageDebounced();

  if (key === 'drocsid-language' || key === 'i18nextLng') {
    try {
      const currentLang = getAppLanguage();
      const spellcheckLangs = currentLang === 'fr' 
        ? ['fr', 'fr-FR', 'en-US'] 
        : currentLang === 'es' 
          ? ['es', 'es-ES', 'en-US'] 
          : ['en-US', 'fr'];
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.session) {
        mainWindow.webContents.session.setSpellCheckerLanguages(spellcheckLangs);
      }
    } catch (e) {}
  }
});

ipcMain.on('remove-storage-key', (event, key) => {
  const data = readStorage();
  delete data[key];
  writeStorageDebounced();
});

// ─── Clips & Session Recordings (Local Storage + Progressive Write) ─────────
const CLIPS_DIR_STORAGE_KEY = 'drocsid-clips-directory';
const activeClipWriteStreams = new Map();
let clipStreamSeq = 1;

function getDefaultClipsDirectory() {
  try {
    return path.join(app.getPath('documents'), 'Drocsid Clips');
  } catch {
    return path.join(app.getPath('userData'), 'Clips');
  }
}

function isDirectoryWritable(dirPath) {
  try {
    if (!dirPath || typeof dirPath !== 'string') return false;
    fs.mkdirSync(dirPath, { recursive: true });
    const probePath = path.join(dirPath, `.drocsid-write-test-${Date.now()}`);
    fs.writeFileSync(probePath, 'ok');
    fs.unlinkSync(probePath);
    return true;
  } catch {
    return false;
  }
}

function resolveActiveClipsDirectory() {
  const defaultDir = getDefaultClipsDirectory();
  const data = readStorage();
  const customDir = typeof data[CLIPS_DIR_STORAGE_KEY] === 'string' ? data[CLIPS_DIR_STORAGE_KEY].trim() : '';
  if (customDir && isDirectoryWritable(customDir)) {
    return { directory: customDir, defaultDirectory: defaultDir, isDefault: false, fellBack: false };
  }
  fs.mkdirSync(defaultDir, { recursive: true });
  return {
    directory: defaultDir,
    defaultDirectory: defaultDir,
    isDefault: true,
    fellBack: Boolean(customDir),
  };
}

function sanitizeClipFileName(fileName, fallbackExt = '.webm') {
  const base = path.basename(String(fileName || 'drocsid-clip'));
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
  if (!cleaned) return `drocsid-clip-${Date.now()}${fallbackExt}`;
  return cleaned;
}

ipcMain.handle('clips:get-directory', () => {
  try {
    const resolved = resolveActiveClipsDirectory();
    return { ok: true, ...resolved };
  } catch (err) {
    return { ok: false, error: err?.message || 'Unable to access clips directory' };
  }
});

ipcMain.handle('clips:select-directory', async () => {
  try {
    const current = resolveActiveClipsDirectory();
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Choisir le dossier des clips Drocsid',
      defaultPath: current.directory,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { ok: false, canceled: true, directory: current.directory };
    }
    const chosen = result.filePaths[0];
    if (!isDirectoryWritable(chosen)) {
      return { ok: false, error: 'Dossier non accessible en écriture', directory: current.directory };
    }
    const data = readStorage();
    data[CLIPS_DIR_STORAGE_KEY] = chosen;
    writeStorageDebounced();
    return { ok: true, directory: chosen, defaultDirectory: current.defaultDirectory, isDefault: false };
  } catch (err) {
    return { ok: false, error: err?.message || 'Selection failed' };
  }
});

ipcMain.handle('clips:reset-directory', () => {
  try {
    const data = readStorage();
    delete data[CLIPS_DIR_STORAGE_KEY];
    writeStorageDebounced();
    const defaultDir = getDefaultClipsDirectory();
    fs.mkdirSync(defaultDir, { recursive: true });
    return { ok: true, directory: defaultDir, defaultDirectory: defaultDir, isDefault: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Reset failed' };
  }
});

ipcMain.handle('clips:open-directory', async (_event, targetDir) => {
  try {
    const resolved = resolveActiveClipsDirectory();
    const dirToOpen =
      typeof targetDir === 'string' && targetDir.trim() && fs.existsSync(targetDir.trim())
        ? targetDir.trim()
        : resolved.directory;
    fs.mkdirSync(dirToOpen, { recursive: true });
    const errMsg = await shell.openPath(dirToOpen);
    if (errMsg) return { ok: false, error: errMsg };
    return { ok: true, directory: dirToOpen };
  } catch (err) {
    return { ok: false, error: err?.message || 'Open failed' };
  }
});

ipcMain.handle('clips:save-file', async (_event, { fileName, buffer }) => {
  try {
    const resolved = resolveActiveClipsDirectory();
    const safeName = sanitizeClipFileName(fileName);
    const fullPath = path.join(resolved.directory, safeName);
    const nodeBuffer = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    await fs.promises.writeFile(fullPath, nodeBuffer);
    return { ok: true, filePath: fullPath, directory: resolved.directory, size: nodeBuffer.length, fellBack: resolved.fellBack };
  } catch (err) {
    return { ok: false, error: err?.message || 'Write failed' };
  }
});

ipcMain.handle('clips:start-stream-write', (_event, { fileName }) => {
  try {
    const resolved = resolveActiveClipsDirectory();
    const safeName = sanitizeClipFileName(fileName);
    const fullPath = path.join(resolved.directory, safeName);
    const writeStream = fs.createWriteStream(fullPath, { flags: 'w' });
    const streamId = `clip_stream_${clipStreamSeq++}_${Date.now()}`;
    activeClipWriteStreams.set(streamId, { writeStream, filePath: fullPath, bytesWritten: 0 });
    return { ok: true, streamId, filePath: fullPath, directory: resolved.directory, fellBack: resolved.fellBack };
  } catch (err) {
    return { ok: false, error: err?.message || 'Stream open failed' };
  }
});

ipcMain.handle('clips:write-stream-chunk', async (_event, { streamId, chunk }) => {
  const entry = activeClipWriteStreams.get(streamId);
  if (!entry) return { ok: false, error: 'Stream not found' };
  try {
    const nodeBuffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    await new Promise((resolve, reject) => {
      entry.writeStream.write(nodeBuffer, (err) => (err ? reject(err) : resolve()));
    });
    entry.bytesWritten += nodeBuffer.length;
    return { ok: true, bytesWritten: entry.bytesWritten };
  } catch (err) {
    return { ok: false, error: err?.message || 'Chunk write failed' };
  }
});

ipcMain.handle('clips:finish-stream-write', async (_event, { streamId, discard }) => {
  const entry = activeClipWriteStreams.get(streamId);
  if (!entry) return { ok: false, error: 'Stream not found' };
  activeClipWriteStreams.delete(streamId);
  try {
    await new Promise((resolve) => entry.writeStream.end(() => resolve()));
    if (discard) {
      try {
        if (fs.existsSync(entry.filePath)) fs.unlinkSync(entry.filePath);
      } catch {}
      return { ok: true, discarded: true };
    }
    return { ok: true, filePath: entry.filePath, bytesWritten: entry.bytesWritten };
  } catch (err) {
    return { ok: false, error: err?.message || 'Stream close failed' };
  }
});

// ─── Auto-Updater (GitHub Releases via electron-updater) ───────────────────
function setupAutoUpdater(win) {
  if (!autoUpdater) {
    debugLog('[Updater] electron-updater non initialisé.');
    return;
  }

  // Téléchargement automatique en tâche de fond sans bloquer l'utilisateur
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = {
    info: (msg) => debugLog(`[Updater:info] ${msg}`),
    warn: (msg) => debugLog(`[Updater:warn] ${msg}`),
    error: (msg) => debugLog(`[Updater:error] ${msg}`),
    debug: (msg) => debugLog(`[Updater:debug] ${msg}`),
  };

  autoUpdater.on('checking-for-update', () => {
    debugLog('[Updater] Recherche de mises à jour...');
    if (win && !win.isDestroyed()) {
      win.webContents.send('updater:status', { status: 'checking' });
    }
  });

  autoUpdater.on('update-available', (info) => {
    debugLog(`[Updater] Mise à jour disponible : v${info?.version}`);
    if (win && !win.isDestroyed()) {
      win.webContents.send('updater:status', {
        status: 'available',
        version: info?.version,
      });
    }
  });

  autoUpdater.on('update-not-available', (info) => {
    debugLog(`[Updater] Application à jour (v${info?.version || app.getVersion()})`);
    if (win && !win.isDestroyed()) {
      win.webContents.send('updater:status', {
        status: 'not-available',
        version: info?.version || app.getVersion(),
      });
    }
  });

  autoUpdater.on('download-progress', (progressObj) => {
    const percent = Math.round(progressObj.percent || 0);
    debugLog(`[Updater] Progression du téléchargement : ${percent}%`);
    if (win && !win.isDestroyed()) {
      win.webContents.send('updater:status', {
        status: 'downloading',
        percent,
        transferred: progressObj.transferred,
        total: progressObj.total,
        bytesPerSecond: progressObj.bytesPerSecond,
      });
    }
  });

  autoUpdater.on('update-downloaded', (info) => {
    debugLog(`[Updater] Mise à jour téléchargée et prête : v${info?.version}`);
    if (win && !win.isDestroyed()) {
      win.webContents.send('updater:status', {
        status: 'downloaded',
        version: info?.version,
      });
    }
  });

  autoUpdater.on('error', (err) => {
    debugLog(`[Updater] Erreur : ${err?.message || err}`);
    if (win && !win.isDestroyed()) {
      win.webContents.send('updater:status', {
        status: 'error',
        error: err?.message || 'Erreur lors de la mise à jour',
      });
    }
  });

  // Ne pas lancer de recherche automatique en mode développement local
  if (!app.isPackaged) {
    debugLog('[Updater] Mode développement détecté : vérification automatique ignorée.');
    return;
  }

  // Vérification initiale 10 secondes après le démarrage
  setTimeout(() => {
    autoUpdater.checkForUpdatesAndNotify().catch((err) => {
      debugLog(`[Updater] Erreur vérification initiale : ${err?.message || err}`);
    });
  }, 10000);

  // Vérification périodique toutes les 4 heures
  setInterval(() => {
    autoUpdater.checkForUpdates().catch((err) => {
      debugLog(`[Updater] Erreur vérification périodique : ${err?.message || err}`);
    });
  }, 4 * 60 * 60 * 1000);
}

ipcMain.handle('updater:get-app-version', () => {
  return app.getVersion();
});

ipcMain.handle('updater:check-for-updates', async () => {
  if (!autoUpdater) {
    return { ok: false, error: 'Module electron-updater indisponible' };
  }
  if (!app.isPackaged) {
    return { ok: false, error: 'Mise à jour inactive en mode développement local' };
  }
  try {
    const result = await autoUpdater.checkForUpdates();
    return { ok: true, version: result?.updateInfo?.version };
  } catch (err) {
    return { ok: false, error: err?.message || 'Erreur lors de la vérification' };
  }
});

let splashWindow = null;

function getSplashTexts(options = {}) {
  if (options && options.title && options.subtitle) {
    return { title: options.title, subtitle: options.subtitle };
  }

  let lang = 'fr';
  try {
    const storage = readStorage();
    const storedLang = storage['drocsid-language'] || storage['i18nextLng'] || (app.getLocale ? app.getLocale() : 'fr');
    if (storedLang) {
      if (storedLang.startsWith('en')) lang = 'en';
      else if (storedLang.startsWith('es')) lang = 'es';
      else lang = 'fr';
    }
  } catch (e) {}

  const dictionary = {
    fr: {
      title: "Mise à jour de Drocsid...",
      subtitle: "Installation en cours, Drocsid redémarre..."
    },
    en: {
      title: "Updating Drocsid...",
      subtitle: "Installation in progress, Drocsid is restarting..."
    },
    es: {
      title: "Actualizando Drocsid...",
      subtitle: "Instalación en curso, Drocsid se está reiniciando..."
    }
  };

  return dictionary[lang] || dictionary.fr;
}

function showUpdatingSplashWindow(options = {}) {
  if (splashWindow && !splashWindow.isDestroyed()) return splashWindow;

  const possibleIcons = [
    path.join(__dirname, '../public/logo-maskable.png'),
    path.join(__dirname, '../public/logo.png'),
    path.join(__dirname, '../public/logo-bg.png'),
    path.join(__dirname, '../public/favicon.png')
  ];
  const iconPath = possibleIcons.find(p => fs.existsSync(p)) || possibleIcons[0];

  splashWindow = new BrowserWindow({
    width: 380,
    height: 220,
    frame: false,
    transparent: true,
    resizable: false,
    center: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    icon: iconPath,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    }
  });

  let logoDataUrl = '';
  try {
    const logoFile = possibleIcons.find(p => fs.existsSync(p));
    if (logoFile) {
      const buf = fs.readFileSync(logoFile);
      logoDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
    }
  } catch (e) {}

  const { title, subtitle } = getSplashTexts(options);

  const splashHtml = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="UTF-8" />
        <title>Drocsid Update</title>
        <style>
          * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; }
          body {
            background: transparent;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            display: flex;
            align-items: center;
            justify-content: center;
            height: 100vh;
            overflow: hidden;
          }
          .card {
            background: #18181b;
            border: 1px solid rgba(99, 102, 241, 0.4);
            box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.85), 0 0 30px rgba(99, 102, 241, 0.25);
            border-radius: 16px;
            width: 340px;
            padding: 22px 20px;
            text-align: center;
            display: flex;
            flex-direction: column;
            align-items: center;
            color: #f4f4f5;
            position: relative;
            overflow: hidden;
          }
          .top-glow {
            position: absolute;
            top: 0; left: 0; right: 0;
            height: 3px;
            background: linear-gradient(90deg, #6366f1, #a855f7, #ec4899, #6366f1);
            background-size: 200% 100%;
            animation: moveGradient 2s linear infinite;
          }
          @keyframes moveGradient {
            0% { background-position: 0% 0%; }
            100% { background-position: 200% 0%; }
          }
          .logo {
            width: 52px;
            height: 52px;
            border-radius: 12px;
            margin-bottom: 12px;
            box-shadow: 0 6px 16px rgba(0, 0, 0, 0.5);
            animation: pulse 2s ease-in-out infinite;
          }
          @keyframes pulse {
            0%, 100% { transform: scale(1); filter: drop-shadow(0 0 0 rgba(99,102,241,0)); }
            50% { transform: scale(1.04); filter: drop-shadow(0 0 12px rgba(99,102,241,0.6)); }
          }
          .title {
            font-size: 15px;
            font-weight: 700;
            color: #ffffff;
            margin-bottom: 4px;
            letter-spacing: -0.01em;
          }
          .subtitle {
            font-size: 12px;
            color: #a1a1aa;
            margin-bottom: 16px;
          }
          .bar-container {
            width: 100%;
            height: 5px;
            background: #27272a;
            border-radius: 9999px;
            overflow: hidden;
            position: relative;
          }
          .bar-indeterminate {
            position: absolute;
            height: 100%;
            width: 40%;
            background: linear-gradient(90deg, #6366f1, #818cf8);
            border-radius: 9999px;
            animation: indeterminate 1.4s cubic-bezier(0.65, 0.815, 0.735, 0.395) infinite;
          }
          @keyframes indeterminate {
            0% { left: -40%; width: 40%; }
            50% { left: 30%; width: 60%; }
            100% { left: 100%; width: 40%; }
          }
        </style>
      </head>
      <body>
        <div class="card">
          <div class="top-glow"></div>
          ${logoDataUrl ? `<img src="${logoDataUrl}" class="logo" alt="Drocsid" />` : ''}
          <div class="title">${title}</div>
          <div class="subtitle">${subtitle}</div>
          <div class="bar-container">
            <div class="bar-indeterminate"></div>
          </div>
        </div>
      </body>
    </html>
  `;

  splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(splashHtml)}`);
  return splashWindow;
}

ipcMain.handle('updater:restart-and-install', (_event, payload) => {
  if (autoUpdater) {
    debugLog('[Updater] Demande de redémarrage et installation reçue.');
    try {
      showUpdatingSplashWindow(payload);
    } catch (e) {
      debugLog(`[Updater] Erreur splash: ${e?.message}`);
    }

    isQuitting = true;

    // Arrêt immédiat des hooks d'entrée globale et processus enfants pour libérer les verrous de fichiers
    try {
      uIOhook.stop();
    } catch (e) {}

    try {
      globalShortcut.unregisterAll();
    } catch (e) {}

    try {
      if (loopbackProcess && loopbackStopFilePath) {
        fs.writeFileSync(loopbackStopFilePath, 'stop', 'utf8');
      }
    } catch (e) {}

    setTimeout(() => {
      debugLog('[Updater] Enregistrement du relaunch et exécution de quitAndInstall...');
      try {
        app.relaunch();
      } catch (e) {
        debugLog(`[Updater] Erreur relaunch: ${e?.message}`);
      }

      // Lancement de l'installation et relance automatique après mise à jour (isSilent: false, isForceRunAfter: true)
      // Passer isSilent: false sur Windows NSIS permet d'exécuter la relance automatique de l'exécutable après mise à jour
      try {
        autoUpdater.quitAndInstall(false, true);
      } catch (err) {
        debugLog(`[Updater] Erreur quitAndInstall(false, true): ${err?.message || err}`);
        try {
          autoUpdater.quitAndInstall();
        } catch (err2) {
          app.quit();
        }
      }
    }, 800);
  }
});

function downloadUrl(url, filePath, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) {
      reject(new Error('Too many redirects'));
      return;
    }
    const protocol = url.startsWith('https') ? https : http;
    protocol.get(url, (response) => {
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        let redirectUrl = response.headers.location;
        if (!redirectUrl.startsWith('http')) {
          const parsedUrl = new URL(url);
          redirectUrl = `${parsedUrl.protocol}//${parsedUrl.host}${redirectUrl}`;
        }
        downloadUrl(redirectUrl, filePath, redirectCount + 1).then(resolve).catch(reject);
        return;
      }
      if (response.statusCode !== 200) {
        reject(new Error(`Server returned status ${response.statusCode}`));
        return;
      }
      const fileStream = fs.createWriteStream(filePath);
      response.pipe(fileStream);
      fileStream.on('finish', () => {
        fileStream.close();
        resolve();
      });
      fileStream.on('error', (err) => {
        fs.unlink(filePath, () => {});
        reject(err);
      });
    }).on('error', (err) => {
      reject(err);
    });
  });
}

ipcMain.handle('download-file', async (event, { url, fileName }) => {
  try {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: fileName,
      title: 'Enregistrer le fichier',
    });
    if (canceled || !filePath) {
      return { ok: false, canceled: true };
    }
    
    if (url.startsWith('data:')) {
      const parts = url.split(',');
      const base64Data = parts[1];
      const buffer = Buffer.from(base64Data, 'base64');
      await fs.promises.writeFile(filePath, buffer);
      return { ok: true, filePath };
    }

    await downloadUrl(url, filePath);
    return { ok: true, filePath };
  } catch (error) {
    console.error('[Download] Failed to download file:', error);
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('clipboard:copy-image', async (event, { url }) => {
  try {
    if (!url) return { ok: false, error: 'URL manquante' };

    let imageBuffer = null;

    if (url.startsWith('data:')) {
      const parts = url.split(',');
      const base64Data = parts[1];
      imageBuffer = Buffer.from(base64Data, 'base64');
    } else {
      imageBuffer = await new Promise((resolve, reject) => {
        const fetchUrl = (targetUrl, redirectCount = 0) => {
          if (redirectCount > 5) {
            reject(new Error('Trop de redirections'));
            return;
          }
          const client = targetUrl.startsWith('https') ? https : http;
          client.get(targetUrl, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              let redirectUrl = res.headers.location;
              if (!redirectUrl.startsWith('http')) {
                const parsedUrl = new URL(targetUrl);
                redirectUrl = `${parsedUrl.protocol}//${parsedUrl.host}${redirectUrl}`;
              }
              fetchUrl(redirectUrl, redirectCount + 1);
              return;
            }
            if (res.statusCode !== 200) {
              reject(new Error(`Statut HTTP ${res.statusCode}`));
              return;
            }
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve(Buffer.concat(chunks)));
            res.on('error', reject);
          }).on('error', reject);
        };
        fetchUrl(url);
      });
    }

    if (!imageBuffer || imageBuffer.length === 0) {
      return { ok: false, error: 'Image vide ou introuvable' };
    }

    const image = nativeImage.createFromBuffer(imageBuffer);
    if (image.isEmpty()) {
      return { ok: false, error: 'Format d\'image non supporté' };
    }

    clipboard.writeImage(image);
    return { ok: true };
  } catch (error) {
    console.error('[Clipboard] Failed to copy image:', error);
    return { ok: false, error: error?.message || 'Erreur lors de la copie de l\'image' };
  }
});

ipcMain.handle('clipboard:write-text', async (_event, text) => {
  try {
    clipboard.writeText(typeof text === 'string' ? text : '');
    return { ok: true };
  } catch (error) {
    console.error('[Clipboard] Failed to write text:', error);
    return { ok: false, error: error?.message || 'Erreur lors de la copie du texte' };
  }
});

ipcMain.handle('clipboard:read-text', async () => {
  try {
    const text = clipboard.readText();
    return { ok: true, text };
  } catch (error) {
    console.error('[Clipboard] Failed to read text:', error);
    return { ok: false, text: '', error: error?.message || 'Erreur lors de la lecture du presse-papier' };
  }
});

//-------ajout livekit

ipcMain.handle('configure-livekit-app-audio', async (_event, payload) => {
  try {
    const url = payload?.url || process.env.LIVEKIT_URL || null;
    const token = payload?.token || null;

    if (!url) {
      return { ok: false, error: 'LIVEKIT_URL manquant' };
    }

    if (!token) {
      return { ok: false, error: 'Token LiveKit manquant' };
    }

    livekitAppAudioConfig = { url, token };
    debugLog('[LiveKitAppAudio] config updated');
    return { ok: true };
  } catch (error) {
    debugLog(`[LiveKitAppAudio] config error: ${error?.message || error}`);
    return { ok: false, error: error?.message || 'config error' };
  }
});

async function ensureLivekitAppAudioPublisher() {
  if (
    livekitAudioRoom &&
    livekitAppAudioConnected &&
    livekitAppAudioSource &&
    livekitAppAudioTrack
  ) {
    return;
  }

  const { url, token } = livekitAppAudioConfig || {};

  if (!url) {
    throw new Error('LIVEKIT_URL non configuré');
  }

  if (!token) {
    throw new Error('Token LiveKit non configuré');
  }

  livekitAudioRoom = new Room();

  await livekitAudioRoom.connect(url, token, {
    autoSubscribe: true,
    dynacast: true,
  });

  livekitAppAudioSource = new AudioSource(48000, 2);
  livekitAppAudioTrack = LocalAudioTrack.createAudioTrack('app-audio', livekitAppAudioSource);

  const options = new TrackPublishOptions();
  options.source = TrackSource.SOURCE_MICROPHONE;

  livekitAppAudioPublication = await livekitAudioRoom.localParticipant.publishTrack(
    livekitAppAudioTrack,
    options
  );

  livekitAppAudioConnected = true;
  debugLog('[LiveKitAppAudio] connected and track published');
}

async function pushPcmChunkToLivekit(chunk) {
  if (!livekitAppAudioSource) return;
  if (!Buffer.isBuffer(chunk)) chunk = Buffer.from(chunk);

  const aligned = chunk.length - (chunk.length % 2);
  if (aligned <= 0) return;

  const view = chunk.subarray(0, aligned);
  const pcm = new Int16Array(
    view.buffer,
    view.byteOffset,
    view.byteLength / 2
  );

  const samplesPerChannel = pcm.length / 2;
  if (!Number.isInteger(samplesPerChannel) || samplesPerChannel <= 0) return;

  const frame = new AudioFrame(pcm, 48000, 2, samplesPerChannel);
  await livekitAppAudioSource.captureFrame(frame);
}

async function teardownLivekitAppAudioPublisher() {
  try {
    if (livekitAppAudioTrack) {
      await livekitAppAudioTrack.close();
    }
  } catch {}

  try {
    if (livekitAudioRoom) {
      await livekitAudioRoom.disconnect();
    }
  } catch {}

  livekitAudioRoom = null;
  livekitAppAudioSource = null;
  livekitAppAudioTrack = null;
  livekitAppAudioPublication = null;
  livekitAppAudioConnected = false;

  debugLog('[LiveKitAppAudio] publisher disposed');
}

// ─── IPC — Capture audio applicative (Préparation) ──────────────────────────
let appAudioStatus = 'idle'; // idle | starting | running | stopping | error

ipcMain.handle('start-app-audio', async (event, pid) => {
  if (process.platform !== 'win32') {
    return { ok: false, status: appAudioStatus, error: 'App audio capture is only supported on Windows' };
  }

  if (typeof pid !== 'number' || pid <= 0 || isNaN(pid)) {
    return { ok: false, status: appAudioStatus, error: 'Invalid PID provided' };
  }

  console.log(`[AppAudio] Demande de capture pour le PID: ${pid}`);

  // Retour honnête : pas encore implémenté
  return { 
    ok: false, 
    status: appAudioStatus, 
    error: 'App audio capture not implemented yet' 
  };
});

ipcMain.handle('stop-app-audio', async (event) => {
  // Rien n'est lancé pour l'instant, on retourne donc l'état actuel (idle)
  return { ok: true, status: appAudioStatus };
});

ipcMain.handle('get-app-audio-status', async (event) => {
  return { ok: true, status: appAudioStatus };
});

// ─── IPC — Backend Externe Windows (ApplicationLoopback piloté par stop-file) ─────
let loopbackTestState = 'idle'; // idle | launching | process_running | stopping | error
let loopbackProcess = null;
let loopbackStopFilePath = null;
let loopbackOutputPath = null;
let loopbackTargetPid = null;
let loopbackPcmBytesReceived = 0;
let loopbackPcmChunksReceived = 0;

// 1. Variable d'environnement prioritaire pour les tests locaux.
// 2. Fallback resources/bin en mode packagé.
// 3. Fallback ./bin en mode développement.
const getLoopbackExePath = () => {
  if (process.env.LOOPBACK_EXE_PATH) return process.env.LOOPBACK_EXE_PATH;
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin', 'ApplicationLoopback.exe')
    : path.join(__dirname, '..', 'bin', 'ApplicationLoopback.exe');
};

const ensureParentDir = (filePath) => {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
};

const safeUnlink = (filePath) => {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
    }
  } catch (err) {
    console.warn('[LoopbackTest] Impossible de supprimer le fichier:', filePath, err);
  }
};

const buildDefaultLoopbackPaths = (pid) => {
  const baseDir = path.join(app.getPath('temp'), 'Drocsid', 'loopback');
  fs.mkdirSync(baseDir, { recursive: true });

	const stamp = `${Date.now()}-${process.pid}-${pid}`;
	  return {
	  outputPath: path.join(baseDir, `loopback-${stamp}.unused`),
	  stopFilePath: path.join(baseDir, `loopback-${stamp}.stop`)
	};
};

ipcMain.handle('launch-loopback-test', async (event, pid, outputPath) => {
  if (process.platform !== 'win32') {
    return {
      ok: false,
      status: loopbackTestState,
      error: "La capture audio par application n'est supportée que sur Windows."
    };
  }

  if (typeof pid !== 'number' || pid <= 0 || Number.isNaN(pid)) {
    return {
      ok: false,
      status: loopbackTestState,
      error: 'PID invalide fourni.'
    };
  }

  if (loopbackTestState === 'process_running' || loopbackTestState === 'launching' || loopbackTestState === 'stopping') {
    return {
      ok: false,
      status: loopbackTestState,
      error: 'Une capture loopback est déjà en cours.'
    };
  }

  const exePath = getLoopbackExePath();
  if (!fs.existsSync(exePath)) {
    return {
      ok: false,
      status: loopbackTestState,
      error: `Binaire introuvable: ${exePath}. Spécifiez LOOPBACK_EXE_PATH pour forcer le chemin local.`
    };
  }

  const defaults = buildDefaultLoopbackPaths(pid);
  const finalOutputPath = (typeof outputPath === 'string' && outputPath.trim())
    ? outputPath
    : defaults.outputPath;
  const finalStopFilePath = defaults.stopFilePath;

  try {
    ensureParentDir(finalOutputPath);
    ensureParentDir(finalStopFilePath);

    safeUnlink(finalStopFilePath);

    loopbackTestState = 'launching';
    loopbackOutputPath = finalOutputPath;
    loopbackStopFilePath = finalStopFilePath;
    loopbackTargetPid = pid;

	debugLog(`[LoopbackTest] launch requested`);
	debugLog(`[LoopbackTest] exePath=${exePath}`);
	debugLog(`[LoopbackTest] pid=${pid}`);
	debugLog(`[LoopbackTest] outputPath=${loopbackOutputPath}`);
	debugLog(`[LoopbackTest] stopFilePath=${loopbackStopFilePath}`);
	debugLog(`[LoopbackTest] args=${JSON.stringify([pid.toString(), 'includetree', loopbackOutputPath, loopbackStopFilePath])}`);

    console.log(`[LoopbackTest] Lancement binaire : ${exePath}`);
    console.log(`[LoopbackTest] PID cible : ${pid}`);
    debugLog("PID cible: "+pid);
    
	console.log(`[LoopbackTest] PCM stdout activé, arg compatibilité : ${loopbackOutputPath}`);
    console.log(`[LoopbackTest] Stop file : ${loopbackStopFilePath}`);    
	

	debugLog(`[LoopbackTest] spawning process now`);
	
	loopbackPcmBytesReceived = 0;
	loopbackPcmChunksReceived = 0;
	
	await ensureLivekitAppAudioPublisher();
	
    loopbackProcess = spawn(
      exePath,
      [pid.toString(), 'includetree', loopbackOutputPath, loopbackStopFilePath],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );

	loopbackProcess.stdout.on('data', async (chunk) => {
		try{
		  if (!Buffer.isBuffer(chunk)) {
			chunk = Buffer.from(chunk);
		  }

		  loopbackPcmBytesReceived += chunk.length;
		  loopbackPcmChunksReceived += 1;

		  debugLog(
			`[LoopbackTest][pcm] chunk=${chunk.length} totalBytes=${loopbackPcmBytesReceived} totalChunks=${loopbackPcmChunksReceived}`
		  );
		  await pushPcmChunkToLivekit(chunk);

		  if (mainWindow && !mainWindow.isDestroyed()) {
			mainWindow.webContents.send('loopback-pcm-chunk', {
			  byteLength: chunk.length,
			  totalBytes: loopbackPcmBytesReceived,
			  totalChunks: loopbackPcmChunksReceived,
			});
		  }
		}catch (err) {
		  console.error('[LiveKitAppAudio] push chunk failed:', err);
		  debugLog(`[LiveKitAppAudio] push chunk failed: ${err?.message || err}`);
		}
	});

    loopbackProcess.stderr.on('data', (data) => {
	  const text = data.toString().trim();
	  console.error(`[LoopbackTest][stderr] ${text}`);
	  debugLog(`[LoopbackTest][stderr] ${text}`);
	});

    loopbackProcess.on('spawn', () => {
	  loopbackTestState = 'process_running';
	  console.log('[LoopbackTest] Processus OS démarré avec succès.');
	  debugLog('[LoopbackTest] spawn event received, state=process_running');
	});

    loopbackProcess.on('error', (err) => {
	  console.error('[LoopbackTest] Erreur critique process:', err);
	  debugLog(`[LoopbackTest] process error: ${err?.message || err}`);
	  loopbackTestState = 'error';
	  loopbackProcess = null;
	});

    loopbackProcess.on('exit', async (code, signal) => {
	  console.log(`[LoopbackTest] Processus externe terminé (code: ${code}, signal: ${signal ?? 'none'}).`);
	  debugLog(`[LoopbackTest] exit event code=${code} signal=${signal ?? 'none'} state_before_cleanup=${loopbackTestState}`);

	  if (code === 0 || loopbackTestState === 'stopping') {
		loopbackTestState = 'idle';
	  } else {
		loopbackTestState = 'error';
	  }

	  debugLog(`[LoopbackTest] cleanup start`);

	  loopbackProcess = null;
	  safeUnlink(loopbackStopFilePath);
	  loopbackStopFilePath = null;
	  loopbackTargetPid = null;
	  loopbackOutputPath = null;
	  loopbackPcmBytesReceived = 0;
	  loopbackPcmChunksReceived = 0;

	  await teardownLivekitAppAudioPublisher();

	  debugLog(`[LoopbackTest] cleanup done, state=${loopbackTestState}`);
	});

	debugLog(`[LoopbackTest] handler returning ok=true status=launching`);

    return {
      ok: true,
      status: 'launching',
      outputPath: loopbackOutputPath,
      stopFilePath: loopbackStopFilePath
    };
  } catch (error) {
    loopbackTestState = 'error';
    loopbackProcess = null;
    console.error('[LoopbackTest] Exception de lancement:', error);
	debugLog(`[LoopbackTest] launch exception: ${error?.message || error}`);

    return {
      ok: false,
      status: loopbackTestState,
      error: error.message
    };
  }
  
});

ipcMain.handle('stop-loopback-test', async () => {
	debugLog(`[LoopbackTest] stop requested state=${loopbackTestState} hasProcess=${!!loopbackProcess} stopFile=${loopbackStopFilePath || 'null'}`);
  if (loopbackTestState === 'idle' || !loopbackProcess || !loopbackStopFilePath) {
	debugLog('[LoopbackTest] stop ignored because process is not running');
    loopbackTestState = 'idle';	
    return { ok: true, status: loopbackTestState };
  }

  loopbackTestState = 'stopping';
  console.log("[LoopbackTest] Création du stop-file pour arrêt propre...");

  try {
    ensureParentDir(loopbackStopFilePath);
    fs.writeFileSync(loopbackStopFilePath, 'stop', 'utf8');
	debugLog(`[LoopbackTest] stop file written: ${loopbackStopFilePath}`);
    return {
      ok: true,
      status: loopbackTestState,
      stopFilePath: loopbackStopFilePath
    };
  } catch (error) {
    console.error('[LoopbackTest] Impossible de créer le stop-file:', error);
	debugLog(`[LoopbackTest] stop failed: ${error?.message || error}`);

    return {
      ok: false,
      status: 'error',
      error: error.message
    };
  }
});

ipcMain.handle('get-loopback-test-status', async () => {
  return {
    ok: true,
    status: loopbackTestState,
    pid: loopbackTargetPid,
    outputPath: loopbackOutputPath,
    stopFilePath: loopbackStopFilePath,
    pcmBytesReceived: loopbackPcmBytesReceived,
    pcmChunksReceived: loopbackPcmChunksReceived
  };
});

ipcMain.handle('get-desktop-sources', async () => {
  debugLog('[main] get-desktop-sources invoked');	
  console.log('[main] get-desktop-sources invoked');
  const sources = await desktopCapturer.getSources({
    types: ['window', 'screen'],
    thumbnailSize: { width: 320, height: 180 }
  });

  const mapped = await Promise.all(
    sources.map(async (source) => {
      const isScreen = source.id.startsWith('screen');
      const hwnd = isScreen ? null : extractHwndFromSourceId(source.id);
      const pid = hwnd ? await resolvePidFromHwnd(hwnd) : null;

      console.log('[DesktopSource]', {
        name: source.name,
        id: source.id,
        type: isScreen ? 'screen' : 'window',
        hwnd,
        pid
      });
	  
	  debugLog(`DesktopSource pid=${pid} hwnd=${hwnd} name=${source.name} id=${source.id}`);
	  
      return {
        id: source.id,
        name: source.name,
        thumbnail: source.thumbnail.toDataURL(),
        type: isScreen ? 'screen' : 'window',
        hwnd,
        pid,
        processName: null,
        canShareAppAudio: !!pid
      };
    })
  );

  return mapped;
});

app.on('before-quit', () => {
  isQuitting = true;
  destroyVoiceOverlayWindow();
  stopWindowStateHelper();
});

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    // Someone tried to run a second instance, we should focus our window.
    if (mainWindow) {
      if (mainWindow.isMinimized() || !mainWindow.isVisible()) {
        mainWindow.show();
      }
      mainWindow.focus();
    }
  });

  // Handle custom protocol for serving files
  app.whenReady().then(() => {
    protocol.registerFileProtocol('drocsid', (request, callback) => {
      let filepath = request.url.replace('drocsid://app/', '');
      filepath = filepath.split('#')[0].split('?')[0]; // Strip hash and search params
      
      // Default to index.html if path is empty or just /
      if (!filepath || filepath === '/' || filepath === 'index.html') {
        filepath = 'index.html';
      }

      const fullPath = path.normalize(path.join(__dirname, '../dist', filepath));
      
      // Basic security check to stay within dist
      const distPath = path.normalize(path.join(__dirname, '../dist'));
      if (!fullPath.startsWith(distPath)) {
        return callback({ error: -10 }); // DISALLOWED
      }

      callback({ path: fullPath });
    });

    createWindow();
    createTray();
    setupAutoUpdater(mainWindow);

    // Sync startup path if auto-launch is enabled to ensure Windows always launches current binary
    if (app.isPackaged && process.platform === 'win32') {
      try {
        const { exec } = require('child_process');
        // Nettoyer d'éventuelles clés de démarrage obsolètes ("drocsid" en minuscules, "electron", etc.)
        exec('reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "drocsid" /f', () => {});
        exec('reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "electron" /f', () => {});

        const loginSettings = app.getLoginItemSettings();
        if (loginSettings.openAtLogin) {
          app.setLoginItemSettings({
            openAtLogin: true,
            path: app.getPath('exe'),
          });
        }
      } catch (e) {
        debugLog(`[StartupSync] Erreur sync path: ${e?.message}`);
      }
    }

    // Start uIOhook for global low-level input
    try {
      uIOhook.on('keydown', (e) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          let keyName = uiohookToKeyString[e.keycode] || `Keycode-${e.keycode}`;
          // Normalize names to match frontend logic
          if (keyName === 'Space') keyName = 'Space';
          else if (keyName === 'Ctrl' || keyName === 'CtrlRight') keyName = 'Control';
          else if (keyName === 'Alt' || keyName === 'AltRight') keyName = 'Alt';
          else if (keyName === 'Shift' || keyName === 'ShiftRight') keyName = 'Shift';
          else if (keyName === 'Meta' || keyName === 'MetaRight') keyName = 'Meta';
          
          mainWindow.webContents.send('global-input-event', {
            type: 'keydown',
            key: keyName,
            altKey: e.altKey,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            shiftKey: e.shiftKey
          });
        }
      });
      uIOhook.on('keyup', (e) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          let keyName = uiohookToKeyString[e.keycode] || `Keycode-${e.keycode}`;
          if (keyName === 'Ctrl' || keyName === 'CtrlRight') keyName = 'Control';
          else if (keyName === 'Alt' || keyName === 'AltRight') keyName = 'Alt';
          else if (keyName === 'Shift' || keyName === 'ShiftRight') keyName = 'Shift';
          else if (keyName === 'Meta' || keyName === 'MetaRight') keyName = 'Meta';
          
          mainWindow.webContents.send('global-input-event', {
             type: 'keyup',
             key: keyName,
             altKey: e.altKey,
             ctrlKey: e.ctrlKey,
             metaKey: e.metaKey,
             shiftKey: e.shiftKey
          });
        }
      });
      uIOhook.on('mousedown', (e) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          const buttonMap = {
             1: 'Mouse Left',
             2: 'Mouse Right',
             3: 'Mouse Middle',
             4: 'Mouse Back',
             5: 'Mouse Forward'
          };
          mainWindow.webContents.send('global-input-event', {
            type: 'mousedown',
            button: buttonMap[e.button] || `Mouse ${e.button}`
          });
        }
      });
      uIOhook.on('mouseup', (e) => {
         if (mainWindow && !mainWindow.isDestroyed()) {
          const buttonMap = {
             1: 'Mouse Left',
             2: 'Mouse Right',
             3: 'Mouse Middle',
             4: 'Mouse Back',
             5: 'Mouse Forward'
          };
          mainWindow.webContents.send('global-input-event', {
            type: 'mouseup',
            button: buttonMap[e.button] || `Mouse ${e.button}`
          });
         }
      });
      uIOhook.start();
      uiohookAvailable = true;
      globalShortcut.unregisterAll();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('uiohook-status', true);
      }
    } catch (err) {
      uiohookAvailable = false;
      console.error('[uIOhook] start error:', err);
      applyGlobalShortcutFallback();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('uiohook-status', false);
      }
    }

    app.on('activate', function () {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else mainWindow.show();
    });
  });
}

app.on('window-all-closed', function () {
  if (process.platform !== 'darwin' && isQuitting) app.quit();
});

app.on('will-quit', () => {
  destroyVoiceOverlayWindow();
  globalShortcut.unregisterAll();
  try { uIOhook.stop(); } catch (e) {}

  try {
    if (loopbackProcess && loopbackStopFilePath) {
      ensureParentDir(loopbackStopFilePath);
      fs.writeFileSync(loopbackStopFilePath, 'stop', 'utf8');
    }
  } catch (e) {
    console.error('[LoopbackTest] Erreur cleanup will-quit:', e);
  }

  try {
    activeClipWriteStreams.forEach((entry) => {
      try {
        entry.writeStream.end();
      } catch {}
    });
    activeClipWriteStreams.clear();
  } catch (e) {}

  dispose().catch((e) => {
    console.error('[LiveKitAppAudio] dispose error:', e);
  });

  stopWindowStateHelper();
});

const getWindowPidResolverPath = () => {
  if (process.env.WINDOW_PID_RESOLVER_EXE_PATH) return process.env.WINDOW_PID_RESOLVER_EXE_PATH;
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin', 'WindowPidResolver.exe')
    : path.join(__dirname, '..', 'bin', 'WindowPidResolver.exe');
};

const extractHwndFromSourceId = (sourceId) => {
  if (!sourceId || typeof sourceId !== 'string') return null;
  const match = /^window:(\d+):\d+$/.exec(sourceId);
  return match ? match[1] : null;
};

const resolvePidFromHwnd = (hwndString) => {
  return new Promise((resolve) => {
    const resolverPath = getWindowPidResolverPath();

    if (!fs.existsSync(resolverPath)) {
      console.warn('[WindowPidResolver] Binaire introuvable:', resolverPath);
      return resolve(null);
    }

    const child = spawn(resolverPath, [hwndString], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('error', (err) => {
      console.error('[WindowPidResolver] Erreur process:', err);
      resolve(null);
    });

    child.on('exit', (code) => {
      if (code !== 0) {
        if (stderr.trim()) {
          console.warn('[WindowPidResolver] stderr:', stderr.trim());
        }
        return resolve(null);
      }

      const pid = parseInt(stdout.trim(), 10);
      resolve(Number.isFinite(pid) && pid > 0 ? pid : null);
    });
  });
};

// ─── Native Windows window state check (IsWindow / IsIconic) ─────────────────
const WINDOW_STATE_IDLE_MS = 15000;
const WINDOW_STATE_TIMEOUT_MS = 8000;
const WINDOW_STATE_PS_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class DrocsidWinState { [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr h); [DllImport(\"user32.dll\")] public static extern bool IsWindow(IntPtr h); }'",
  "while (($line = [Console]::In.ReadLine()) -ne $null) {",
  "  $parts = $line.Trim().Split(':')",
  "  $id = if ($parts.Length -eq 2) { $parts[0] } else { '' }",
  "  $rawHwnd = if ($parts.Length -eq 2) { $parts[1] } else { '' }",
  "  $v = 0L",
  "  if ($id -match '^\\d+$' -and [Int64]::TryParse($rawHwnd, [ref]$v) -and $v -gt 0) {",
  "    $h = [IntPtr]$v",
  "    $e = if ([DrocsidWinState]::IsWindow($h)) { 1 } else { 0 }",
  "    $m = if ($e -eq 1 -and [DrocsidWinState]::IsIconic($h)) { 1 } else { 0 }",
  "    [Console]::Out.WriteLine(\"${id}:$e,$m\")",
  "  } elseif ($id -match '^\\d+$') {",
  "    [Console]::Out.WriteLine(\"${id}:ERR\")",
  "  }",
  "  [Console]::Out.Flush()",
  "}"
].join('\n');

let windowStateProc = null;
let windowStateStdoutBuf = '';
let windowStateIdleTimer = null;
let windowStateQueue = [];
let windowStateInFlight = false;
let windowStateSeq = 0;

function scheduleWindowStateIdleStop() {
  if (windowStateIdleTimer) clearTimeout(windowStateIdleTimer);
  windowStateIdleTimer = setTimeout(() => {
    stopWindowStateHelper();
  }, WINDOW_STATE_IDLE_MS);
}

function flushWindowStateQueueError(errorCode) {
  const pending = windowStateQueue.splice(0);
  windowStateInFlight = false;
  for (const item of pending) {
    if (item.timer) clearTimeout(item.timer);
    item.resolve({ ok: false, exists: true, minimized: false, error: errorCode });
  }
}

function stopWindowStateHelper() {
  if (windowStateIdleTimer) {
    clearTimeout(windowStateIdleTimer);
    windowStateIdleTimer = null;
  }
  const proc = windowStateProc;
  windowStateProc = null;
  windowStateStdoutBuf = '';
  if (proc) {
    try {
      proc.stdin.end();
    } catch {}
    try {
      proc.kill();
    } catch {}
  }
  flushWindowStateQueueError('helper_stopped');
}

function pumpWindowStateQueue() {
  if (windowStateInFlight || windowStateQueue.length === 0) return;
  const proc = ensureWindowStateHelper();
  if (!proc || !proc.stdin || proc.stdin.destroyed) {
    flushWindowStateQueueError('helper_unavailable');
    return;
  }
  const current = windowStateQueue[0];
  windowStateInFlight = true;
  current.timer = setTimeout(() => {
    if (windowStateQueue[0] === current) {
      windowStateQueue.shift();
      windowStateInFlight = false;
      current.resolve({ ok: false, exists: true, minimized: false, error: 'timeout' });
      pumpWindowStateQueue();
    }
  }, WINDOW_STATE_TIMEOUT_MS);

  try {
    proc.stdin.write(`${current.id}:${current.hwnd}\n`);
  } catch (err) {
    if (current.timer) clearTimeout(current.timer);
    windowStateQueue.shift();
    windowStateInFlight = false;
    current.resolve({ ok: false, exists: true, minimized: false, error: 'write_failed' });
    stopWindowStateHelper();
  }
}

function handleWindowStateLine(rawLine) {
  const line = rawLine.trim();
  if (!line) return;
  const current = windowStateQueue[0];
  if (!current || !windowStateInFlight) return;

  const match = /^(\d+):(ERR|([01]),([01]))$/.exec(line);
  if (!match) return;
  if (match[1] !== String(current.id)) return;

  if (current.timer) clearTimeout(current.timer);
  windowStateQueue.shift();
  windowStateInFlight = false;

  if (match[2] !== 'ERR') {
    current.resolve({
      ok: true,
      supported: true,
      exists: match[3] === '1',
      minimized: match[4] === '1'
    });
  } else {
    current.resolve({ ok: false, exists: true, minimized: false, error: 'parse_error' });
  }

  scheduleWindowStateIdleStop();
  pumpWindowStateQueue();
}

function ensureWindowStateHelper() {
  if (process.platform !== 'win32') return null;
  if (windowStateProc && !windowStateProc.killed) return windowStateProc;

  try {
    const encoded = Buffer.from(WINDOW_STATE_PS_SCRIPT, 'utf16le').toString('base64');
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore']
      }
    );
    windowStateProc = proc;
    windowStateStdoutBuf = '';

    proc.stdin.on('error', () => {
      // Ignore EPIPE when helper exits mid-write
    });

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      windowStateStdoutBuf += chunk;
      const lines = windowStateStdoutBuf.split(/\r?\n/);
      windowStateStdoutBuf = lines.pop() || '';
      for (const line of lines) {
        handleWindowStateLine(line);
      }
    });

    proc.on('error', () => {
      if (windowStateProc === proc) {
        windowStateProc = null;
        windowStateStdoutBuf = '';
        flushWindowStateQueueError('helper_error');
      }
    });

    proc.on('exit', () => {
      if (windowStateProc === proc) {
        windowStateProc = null;
        windowStateStdoutBuf = '';
        flushWindowStateQueueError('helper_exited');
      }
    });

    scheduleWindowStateIdleStop();
    return proc;
  } catch (err) {
    console.warn('[WindowState] Failed to start PowerShell helper:', err);
    windowStateProc = null;
    return null;
  }
}

ipcMain.handle('get-window-state', async (_event, hwndInput) => {
  if (process.platform !== 'win32') {
    return { ok: true, supported: false, exists: true, minimized: false };
  }

  const hwndStr = typeof hwndInput === 'string' ? hwndInput.trim() : String(hwndInput ?? '').trim();
  if (!/^\d{1,20}$/.test(hwndStr) || hwndStr === '0') {
    return { ok: false, exists: true, minimized: false, error: 'invalid_hwnd' };
  }

  scheduleWindowStateIdleStop();

  return new Promise((resolve) => {
    if (windowStateQueue.length >= 5) {
      return resolve({ ok: false, exists: true, minimized: false, error: 'queue_full' });
    }
    const id = ++windowStateSeq;
    windowStateQueue.push({ id, hwnd: hwndStr, resolve, timer: null });
    pumpWindowStateQueue();
  });
});