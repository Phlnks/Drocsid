import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import WebSocket from "ws";

// Polyfill global WebSocket for Node.js environment
globalThis.WebSocket = WebSocket as any;
import { AccessToken, WebhookReceiver } from "livekit-server-sdk";
import cors from "cors";
import dns from "node:dns/promises";
import net from "node:net";
import { Readable, Transform } from "node:stream";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_URL = process.env.APP_URL || "";
const APP_HOST = APP_URL ? new URL(APP_URL).host : "";
const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || "development";
const IS_PRODUCTION = NODE_ENV === "production" || process.env.RENDER === "true";

const CORS_EXTRA_ORIGINS = (process.env.CORS_EXTRA_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const ALLOWED_HOSTS_EXTRA = (process.env.ALLOWED_HOSTS_EXTRA || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const PUSH_ICON_URL = process.env.PUSH_ICON_URL || (APP_URL ? `${APP_URL.replace(/\/+$/, "")}/logo-192.png` : "/logo-192.png");

const supabaseUrl = process.env.VITE_SUPABASE_URL || "";
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false
  },
  realtime: {
    timeout: 60000, // 60 secondes pour éviter les TIMED_OUT sur serveurs lents/self-hosted
  } as any
});

if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.warn("⚠️ SUPABASE_SERVICE_ROLE_KEY is perfectly missing in environment variables. Backend will use the anon key which might fail RLS policies for sending push notifications.");
}

async function sendPushToUser(
  userId: string,
  payload: { title: string; body: string; url: string; icon?: string }
) {
  try {
    // Expo Push
    const { data: expoData, error: expoError } = await supabaseAdmin
      .from("expo_push_tokens")
      .select("token")
      .eq("user_id", userId);

    if (!expoError && expoData?.length) {
      const messages = expoData.map((row: any) => ({
        to: row.token,
        sound: 'default',
        title: payload.title,
        body: payload.body,
        priority: 'high',
        channelId: 'default',
        data: { url: payload.url }
      }));
      
      try {
        const expoRes = await fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: {
            'Accept': 'application/json',
            'Accept-encoding': 'gzip, deflate',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(messages),
        });
        const resJson = await expoRes.json();
        console.log("[Expo push] Response for user", userId, ":", JSON.stringify(resJson, null, 2));
      } catch (expoErr) {
        console.error("[Expo push] fetch Error:", expoErr);
      }
    }
  } catch (err) {
    console.error("sendPushToUser error:", err);
  }
}

async function getAuthenticatedUser(req: express.Request, res: express.Response) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing auth header" });
    return null;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: "Missing token" });
    return null;
  }

  const {
    data: { user },
    error: authError,
  } = await supabaseAdmin.auth.getUser(token);

  if (authError || !user) {
    console.warn("[Auth] Token validation failed:", authError?.message || "No user found");
    res.status(401).json({ error: "Invalid token" });
    return null;
  }

  return user;
}

async function requireSuperAdmin(req: express.Request, res: express.Response) {
  const user = await getAuthenticatedUser(req, res);
  if (!user) return null;

  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("is_super_admin")
    .eq("id", user.id)
    .maybeSingle();

  if (!profile?.is_super_admin) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }

  return user;
}

async function isSuperAdminUser(userId: string): Promise<boolean> {
  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("is_super_admin")
    .eq("id", userId)
    .maybeSingle();
  return !!profile?.is_super_admin;
}

async function canUserAccessChannel(userId: string, channelId: string): Promise<{
  allowed: boolean;
  kind?: "channel" | "dm";
  serverId?: string | null;
}> {
  if (!userId || !channelId || typeof channelId !== "string") {
    return { allowed: false };
  }

  const { data: channel } = await supabaseAdmin
    .from("channels")
    .select("id, server_id")
    .eq("id", channelId)
    .maybeSingle();

  if (channel?.server_id) {
    const [memberRes, banRes, serverRes] = await Promise.all([
      supabaseAdmin
        .from("server_members")
        .select("user_id")
        .eq("server_id", channel.server_id)
        .eq("user_id", userId)
        .maybeSingle(),
      supabaseAdmin
        .from("server_bans")
        .select("user_id")
        .eq("server_id", channel.server_id)
        .eq("user_id", userId)
        .maybeSingle(),
      supabaseAdmin
        .from("servers")
        .select("owner_id")
        .eq("id", channel.server_id)
        .maybeSingle(),
    ]);

    if (banRes.data) {
      return { allowed: false, kind: "channel", serverId: channel.server_id };
    }

    const isMemberOrOwner = !!memberRes.data || serverRes.data?.owner_id === userId;
    return { allowed: isMemberOrOwner, kind: "channel", serverId: channel.server_id };
  }

  const { data: dm } = await supabaseAdmin
    .from("dms")
    .select("id, participants")
    .eq("id", channelId)
    .maybeSingle();

  if (dm) {
    const allowed = Array.isArray(dm.participants) && dm.participants.includes(userId);
    return { allowed, kind: "dm" };
  }

  return { allowed: false };
}

async function userHasServerModPermission(
  actorUserId: string,
  serverId: string,
  requiredPermissions: string[]
): Promise<boolean> {
  if (!actorUserId || !serverId) return false;

  const [serverRes, memberRes, rolesRes, superAdmin] = await Promise.all([
    supabaseAdmin.from("servers").select("owner_id").eq("id", serverId).maybeSingle(),
    supabaseAdmin
      .from("server_members")
      .select("roles")
      .eq("server_id", serverId)
      .eq("user_id", actorUserId)
      .maybeSingle(),
    supabaseAdmin.from("roles").select("id, permissions").eq("server_id", serverId),
    isSuperAdminUser(actorUserId),
  ]);

  if (superAdmin) return true;
  if (serverRes.data?.owner_id === actorUserId) return true;
  if (!memberRes.data) return false;

  const memberRoleIds: string[] = Array.isArray(memberRes.data.roles) ? memberRes.data.roles : [];
  const roles = rolesRes.data || [];
  return roles.some(
    (role: any) =>
      memberRoleIds.includes(role.id) &&
      Array.isArray(role.permissions) &&
      (role.permissions.includes("ADMINISTRATOR") ||
        requiredPermissions.some((perm) => role.permissions.includes(perm)))
  );
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.toLowerCase().split("%")[0];
  const ipVersion = net.isIP(normalized);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(normalized);
  }
  if (ipVersion === 6) {
    if (normalized === "::" || normalized === "::1") return true;
    if (normalized.startsWith("::ffff:")) {
      const mappedV4 = normalized.slice(7);
      if (net.isIP(mappedV4) === 4) {
        return isPrivateOrReservedIpv4(mappedV4);
      }
    }
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true; // ULA fc00::/7
    if (normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) return true; // fe80::/10
    if (normalized.startsWith("ff")) return true; // multicast
    return false;
  }
  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Unsupported protocol");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials in URL are not allowed");
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error("Blocked local hostname");
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error("Blocked private IP address");
    }
    return parsed;
  }

  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0) {
    throw new Error("DNS resolution failed");
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error("Blocked resolved private IP address");
    }
  }

  return parsed;
}

function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
    if (parsed.protocol === "drocsid:" || parsed.protocol === "capacitor:") {
      return `${parsed.protocol}//${parsed.host}`;
    }
  } catch {
    // Fallback to trimmed string
  }
  return trimmed;
}

function setupRealtimePushNotifications() {
  let pushChannel = supabaseAdmin.channel('backend-push-notifications');

  function subscribeChannel() {
    pushChannel
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications' },
        async (payload) => {
           const newNotif = payload.new;
           console.log("[push realtime] notification intercepted", newNotif.id);
           if (!newNotif || !newNotif.user_id) return;
           
           const payloadData = (typeof newNotif.data === 'string' ? JSON.parse(newNotif.data) : newNotif.data) || {};

           try {
              let authorName = payloadData.author_name || 'Quelqu\'un';
              if (payloadData.author_id) {
                 const { data: profile } = await supabaseAdmin.from('profiles').select('username, display_name').eq('id', payloadData.author_id).maybeSingle();
                 if (profile) {
                    authorName = profile.display_name || profile.username || authorName;
                 }
              }

              let title = "Nouvelle notification";
              let body = "Vous avez une nouvelle notification.";
              let url = "/";
              
              if (newNotif.type === 'dm') {
                  title = `Message de ${authorName}`;
                  body = payloadData.content || "Vous avez reçu un message direct.";
                  url = `/channels/@me/${payloadData.dm_id || payloadData.channel_id}`;
              } else if (newNotif.type === 'mention') {
                  title = `Mention de ${authorName}`;
                  body = payloadData.content || "Vous avez été mentionné.";
                  url = `/channels/${payloadData.server_id}/${payloadData.channel_id}`;
              } else if (newNotif.type === 'reply') {
                  title = `Réponse de ${authorName}`;
                  body = payloadData.content || "Quelqu'un a répondu à votre message.";
                  url = payloadData.is_dm 
                     ? `/channels/@me/${payloadData.channel_id}`
                     : `/channels/${payloadData.server_id}/${payloadData.channel_id}`;
              } else if (newNotif.type === 'friend_request') {
                  title = `Demande d'ami`;
                  body = `${authorName} vous a envoyé une demande d'ami.`;
                  url = `/channels/@me`;
              } else if (newNotif.type === 'friend_accept') {
                  title = `Demande d'ami acceptée`;
                  body = `${authorName} a accepté votre demande d'ami.`;
                  url = `/channels/@me`;
              } else if (newNotif.type === 'reaction') {
                  title = `Réaction de ${authorName}`;
                  body = `A réagi ${payloadData.content} à votre message.`;
                  url = payloadData.is_dm ? `/channels/@me/${payloadData.channel_id}` : `/channels/${payloadData.server_id}/${payloadData.channel_id}`;
              } else if (newNotif.type === 'REPORT_UPDATE') {
                  title = `Mise à jour de signalement`;
                  body = newNotif.message || `Votre signalement a été mis à jour.`;
                  url = `/channels/@me`;
              }
              
              await sendPushToUser(newNotif.user_id, {
                  title,
                  body,
                  url,
                  icon: PUSH_ICON_URL
              });
              
              await supabaseAdmin.from('notifications').update({ notified: true }).eq('id', newNotif.id);
           } catch (err) {
             console.error("Error processing notifications realtime event:", err);
           }
        }
      )
      .subscribe((status, err) => {
         console.log('[push] backend realtime notifications listener status:', status);
         if (err) {
           console.error('[push] backend realtime notifications listener error:', err);
         }
         if (status === 'SUBSCRIBED') {
            console.log('[push] backend realtime notifications listener successfully subscribed.');
         }
      });
  }

  subscribeChannel();
}

async function startServer() {
  setupRealtimePushNotifications();
  const CORS_ORIGINS = new Set(
    [
      APP_URL,
      ...(NODE_ENV !== "production" ? ["http://localhost:3000", "http://localhost:5173"] : []),
      "drocsid://app",
      "capacitor://localhost",
      "http://localhost",
      ...CORS_EXTRA_ORIGINS,
    ]
      .map(normalizeOrigin)
      .filter(Boolean)
  );

  const isOriginAllowed = (origin: string | undefined, requestHost?: string): boolean => {
    // Native mobile apps / curl / server-to-server requests without Origin header
    if (!origin) return true;
    // Never allow literal "null" origin
    if (origin === "null") return false;

    const normalized = normalizeOrigin(origin);
    if (CORS_ORIGINS.has(normalized)) return true;

    try {
      const parsedOrigin = new URL(normalized);
      if (requestHost && parsedOrigin.host === requestHost) {
        return true;
      }
      if (
        !IS_PRODUCTION &&
        (parsedOrigin.hostname === "localhost" ||
          parsedOrigin.hostname === "127.0.0.1" ||
          parsedOrigin.hostname.endsWith(".run.app"))
      ) {
        return true;
      }
    } catch {
      return false;
    }

    return false;
  };

  const app = express();
  const httpServer = createServer(app);

  const io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      methods: ["GET", "POST"],
      credentials: true,
    },
    pingInterval: 60000,
    pingTimeout: 120000,
  });

  type AnnouncementSeverity = "info" | "warning" | "urgent";
  interface GlobalAnnouncementPayload {
    id: string;
    message: string;
    severity: AnnouncementSeverity;
    expiresAt: string | null;
    createdAt: string;
  }

  let activeGlobalAnnouncement: GlobalAnnouncementPayload | null = null;

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const reqHost = (req.headers["x-forwarded-host"] as string) || req.headers.host;
    if (origin && !isOriginAllowed(origin, reqHost)) {
      return res.status(403).json({ error: "CORS origin not allowed" });
    }
    next();
  });

  app.use(express.json({ limit: "10mb" }));

  app.use(
    cors((req, callback) => {
      const origin = req.headers.origin;
      if (!origin) {
        return callback(null, { origin: false });
      }
      const reqHost = (req.headers["x-forwarded-host"] as string) || req.headers.host;
      if (isOriginAllowed(origin, reqHost)) {
        return callback(null, { origin: true, credentials: true });
      }
      return callback(null, { origin: false });
    })
  );

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    // Allow iFrame embedding in AI Studio preview
    res.removeHeader("X-Frame-Options");
    next();
  });

  app.get("/api/download", async (req, res) => {
    const user = await getAuthenticatedUser(req, res);
    if (!user) return;

    const { url, name } = req.query;
    if (!url || typeof url !== "string" || (!url.startsWith("http://") && !url.startsWith("https://"))) {
      return res.status(400).send("Invalid URL");
    }

    const rawName = typeof name === "string" ? name : url.split("/").pop()?.split("?")[0] || "download";
    const fileName = rawName.replace(/[\r\n"\\/]/g, "_").slice(0, 180) || "download";
    const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024; // 50 MB max

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);

    try {
      let currentUrl = url;
      let response: Response | null = null;

      for (let redirects = 0; redirects <= 3; redirects++) {
        const safeUrl = await assertSafeExternalUrl(currentUrl);
        const hopResponse = await fetch(safeUrl.toString(), {
          redirect: "manual",
          signal: controller.signal,
        });

        if (hopResponse.status >= 300 && hopResponse.status < 400) {
          const location = hopResponse.headers.get("location");
          if (!location) {
            clearTimeout(timeout);
            return res.status(400).send("Invalid redirect");
          }
          currentUrl = new URL(location, safeUrl).toString();
          continue;
        }

        response = hopResponse;
        break;
      }

      if (!response) {
        clearTimeout(timeout);
        return res.status(400).send("Too many redirects");
      }

      if (!response.ok) {
        clearTimeout(timeout);
        return res.status(response.status).send(`Failed to fetch file: ${response.statusText}`);
      }

      const contentLengthHeader = response.headers.get("content-length");
      if (contentLengthHeader && Number(contentLengthHeader) > MAX_DOWNLOAD_BYTES) {
        clearTimeout(timeout);
        controller.abort();
        return res.status(413).send("File too large");
      }

      if (!response.body) {
        clearTimeout(timeout);
        return res.status(502).send("Empty upstream response");
      }

      const contentType = response.headers.get("content-type") || "application/octet-stream";
      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "private, no-store");
      const safeFileName = fileName.replace(/"/g, '\\"');
      const encodedFileName = encodeURIComponent(fileName);
      res.setHeader("Content-Disposition", `attachment; filename="${safeFileName}"; filename*=UTF-8''${encodedFileName}`);

      let totalBytes = 0;
      const limitStream = new Transform({
        transform(chunk, _encoding, callback) {
          totalBytes += chunk.length;
          if (totalBytes > MAX_DOWNLOAD_BYTES) {
            callback(new Error("File exceeds maximum allowed size"));
            return;
          }
          callback(null, chunk);
        },
      });

      const nodeStream = Readable.fromWeb(response.body as any);
      nodeStream.on("error", () => {
        clearTimeout(timeout);
        if (!res.headersSent) res.status(502).send("Upstream stream error");
        else res.destroy();
      });
      limitStream.on("error", () => {
        clearTimeout(timeout);
        controller.abort();
        if (!res.headersSent) res.status(413).send("File too large");
        else res.destroy();
      });
      res.on("close", () => {
        clearTimeout(timeout);
        controller.abort();
      });
      res.on("finish", () => {
        clearTimeout(timeout);
      });

      nodeStream.pipe(limitStream).pipe(res);
    } catch (err: any) {
      clearTimeout(timeout);
      const message = err?.message || "Download failed";
      const isBlocked =
        message.startsWith("Blocked") ||
        message.includes("protocol") ||
        message.includes("Credentials") ||
        message.includes("DNS");
      console.error("[Download API Proxy] Error downloading file:", message);
      if (!res.headersSent) {
        return res.status(isBlocked ? 403 : 500).send(isBlocked ? "Forbidden URL" : "Download failed");
      }
    }
  });

  app.post("/api/livekit/token", express.json({ limit: "100kb" }), async (req, res) => {
    const user = await getAuthenticatedUser(req, res);
    if (!user) return;

    const { roomName, participantIdentity, participantName, userProfile } = req.body;

    if (!roomName || typeof roomName !== "string") {
      return res.status(400).json({ error: "roomName is required" });
    }

    const requestedIdentity = typeof participantIdentity === "string" ? participantIdentity : user.id;
    const allowedIdentities = new Set([user.id, `${user.id}-appaudio`]);
    if (!allowedIdentities.has(requestedIdentity)) {
      return res.status(403).json({ error: "Forbidden participantIdentity" });
    }

    const access = await canUserAccessChannel(user.id, roomName);
    if (!access.allowed) {
      return res.status(403).json({ error: "Access denied to this voice channel" });
    }

    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;

    if (!apiKey || !apiSecret) {
      return res.status(500).json({ error: "LiveKit server credentials are not configured on this server." });
    }

    try {
      let metadataString: string | undefined;
      if (userProfile && typeof userProfile === "object") {
        metadataString = JSON.stringify({
          id: user.id,
          name: typeof userProfile.name === "string" ? userProfile.name : undefined,
          username: typeof userProfile.username === "string" ? userProfile.username : undefined,
          avatarUrl: typeof userProfile.avatarUrl === "string" ? userProfile.avatarUrl : undefined,
          isMuted: Boolean(userProfile.isMuted),
          isDeafened: Boolean(userProfile.isDeafened),
          isAppAudioPublisher: requestedIdentity.endsWith("-appaudio") ? true : undefined,
        });
      }

      const at = new AccessToken(apiKey, apiSecret, {
        identity: requestedIdentity,
        name: typeof participantName === "string" && participantName ? participantName.slice(0, 80) : requestedIdentity,
        metadata: metadataString,
      });

      at.addGrant({
        roomJoin: true,
        room: roomName,
        canPublish: true,
        canSubscribe: true,
      });

      const token = await at.toJwt();
      res.json({ token });
    } catch (err) {
      console.error("Error generating LiveKit token", err);
      res.status(500).json({ error: "Failed to generate token" });
    }
  });

  app.get("/api/admin/users", async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const resList = await supabaseAdmin.auth.admin.listUsers();
      if (resList.error) throw resList.error;
      const users: any[] = resList.data.users;

      const { data: profiles, error: profilesError } = await supabaseAdmin.from("profiles").select("*");
      if (profilesError) throw profilesError;

      const combined = (profiles || []).map((p: any) => {
        const authUser = users.find((u) => u.id === p.id);
        const provider = authUser?.app_metadata?.provider || authUser?.identities?.[0]?.provider || 'email';
        return { 
          ...p, 
          is_banned: authUser ? !!authUser.banned_until : false,
          provider,
          is_local_user: provider === 'email' || (authUser?.email && authUser.email.endsWith('@drocsid.local'))
        };
      });

      res.json(combined);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/admin/reset-password", express.json(), async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const { userId, newPassword } = req.body;
      if (!userId || !newPassword) {
        return res.status(400).json({ error: "userId and newPassword are required" });
      }

      if (newPassword.length < 6) {
        return res.status(400).json({ error: "Password must be at least 6 characters" });
      }

      const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, {
        password: newPassword,
      });

      if (error) throw error;

      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/admin/ban", express.json(), async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const { userIds, ban } = req.body;
      if (!Array.isArray(userIds)) {
        return res.status(400).json({ error: "userIds must be an array" });
      }

      for (const targetId of userIds) {
        await supabaseAdmin.auth.admin.updateUserById(targetId, {
          ban_duration: ban ? "876000h" : "none",
        });
      }

      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/admin/dashboard", async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const todayIso = today.toISOString();

      const { count: msgCount } = await supabaseAdmin
        .from("messages")
        .select("*", { count: "exact", head: true })
        .gte("created_at", todayIso);

      const { count: accountsCount } = await supabaseAdmin
        .from("profiles")
        .select("*", { count: "exact", head: true })
        .gte("created_at", todayIso);

      const { count: serversCount } = await supabaseAdmin
        .from("servers")
        .select("*", { count: "exact", head: true });

      res.json({
        messagesToday: msgCount || 0,
        accountsToday: accountsCount || 0,
        totalServers: serversCount || 0,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/admin/dashboard/chart", async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const days = 14;
      const dayIndices = Array.from({ length: days }, (_, idx) => days - 1 - idx);

      const chartData = await Promise.all(
        dayIndices.map(async (i) => {
          const d = new Date();
          d.setDate(d.getDate() - i);
          d.setHours(0, 0, 0, 0);

          const nextDay = new Date(d);
          nextDay.setDate(nextDay.getDate() + 1);

          const startIso = d.toISOString();
          const endIso = nextDay.toISOString();

          const [{ count: msgs }, { count: users }] = await Promise.all([
            supabaseAdmin
              .from("messages")
              .select("*", { count: "exact", head: true })
              .gte("created_at", startIso)
              .lt("created_at", endIso),
            supabaseAdmin
              .from("profiles")
              .select("*", { count: "exact", head: true })
              .gte("created_at", startIso)
              .lt("created_at", endIso),
          ]);

          return {
            date: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
            messages: msgs || 0,
            users: users || 0,
          };
        })
      );

      res.json(chartData);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/admin/storage", async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      let totalSize = 0;
      let totalFiles = 0;
      const buckets = ["avatars", "chat-attachments", "server-icons", "server-sounds"];
      const stats: Record<string, { size: number; count: number }> = {};

      async function listAllBucketFiles(bucket: string, folder = ""): Promise<any[]> {
        let results: any[] = [];
        let offset = 0;
        const limit = 100;
        while (true) {
          const { data, error } = await supabaseAdmin.storage.from(bucket).list(folder, {
            limit,
            offset,
            sortBy: { column: "name", order: "asc" },
          });
          if (error || !data || data.length === 0) break;
          for (const item of data) {
            const itemPath = folder ? `${folder}/${item.name}` : item.name;
            if (!item.id || (item as any).id === null || (item as any).metadata === null) {
              const subItems = await listAllBucketFiles(bucket, itemPath);
              results.push(...subItems);
            } else {
              results.push(item);
            }
          }
          if (data.length < limit) break;
          offset += limit;
        }
        return results;
      }

      for (const bucket of buckets) {
        let bucketSize = 0;
        let bucketFiles = 0;
        try {
          const allFiles = await listAllBucketFiles(bucket, "");
          for (const file of allFiles) {
            const size = file.metadata?.size || file.size || 0;
            bucketSize += size;
            bucketFiles += 1;
          }
        } catch (e) {
          console.error(`[AdminStorage] Error listing bucket ${bucket}:`, e);
        }
        stats[bucket] = { size: bucketSize, count: bucketFiles };
        totalSize += bucketSize;
        totalFiles += bucketFiles;
      }

      res.json({ totalSize, totalFiles, buckets: stats });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/reports", express.json(), async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "Missing auth header" });

      const token = authHeader.replace("Bearer ", "");
      const {
        data: { user },
        error: authError,
      } = await supabaseAdmin.auth.getUser(token);

      if (authError || !user) return res.status(401).json({ error: "Invalid token" });

      const { messageId, serverId, reason, content, authorName } = req.body;
      if (!messageId || !reason) {
        return res.status(400).json({ error: "Missing fields" });
      }

      const { data: existingReport } = await supabaseAdmin
        .from("server_logs")
        .select("id")
        .eq("action", "USER_REPORT")
        .eq("user_id", user.id)
        .ilike("details", `%${messageId}%`)
        .maybeSingle();

      if (existingReport) {
        return res.status(400).json({ error: "Vous avez déjà signalé ce message." });
      }

      const { error } = await supabaseAdmin.from("server_logs").insert({
        action: "USER_REPORT",
        server_id: serverId || null,
        user_id: user.id,
        details: JSON.stringify({ messageId, reason, content, authorName, status: "pending" }),
      });

      if (error) throw error;
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/admin/reports", async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const { data, error } = await supabaseAdmin
        .from("server_logs")
        .select("*")
        .eq("action", "USER_REPORT")
        .order("created_at", { ascending: false });

      if (error) throw error;

      let logs = data || [];
      if (logs.length > 0) {
        const userIds = Array.from(new Set(logs.map((l: any) => l.user_id).filter(Boolean)));
        if (userIds.length > 0) {
          const { data: pData } = await supabaseAdmin.from("profiles").select("id, username").in("id", userIds);
          const profilesMap = Object.fromEntries((pData || []).map((p: any) => [p.id, p]));
          logs = logs.map((l: any) => ({ ...l, profiles: profilesMap[l.user_id] || null }));
        }
      }

      res.json(logs);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/admin/reports/:id", express.json(), async (req, res) => {
    try {
      const admin = await requireSuperAdmin(req, res);
      if (!admin) return;

      const { status } = req.body;

      const { data: report, error: fetchErr } = await supabaseAdmin
        .from("server_logs")
        .select("details, user_id")
        .eq("id", req.params.id)
        .single();

      if (fetchErr) throw fetchErr;

      let details: any = null;
      try {
        details = JSON.parse(report.details || "null");
      } catch {
        details = null;
      }

      if (details) details.status = status;

      const { error } = await supabaseAdmin
        .from("server_logs")
        .update({ details: JSON.stringify(details) })
        .eq("id", req.params.id);

      if (error) throw error;

      if (report.user_id) {
        const statusText = status === "resolved" ? "été traité" : "été classé sans suite";
        await supabaseAdmin.from("notifications").insert({
          user_id: report.user_id,
          type: "REPORT_UPDATE",
          data: { reportId: req.params.id, status },
          message: `Votre signalement a ${statusText}.`,
        });

      }

      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/admin/announcement", async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;
      res.json({ announcement: activeGlobalAnnouncement });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/admin/announce", express.json(), async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const {
        message,
        severity = "warning",
        expiresAt = null,
        showBanner = true,
        postToServers = true,
      } = req.body || {};

      const trimmedMessage = typeof message === "string" ? message.trim() : "";
      if (!trimmedMessage) {
        return res.status(400).json({ error: "Message is required" });
      }
      if (!showBanner && !postToServers) {
        return res.status(400).json({ error: "Select at least one delivery target" });
      }

      const normalizedSeverity: AnnouncementSeverity =
        severity === "info" || severity === "warning" || severity === "urgent"
          ? severity
          : "warning";

      let normalizedExpiresAt: string | null = null;
      if (expiresAt) {
        const parsedTime = Date.parse(String(expiresAt));
        if (!Number.isFinite(parsedTime)) {
          return res.status(400).json({ error: "Invalid expiresAt timestamp" });
        }
        normalizedExpiresAt = new Date(parsedTime).toISOString();
      }

      if (showBanner) {
        activeGlobalAnnouncement = {
          id: `ann_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          message: trimmedMessage,
          severity: normalizedSeverity,
          expiresAt: normalizedExpiresAt,
          createdAt: new Date().toISOString(),
        };
        io.emit("global-announcement", activeGlobalAnnouncement);
      }

      let serversReached = 0;
      if (postToServers) {
        const { data: channels } = await supabaseAdmin
          .from("channels")
          .select("id, server_id")
          .eq("type", "TEXT")
          .order("created_at", { ascending: true });

        if (channels && channels.length > 0) {
          const firstChannelPerServer = new Map<string, string>();
          for (const ch of channels) {
            if (!firstChannelPerServer.has((ch as any).server_id)) {
              firstChannelPerServer.set((ch as any).server_id, (ch as any).id);
            }
          }

          const prefix =
            normalizedSeverity === "urgent"
              ? "[URGENT] "
              : normalizedSeverity === "info"
              ? "[INFO] "
              : "[AVERTISSEMENT] ";
          const systemMessage = `SYSTEM ANNOUNCEMENT: ${prefix}${trimmedMessage}`;
          const messagesToInsert = Array.from(firstChannelPerServer.values()).map((chId) => ({
            channel_id: chId,
            author_id: user.id,
            content: systemMessage,
          }));

          if (messagesToInsert.length > 0) {
            const { error: insertError } = await supabaseAdmin.from("messages").insert(messagesToInsert);
            if (insertError) throw insertError;
            serversReached = messagesToInsert.length;
          }
        }
      }

      res.json({
        ok: true,
        serversReached,
        announcement: activeGlobalAnnouncement,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/admin/announce", async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      activeGlobalAnnouncement = null;
      io.emit("global-announcement", null);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/admin/user/:targetId", express.json(), async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const { username, resetAvatar } = req.body;
      const updates: any = {};
      if (username) updates.username = username;
      if (resetAvatar) updates.avatar_url = null;

      const { error } = await supabaseAdmin.from("profiles").update(updates).eq("id", req.params.targetId);
      if (error) throw error;

      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/server/update-member-username", express.json(), async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "Missing auth header" });
      const token = authHeader.replace("Bearer ", "");
      const { data: { user: currentUser }, error: authError } = await supabaseAdmin.auth.getUser(token);
      if (authError || !currentUser) return res.status(401).json({ error: "Invalid token" });

      const { serverId, targetUserId, newUsername } = req.body;
      if (!serverId || !targetUserId || !newUsername) {
        return res.status(400).json({ error: "Missing fields" });
      }

      const [rolesRes, membersRes, serverRes] = await Promise.all([
        supabaseAdmin.from('roles').select('*').eq('server_id', serverId),
        supabaseAdmin.from('server_members').select('*').eq('server_id', serverId).in('user_id', [currentUser.id, targetUserId]),
        supabaseAdmin.from('servers').select('owner_id').eq('id', serverId).single()
      ]);

      const roles = rolesRes.data || [];
      const members = membersRes.data || [];
      const server = serverRes.data;

      const currentMember = members.find(m => m.user_id === currentUser.id);
      const targetMember = members.find(m => m.user_id === targetUserId);

      if (!currentMember || !targetMember || !server) {
        return res.status(403).json({ error: "Access denied" });
      }

      const isOwner = server.owner_id === currentUser.id;
      const targetIsOwner = server.owner_id === targetUserId;

      if (targetIsOwner) return res.status(403).json({ error: "Cannot modify owner" });

      let currentHighestOrder = isOwner ? 0 : Infinity;
      let hasModPerm = isOwner;
      
      const currentRoles = roles.filter(r => currentMember.roles.includes(r.id));
      currentRoles.forEach(r => {
        if ((r.order || 999) < currentHighestOrder) currentHighestOrder = r.order || 999;
        if (r.permissions?.includes('ADMINISTRATOR') || r.permissions?.includes('KICK_MEMBERS') || r.permissions?.includes('BAN_MEMBERS')) {
          hasModPerm = true;
        }
      });

      if (!hasModPerm) return res.status(403).json({ error: "Insufficient permissions" });

      let targetHighestOrder = Infinity;
      const targetRoles = roles.filter(r => targetMember.roles.includes(r.id));
      targetRoles.forEach(r => {
        if ((r.order || 999) < targetHighestOrder) targetHighestOrder = r.order || 999;
      });

      if (!isOwner && currentHighestOrder >= targetHighestOrder) {
        return res.status(403).json({ error: "Target has higher or equal rank" });
      }

      // Update username
      const { error: updateError } = await supabaseAdmin
        .from('profiles')
        .update({ username: newUsername })
        .eq('id', targetUserId);

      if (updateError) throw updateError;

      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/admin/server/:targetId", express.json(), async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const { name, ownerId } = req.body;
      const updates: any = {};
      if (name) updates.name = name;
      if (ownerId) updates.owner_id = ownerId;

      const { error } = await supabaseAdmin.from("servers").update(updates).eq("id", req.params.targetId);
      if (error) throw error;

      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/admin/audit", async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const { data: latestUsers } = await supabaseAdmin
        .from("profiles")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(20);

      const { data: latestServers } = await supabaseAdmin
        .from("servers")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(20);

      const logs = [
        ...(latestUsers || []).map((u: any) => ({
          type: "user_joined",
          title: `Nouvel utilisateur ${u.username}`,
          date: u.created_at,
          details: u.id,
        })),
        ...(latestServers || []).map((s: any) => ({
          type: "server_created",
          title: `Nouveau serveur ${s.name}`,
          date: s.created_at,
          details: s.id,
        })),
      ]
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
        .slice(0, 40);

      res.json(logs);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/admin/messages/search", async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const q = req.query.q;
      if (!q || typeof q !== "string") return res.json([]);

      const { data, error } = await supabaseAdmin
        .from("messages")
        .select("*")
        .ilike("content", `%${q}%`)
        .order("created_at", { ascending: false })
        .limit(30);

      if (error) throw error;

      let messages = data || [];
      if (messages.length > 0) {
        const authorIds = Array.from(new Set(messages.map((m: any) => m.author_id).filter(Boolean)));
        const channelIds = Array.from(new Set(messages.map((m: any) => m.channel_id).filter(Boolean)));

        const [profilesRes, channelsRes] = await Promise.all([
          supabaseAdmin.from("profiles").select("id, username").in("id", authorIds),
          supabaseAdmin.from("channels").select("id, name, server_id").in("id", channelIds),
        ]);

        const profilesMap = Object.fromEntries((profilesRes.data || []).map((p: any) => [p.id, p]));
        const channelsMap = Object.fromEntries((channelsRes.data || []).map((c: any) => [c.id, c]));

        const serverIds = Array.from(new Set((channelsRes.data || []).map((c: any) => c.server_id).filter(Boolean)));
        const { data: serversData } = await supabaseAdmin.from("servers").select("id, name").in("id", serverIds);
        const serversMap = Object.fromEntries((serversData || []).map((s: any) => [s.id, s]));

        messages = messages.map((m: any) => {
          const chan = channelsMap[m.channel_id];
          const serv = chan ? serversMap[chan.server_id] : null;
          return {
            ...m,
            profile: profilesMap[m.author_id] || null,
            channel: chan ? { ...chan, server: serv || null } : null,
          };
        });
      }

      res.json(messages);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/admin/messages/:id", async (req, res) => {
    try {
      const user = await requireSuperAdmin(req, res);
      if (!user) return;

      const { error } = await supabaseAdmin.from("messages").delete().eq("id", req.params.id);
      if (error) throw error;
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/push/expo-subscribe", express.json(), async (req, res) => {
    const { token, userId } = req.body;
    if (!token || !userId) {
      return res.status(400).json({ error: "token and userId are required" });
    }

    try {
      const { error } = await supabaseAdmin
        .from("expo_push_tokens")
        .upsert({ user_id: userId, token }, { onConflict: "user_id, token" });

      if (error) return res.status(500).json({ error: error.message });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: "Failed to save expo token" });
    }
  });

  app.delete("/api/push/expo-unsubscribe", express.json(), async (req, res) => {
    const { token, userId } = req.body;
    if (!token || !userId) {
       return res.status(400).json({ error: "token and userId are required" });
    }
    await supabaseAdmin.from("expo_push_tokens").delete().eq("user_id", userId).eq("token", token);
    res.json({ ok: true });
  });

  app.get("/api/push/test", async (req, res) => {
    const admin = await requireSuperAdmin(req, res);
    if (!admin) return;

    const userId = req.query.userId as string;
    if (!userId) return res.status(400).json({ error: "Missing userId query parameter" });
    
    try {
      const { data: expoData, error: expoError } = await supabaseAdmin
        .from("expo_push_tokens")
        .select("token")
        .eq("user_id", userId);

      if (expoError || !expoData?.length) {
        return res.json({ error: "No expo tokens found for this user", expoError });
      }

      const messages = expoData.map((row: any) => ({
        to: row.token,
        sound: 'default',
        title: "Test de push API",
        body: "Corps du test push",
        priority: 'high',
        channelId: 'default',
        data: { url: "/channels/@me" }
      }));

      const expoRes = await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Accept-encoding': 'gzip, deflate',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(messages),
      });

      const resJson = await expoRes.json();
      return res.json({ 
        ok: true, 
        tokens_found: expoData.length, 
        expo_response: resJson 
      });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/push/test-all", async (req, res) => {
    const admin = await requireSuperAdmin(req, res);
    if (!admin) return;

    try {
      const { data: expoData, error: expoError } = await supabaseAdmin
        .from("expo_push_tokens")
        .select("token, user_id");

      if (expoError || !expoData?.length) {
        return res.json({ error: "No expo tokens found in DB", expoError });
      }

      const messages = expoData.map((row: any) => ({
        to: row.token,
        sound: 'default',
        title: "Test Global Push API",
        body: "Ceci est un test envoyé à tous les terminaux enregistrés.",
        priority: 'high',
        channelId: 'default',
        data: { url: "/channels/@me" }
      }));

      const expoRes = await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Accept-encoding': 'gzip, deflate',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(messages),
      });

      const resJson = await expoRes.json();
      return res.json({ 
        ok: true, 
        tokens_found: expoData.length, 
        expo_response: resJson
      });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  const onlineUsers = new Map<string, Set<string>>();
  const voiceRooms = new Map<string, Map<string, any>>();
  const socketVoiceMap = new Map<string, { userId: string; channelId: string }>();
  const activeChannelRecordings = new Map<
    string,
    { userId: string; userName: string; startedAt: string; socketId: string }
  >();

  const serializeRecording = (
    rec?: { userId: string; userName: string; startedAt: string; socketId: string } | null
  ) => (rec ? { userId: rec.userId, userName: rec.userName, startedAt: rec.startedAt } : null);

  const releaseChannelRecording = (channelId: string, onlyForUserId?: string, onlyForSocketId?: string) => {
    const rec = activeChannelRecordings.get(channelId);
    if (!rec) return false;
    if (onlyForUserId && rec.userId !== onlyForUserId) return false;
    if (onlyForSocketId && rec.socketId !== onlyForSocketId) return false;
    activeChannelRecordings.delete(channelId);
    io.emit("voice-recording-updated", { channelId, recording: null });
    return true;
  };

  const webhookReceiver = new WebhookReceiver(
    process.env.LIVEKIT_API_KEY || "",
    process.env.LIVEKIT_API_SECRET || ""
  );

  app.post("/api/livekit/webhook", express.raw({ type: "application/webhook+json" }), async (req, res) => {
    try {
      const event = await webhookReceiver.receive(req.body.toString('utf8'), req.get('Authorization'));
      console.log(`[LiveKit Webhook] Event reçu: ${event.event}`);
      console.log(`[LiveKit Webhook] Room: ${event.room?.name}, Participant: ${event.participant?.identity}`);
      const roomName = event.room?.name || event.room?.sid;
      
      if (!roomName) return res.status(200).send();

      let updated = false;

      if (event.event === "participant_joined") {
        const identity = event.participant?.identity;
        if (!identity) return res.status(200).send();

        let metadataObj: Record<string, any> = {};
        try {
          if (event.participant?.metadata) {
            metadataObj = JSON.parse(event.participant.metadata);
          }
        } catch(e) {}

        // Participant technique dédié à la capture audio d'application (ne doit jamais apparaître dans voiceRooms)
        if (identity.endsWith("-appaudio") || metadataObj?.isAppAudioPublisher) {
          return res.status(200).send();
        }

        // Si ce participant était présent dans d'autres salons vocaux, on le nettoie immédiatement
        voiceRooms.forEach((participantsMap, otherRoom) => {
          if (otherRoom !== roomName && participantsMap.has(identity)) {
            participantsMap.delete(identity);
            io.emit("voice-participants-update", {
              channelId: otherRoom,
              participants: Array.from(participantsMap.values()),
            });
            if (participantsMap.size === 0) {
              voiceRooms.delete(otherRoom);
            }
          }
        });
        
        if (!voiceRooms.has(roomName)) voiceRooms.set(roomName, new Map());
        
        const existingData = voiceRooms.get(roomName)?.get(identity) || {};
        voiceRooms.get(roomName)?.set(identity, { ...metadataObj, ...existingData, id: identity });
        updated = true;
      } else if (event.event === "participant_left") {
        const identity = event.participant?.identity;
        if (identity && voiceRooms.get(roomName)?.delete(identity)) {
          updated = true;
        }
      } else if (event.event === "room_finished") {
        voiceRooms.delete(roomName);
        updated = true;
      }

      if (updated) {
        console.log(`[LiveKit Webhook -> Socket] Émission de la mise à jour des participants pour le salon: ${roomName} (${voiceRooms.get(roomName)?.size || 0} participants)`);
        io.emit("voice-participants-update", {
          channelId: roomName,
          participants: Array.from(voiceRooms.get(roomName)?.values() || []),
        });
        
        if (event.event === "room_finished" || (voiceRooms.has(roomName) && voiceRooms.get(roomName)?.size === 0)) {
           voiceRooms.delete(roomName);
           releaseChannelRecording(roomName);
        }
      }

      res.status(200).send();
    } catch (err: any) {
      console.error("LiveKit Webhook error:", err.message);
      res.status(400).send();
    }
  });

  io.use(async (socket, next) => {
    try {
      const authToken =
        typeof socket.handshake.auth?.token === "string"
          ? socket.handshake.auth.token.trim()
          : "";
      const headerAuth =
        typeof socket.handshake.headers?.authorization === "string" &&
        socket.handshake.headers.authorization.startsWith("Bearer ")
          ? socket.handshake.headers.authorization.slice(7).trim()
          : "";

      const token = authToken || headerAuth;
      if (!token) {
        return next(new Error("Unauthorized: Missing token"));
      }

      const {
        data: { user },
        error,
      } = await supabaseAdmin.auth.getUser(token);

      if (error || !user) {
        console.warn("[Socket Auth] Token validation failed:", error?.message || "No user found");
        return next(new Error("Unauthorized: Invalid token"));
      }

      socket.data.userId = user.id;
      return next();
    } catch {
      return next(new Error("Unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const currentUserId = socket.data.userId as string;
    console.log("User connected", socket.id, "user:", currentUserId);
    const authorizedChannels = new Set<string>();

    if (!onlineUsers.has(currentUserId)) onlineUsers.set(currentUserId, new Set());
    onlineUsers.get(currentUserId)?.add(socket.id);
    io.emit("online-users", Array.from(onlineUsers.keys()));

    voiceRooms.forEach((participantsMap, channelId) => {
      socket.emit("voice-participants-update", {
        channelId,
        participants: Array.from(participantsMap.values()),
      });
    });

    activeChannelRecordings.forEach((rec, channelId) => {
      socket.emit("voice-recording-updated", {
        channelId,
        recording: serializeRecording(rec),
      });
    });

    socket.emit("global-announcement", activeGlobalAnnouncement);

    const ensureChannelAccess = async (channelId: unknown): Promise<boolean> => {
      if (!currentUserId || typeof channelId !== "string" || !channelId) return false;
      if (authorizedChannels.has(channelId)) return true;

      const access = await canUserAccessChannel(currentUserId, channelId);
      if (access.allowed) {
        authorizedChannels.add(channelId);
        return true;
      }
      return false;
    };

    const joinAuthorizedChannel = async (channelId: string) => {
      if (await ensureChannelAccess(channelId)) {
        socket.join(channelId);
      }
    };

    // Keep identify as an idempotent state resync, always using verified socket.data.userId
    socket.on("identify", async () => {
      if (!onlineUsers.has(currentUserId)) onlineUsers.set(currentUserId, new Set());
      onlineUsers.get(currentUserId)?.add(socket.id);

      io.emit("online-users", Array.from(onlineUsers.keys()));

      voiceRooms.forEach((participantsMap, channelId) => {
        socket.emit("voice-participants-update", {
          channelId,
          participants: Array.from(participantsMap.values()),
        });
      });

      activeChannelRecordings.forEach((rec, channelId) => {
        socket.emit("voice-recording-updated", {
          channelId,
          recording: serializeRecording(rec),
        });
      });

      socket.emit("global-announcement", activeGlobalAnnouncement);
    });

    const cleanupVoiceRoom = async (channelId: string) => {
      const room = voiceRooms.get(channelId);
      if (!room || room.size === 0) {
        voiceRooms.delete(channelId);
        releaseChannelRecording(channelId);
      }
    };

    socket.on("join-voice-channel", async (data) => {
      const channelId = data?.channelId;
      const user = data?.user;
      if (!channelId || typeof channelId !== "string") return;
      if (!(await ensureChannelAccess(channelId))) return;

      // 1. Règle d'unicité stricte : Nettoyer l'utilisateur authentifié de TOUS les autres salons vocaux
      for (const [otherChannelId, participantsMap] of voiceRooms.entries()) {
        if (otherChannelId !== channelId && participantsMap.has(currentUserId)) {
          participantsMap.delete(currentUserId);
          releaseChannelRecording(otherChannelId, currentUserId);
          io.emit("voice-participants-update", {
            channelId: otherChannelId,
            participants: Array.from(participantsMap.values()),
          });
          if (participantsMap.size === 0) {
            await cleanupVoiceRoom(otherChannelId);
          }
        }
      }

      const existingVoice = socketVoiceMap.get(socket.id);
      if (existingVoice && existingVoice.channelId !== channelId) {
        socketVoiceMap.delete(socket.id);
      }

      socketVoiceMap.set(socket.id, { userId: currentUserId, channelId });

      let room = voiceRooms.get(channelId);
      if (!room) {
        room = new Map();
        voiceRooms.set(channelId, room);
      }
      const existing = room.get(currentUserId) || {};
      const safeUserPayload = user && typeof user === "object" ? { ...user, id: currentUserId } : { id: currentUserId };
      room.set(currentUserId, { ...existing, ...safeUserPayload, id: currentUserId });
      
      io.emit("voice-participants-update", {
        channelId,
        participants: Array.from(room.values()),
      });

      const activeRec = activeChannelRecordings.get(channelId);
      if (activeRec) {
        socket.emit("voice-recording-updated", {
          channelId,
          recording: serializeRecording(activeRec),
        });
      }
    });

    socket.on("leave-voice-channel", async (data) => {
      const channelId = data?.channelId;
      if (!channelId || typeof channelId !== "string") return;

      const existingVoice = socketVoiceMap.get(socket.id);
      if (existingVoice && existingVoice.channelId === channelId) {
        socketVoiceMap.delete(socket.id);
      }
      releaseChannelRecording(channelId, currentUserId);
      voiceRooms.get(channelId)?.delete(currentUserId);
      const room = voiceRooms.get(channelId);
      if (room) {
        io.emit("voice-participants-update", {
          channelId,
          participants: Array.from(room.values()),
        });
        if (room.size === 0) await cleanupVoiceRoom(channelId);
      }
    });

    socket.on("voice-state-update", async (data) => {
      const channelId = data?.channelId;
      const targetUserId = data?.userId;
      const updates = data?.updates;
      if (!channelId || typeof channelId !== "string" || !updates || typeof updates !== "object") return;
      if (targetUserId && targetUserId !== currentUserId) return;
      if (!(await ensureChannelAccess(channelId))) return;

      const room = voiceRooms.get(channelId);
      if (!room || !room.has(currentUserId)) return;

      const existingUser = room.get(currentUserId) || { id: currentUserId };
      room.set(currentUserId, { ...existingUser, ...updates, id: currentUserId });
      io.emit("voice-participants-update", {
        channelId,
        participants: Array.from(room.values()),
      });
    });

    socket.on("request-voice-states", () => {
      voiceRooms.forEach((participantsMap, channelId) => {
        socket.emit("voice-participants-update", {
          channelId,
          participants: Array.from(participantsMap.values()),
        });
      });
      activeChannelRecordings.forEach((rec, channelId) => {
        socket.emit("voice-recording-updated", {
          channelId,
          recording: serializeRecording(rec),
        });
      });
    });

    socket.on("start-voice-recording", async (data, ack) => {
      const channelId = data?.channelId;
      const requestedName =
        typeof data?.userName === "string" && data.userName.trim()
          ? data.userName.trim().slice(0, 64)
          : "Utilisateur";
      const respond = (payload: any) => {
        if (typeof ack === "function") ack(payload);
      };

      if (!channelId || typeof channelId !== "string") {
        return respond({ ok: false, error: "invalid_channel" });
      }
      if (!(await ensureChannelAccess(channelId))) {
        return respond({ ok: false, error: "forbidden" });
      }

      const room = voiceRooms.get(channelId);
      if (!room || !room.has(currentUserId)) {
        return respond({ ok: false, error: "not_in_channel" });
      }

      const existing = activeChannelRecordings.get(channelId);
      if (existing) {
        return respond({
          ok: false,
          error: "already_recording",
          recording: serializeRecording(existing),
        });
      }

      const memberState = room.get(currentUserId);
      const rec = {
        userId: currentUserId,
        userName: memberState?.name || requestedName,
        startedAt: new Date().toISOString(),
        socketId: socket.id,
      };
      activeChannelRecordings.set(channelId, rec);
      const serialized = serializeRecording(rec);
      io.emit("voice-recording-updated", { channelId, recording: serialized });
      return respond({ ok: true, recording: serialized });
    });

    socket.on("stop-voice-recording", async (data, ack) => {
      const channelId = data?.channelId;
      const respond = (payload: any) => {
        if (typeof ack === "function") ack(payload);
      };
      if (!channelId || typeof channelId !== "string") {
        return respond({ ok: false, error: "invalid_channel" });
      }
      const existing = activeChannelRecordings.get(channelId);
      if (!existing) {
        return respond({ ok: true, recording: null });
      }
      if (existing.userId !== currentUserId) {
        return respond({
          ok: false,
          error: "not_owner",
          recording: serializeRecording(existing),
        });
      }
      releaseChannelRecording(channelId, currentUserId);
      return respond({ ok: true, recording: null });
    });

    socket.on("join-channel", async (channelId) => {
      if (typeof channelId !== "string" || !channelId) return;
      await joinAuthorizedChannel(channelId);
    });

    socket.on("leave-channel", (channelId) => {
      if (typeof channelId === "string" && channelId) {
        authorizedChannels.delete(channelId);
        socket.leave(channelId);
      }
    });

    socket.on("signal", async (data) => {
      if (!data?.channelId || !(await ensureChannelAccess(data.channelId))) return;
      io.to(data.channelId).emit("signal", data);
    });

    socket.on("typing", async (data) => {
      if (!data?.channelId || !(await ensureChannelAccess(data.channelId))) return;
      socket.to(data.channelId).emit("typing", { ...data, userId: currentUserId });
    });

    socket.on("new-message", async (message) => {
      if (!message?.channel_id || !(await ensureChannelAccess(message.channel_id))) return;
      if (message.author_id && message.author_id !== currentUserId) return;
      io.to(message.channel_id).emit("message", message);
    });

    socket.on("new-dm-message", async (message) => {
      if (!message?.dm_id || !(await ensureChannelAccess(message.dm_id))) return;
      if (message.author_id && message.author_id !== currentUserId) return;
      io.to(message.dm_id).emit("dm-message", message);
    });

    socket.on("update-message", async (message) => {
      const target = message?.channel_id || message?.dm_id;
      if (!target || !(await ensureChannelAccess(target))) return;
      const event = message.dm_id ? "dm-message-updated" : "message-updated";
      io.to(target).emit(event, message);
    });

    socket.on("delete-message", async (data) => {
      const target = data?.channelId || data?.dmId;
      if (!target || !(await ensureChannelAccess(target))) return;
      const event = data.isDM ? "dm-message-deleted" : "message-deleted";
      io.to(target).emit(event, data.id);
    });

    socket.on("message-reaction", async (data) => {
      const target = data?.channelId || data?.dmId;
      if (!target || !(await ensureChannelAccess(target))) return;
      const event = data.isDM ? "dm-message-updated" : "message-updated";
      io.to(target).emit(event, {
        id: data.messageId,
        reactions: data.reactions,
        channel_id: data.channelId,
        dm_id: data.dmId,
      });
    });

    socket.on("dm-read", async (data) => {
      if (!data?.dmId || !(await ensureChannelAccess(data.dmId))) return;
      if (data.userId && data.userId !== currentUserId) return;
      socket.to(data.dmId).emit("dm-read", { ...data, userId: currentUserId });
    });

    socket.on("move-user", async (data) => {
      const targetUserId = data?.userId;
      const targetChannelId = data?.channelId ?? null;
      if (!targetUserId || typeof targetUserId !== "string") return;

      let serverIdToCheck: string | null = typeof data?.serverId === "string" ? data.serverId : null;
      if (!serverIdToCheck && typeof targetChannelId === "string" && targetChannelId) {
        const { data: targetChan } = await supabaseAdmin
          .from("channels")
          .select("server_id")
          .eq("id", targetChannelId)
          .maybeSingle();
        serverIdToCheck = targetChan?.server_id || null;
      }
      if (!serverIdToCheck) {
        // Disconnect from voice: locate target user's active voice channel
        for (const [voiceChannelId, participantsMap] of voiceRooms.entries()) {
          if (participantsMap.has(targetUserId)) {
            const { data: voiceChan } = await supabaseAdmin
              .from("channels")
              .select("server_id")
              .eq("id", voiceChannelId)
              .maybeSingle();
            if (voiceChan?.server_id) {
              serverIdToCheck = voiceChan.server_id;
              break;
            }
          }
        }
      }

      if (!serverIdToCheck) return;
      const allowed = await userHasServerModPermission(currentUserId, serverIdToCheck, [
        "MOVE_MEMBERS",
        "KICK_MEMBERS",
        "BAN_MEMBERS",
      ]);
      if (!allowed) return;

      const sockets = onlineUsers.get(targetUserId);
      sockets?.forEach((socketId) => io.to(socketId).emit("force-move", { channelId: targetChannelId }));
    });

    socket.on("force-mute", async (data) => {
      const targetUserId = data?.userId;
      if (!targetUserId || typeof targetUserId !== "string") return;

      let serverIdToCheck: string | null = typeof data?.serverId === "string" ? data.serverId : null;
      if (!serverIdToCheck) {
        for (const [voiceChannelId, participantsMap] of voiceRooms.entries()) {
          if (participantsMap.has(targetUserId)) {
            const { data: voiceChan } = await supabaseAdmin
              .from("channels")
              .select("server_id")
              .eq("id", voiceChannelId)
              .maybeSingle();
            if (voiceChan?.server_id) {
              serverIdToCheck = voiceChan.server_id;
              break;
            }
          }
        }
      }

      if (!serverIdToCheck) return;
      const allowed = await userHasServerModPermission(currentUserId, serverIdToCheck, ["MUTE_MEMBERS"]);
      if (!allowed) return;

      const sockets = onlineUsers.get(targetUserId);
      sockets?.forEach((socketId) => io.to(socketId).emit("force-mute", { mute: Boolean(data.mute) }));
    });

    socket.on("server-kick", async (data) => {
      const targetUserId = data?.userId;
      const serverId = data?.serverId;
      if (!targetUserId || !serverId || typeof targetUserId !== "string" || typeof serverId !== "string") return;

      const allowed = await userHasServerModPermission(currentUserId, serverId, ["KICK_MEMBERS", "BAN_MEMBERS"]);
      if (!allowed) return;

      const sockets = onlineUsers.get(targetUserId);
      sockets?.forEach((socketId) => io.to(socketId).emit("server-kick", { serverId }));
    });

    socket.on("play-soundboard-sound", async (data) => {
      if (!data?.channelId || !(await ensureChannelAccess(data.channelId))) return;
      io.to(data.channelId).emit("soundboard-sound-played", data);
    });

    socket.on("disconnect", async () => {
      const voiceInfo = socketVoiceMap.get(socket.id);
      if (voiceInfo) {
        socketVoiceMap.delete(socket.id);
      }

      if (currentUserId && onlineUsers.has(currentUserId)) {
        const sockets = onlineUsers.get(currentUserId);
        sockets?.delete(socket.id);
        if (sockets?.size === 0) {
          onlineUsers.delete(currentUserId);

          // Si l'utilisateur n'a plus aucun socket actif (fermeture du navigateur / PC éteint),
          // on planifie un nettoyage automatique de ses salons vocaux après 5 secondes si pas reconnecté.
          const disconnectedUserId = currentUserId;
          setTimeout(async () => {
            const isBackOnline = onlineUsers.has(disconnectedUserId) && (onlineUsers.get(disconnectedUserId)?.size || 0) > 0;
            if (!isBackOnline) {
              voiceRooms.forEach(async (participantsMap, channelId) => {
                if (participantsMap.has(disconnectedUserId)) {
                  participantsMap.delete(disconnectedUserId);
                  releaseChannelRecording(channelId, disconnectedUserId);
                  io.emit("voice-participants-update", {
                    channelId,
                    participants: Array.from(participantsMap.values()),
                  });
                  if (participantsMap.size === 0) {
                    await cleanupVoiceRoom(channelId);
                  }
                }
              });
            }
          }, 5000);
        }
        io.emit("online-users", Array.from(onlineUsers.keys()));
      }

      console.log("Socket disconnected", socket.id);
    });
  });

  if (!IS_PRODUCTION) {
    console.log("Starting in DEVELOPMENT mode with Vite middleware...");
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    console.log("Starting in PRODUCTION mode...");
    const distPath = path.join(process.cwd(), "dist");

    app.use((req, res, next) => {
      const url = req.path;
      if (url === "/sw.js" || url.endsWith("sw.js")) {
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        res.setHeader("Pragma", "no-cache");
      } else if (url.endsWith(".webmanifest") || url.endsWith("manifest.json")) {
        res.setHeader("Content-Type", "application/manifest+json");
        res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
      } else if (url.startsWith("/assets/")) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else {
        res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
      }
      next();
    });

    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      if (
        req.path.startsWith("/api") ||
        req.path.startsWith("/socket.io") ||
        req.path.startsWith("/livekit")
      ) {
        return res.status(404).json({ error: "API route not found" });
      }
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running in ${IS_PRODUCTION ? "production" : "development"} mode on http://0.0.0.0:${PORT}`);
  });
}

startServer();
