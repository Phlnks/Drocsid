import { useState, useEffect } from 'react';
import { X, Shield, Search, Check, Trash2, Server, Users as UsersIcon, LogIn, Ban, Link2, Ghost, BarChart2, Bell, Edit, MessageSquare, History, Flag, Database, Key, Clock, AlertTriangle, AlertOctagon, Info } from 'lucide-react';
import { supabase } from '../../supabase';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../store/authStore';
import { useAppStore } from '../../store/appStore';
import { useInstanceStore } from '../../store/instanceStore';
import { copyToClipboard } from '../../lib/utils';
import { buildInviteUrl } from '../../lib/inviteUtils';
import clsx from 'clsx';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer } from 'recharts';
import { useEscapeKey } from '../../lib/useEscapeKey';
import ConfirmModal from './ConfirmModal';
import PromptModal from './PromptModal';

function formatBytes(bytes: number, decimals = 2) {
  if (!+bytes) return '0 Bytes';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

interface SuperAdminModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function SuperAdminModal({ isOpen, onClose }: SuperAdminModalProps) {
  const { t } = useTranslation();
  const { user: currentUser, currentUserProfile, startImpersonation } = useAuthStore();
  const { addNotification, setSelectedServerId, globalAnnouncement, setGlobalAnnouncement } = useAppStore();
  const { getCurrentInstance } = useInstanceStore();
  
  const [activeTab, setActiveTab] = useState<'users' | 'servers' | 'dashboard' | 'messages' | 'audit' | 'reports' | 'storage'>('users');
  const [users, setUsers] = useState<any[]>([]);
  const [servers, setServers] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [chartData, setChartData] = useState<any[]>([]);
  const [storageStats, setStorageStats] = useState<any>(null);
  const [reports, setReports] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [messages, setMessages] = useState<any[]>([]);
  const [messageSearch, setMessageSearch] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [announcementSeverity, setAnnouncementSeverity] = useState<'info' | 'warning' | 'urgent'>('warning');
  const [countdownPreset, setCountdownPreset] = useState<'none' | '15m' | '1h' | '6h' | '24h' | 'custom'>('none');
  const [customExpiresAt, setCustomExpiresAt] = useState('');
  const [showBanner, setShowBanner] = useState(true);
  const [postToServers, setPostToServers] = useState(true);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    description: string;
    confirmText?: string;
    danger?: boolean;
    onConfirm: () => void | Promise<void>;
  } | null>(null);
  const [resetPwdTarget, setResetPwdTarget] = useState<any>(null);
  const [editUserTarget, setEditUserTarget] = useState<{
    user: any;
    username: string;
    resetAvatar: boolean;
  } | null>(null);
  const [editServerTarget, setEditServerTarget] = useState<{
    server: any;
    name: string;
    ownerId: string;
  } | null>(null);

  const getFreshSessionAndBaseUrl = async () => {
    let { data: { session } } = await supabase.auth.getSession();
    
    if (session) {
      const isExpired = session.expires_at ? (session.expires_at * 1000 < Date.now() + 120000) : false;
      if (isExpired) {
        console.log('[SuperAdmin] Token is close to expiring or expired. Refreshing session...');
        const { data, error } = await supabase.auth.refreshSession();
        if (!error && data?.session) {
          session = data.session;
        } else if (error) {
          console.error('[SuperAdmin] Failed to refresh session:', error);
        }
      }
    }
    
    let baseUrl = getCurrentInstance()?.socketUrl || window.location.origin;
    if (baseUrl.includes('file://') || baseUrl.includes('drocsid://')) {
      baseUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3000';
    }
    baseUrl = baseUrl.replace(/\/+$/, '');
    
    return { session, baseUrl };
  };

  useEscapeKey(
    isOpen &&
      !!currentUserProfile?.is_super_admin &&
      !confirmDialog &&
      !resetPwdTarget &&
      !editUserTarget &&
      !editServerTarget,
    onClose,
    50
  );
  useEscapeKey(!!editUserTarget, () => setEditUserTarget(null), 80);
  useEscapeKey(!!editServerTarget, () => setEditServerTarget(null), 80);

  useEffect(() => {
    if (isOpen && currentUserProfile?.is_super_admin) {
      loadData();
    }
  }, [isOpen, currentUserProfile, activeTab]);

  const loadData = async () => {
    setLoading(true);
    setSelectedUserIds(new Set());
    try {
      const { session, baseUrl } = await getFreshSessionAndBaseUrl();
      if (!session) return;

      if (activeTab === 'users') {
        const res = await fetch(`${baseUrl}/api/admin/users`, {
          headers: { 'Authorization': `Bearer ${session.access_token}` }
        });
        if (!res.ok) throw new Error(await res.text());
        const data = await res.json();
        setUsers(data || []);
      } else if (activeTab === 'servers') {
        const { data: serversData, error } = await supabase
          .from('servers')
          .select('*')
          .order('created_at', { ascending: false });
        if (error) throw error;
        
        if (serversData && serversData.length > 0) {
          const ownerIds = [...new Set(serversData.map(s => s.owner_id))].filter(Boolean);
          const { data: profilesData } = await supabase
            .from('profiles')
            .select('id, username')
            .in('id', ownerIds);
            
          const mappedServers = serversData.map((s: any) => {
            const profile = profilesData?.find(p => p.id === s.owner_id);
            return {
              ...s,
              profiles: profile ? { username: profile.username } : null
            };
          });
          setServers(mappedServers || []);
        } else {
          setServers([]);
        }
      } else if (activeTab === 'dashboard') {
        const resStats = await fetch(`${baseUrl}/api/admin/dashboard`, {
          headers: { 'Authorization': `Bearer ${session.access_token}` }
        });
        if (!resStats.ok) throw new Error(await resStats.text());
        setStats(await resStats.json());

        const resChart = await fetch(`${baseUrl}/api/admin/dashboard/chart`, {
          headers: { 'Authorization': `Bearer ${session.access_token}` }
        });
        if (resChart.ok) setChartData(await resChart.json());

        const resStorage = await fetch(`${baseUrl}/api/admin/storage`, {
          headers: { 'Authorization': `Bearer ${session.access_token}` }
        });
        if (resStorage.ok) setStorageStats(await resStorage.json());

        const resAnn = await fetch(`${baseUrl}/api/admin/announcement`, {
          headers: { 'Authorization': `Bearer ${session.access_token}` }
        });
        if (resAnn.ok) {
          const annData = await resAnn.json();
          setGlobalAnnouncement(annData?.announcement || null);
        }

      } else if (activeTab === 'storage') {
        const resStorage = await fetch(`${baseUrl}/api/admin/storage`, {
          headers: { 'Authorization': `Bearer ${session.access_token}` }
        });
        if (resStorage.ok) setStorageStats(await resStorage.json());
      } else if (activeTab === 'audit') {
        const res = await fetch(`${baseUrl}/api/admin/audit`, {
          headers: { 'Authorization': `Bearer ${session.access_token}` }
        });
        if (!res.ok) throw new Error(await res.text());
        setAuditLogs(await res.json() || []);
      } else if (activeTab === 'reports') {
        const res = await fetch(`${baseUrl}/api/admin/reports`, {
          headers: { 'Authorization': `Bearer ${session.access_token}` }
        });
        if (!res.ok) throw new Error(await res.text());
        setReports(await res.json() || []);
      }
    } catch (err: any) {
      console.error(err);
      addNotification(`Error loading ${activeTab}: ` + err.message, "error");
    } finally {
      setLoading(false);
    }
  };

  const computeAnnouncementExpiresAt = (): string | null => {
    if (countdownPreset === 'none') return null;
    if (countdownPreset === 'custom') {
      if (!customExpiresAt) return null;
      const parsed = Date.parse(customExpiresAt);
      return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
    }
    const minutesMap: Record<'15m' | '1h' | '6h' | '24h', number> = {
      '15m': 15,
      '1h': 60,
      '6h': 360,
      '24h': 1440,
    };
    const ms = minutesMap[countdownPreset] * 60 * 1000;
    return new Date(Date.now() + ms).toISOString();
  };

  const handleGlobalAnnounce = () => {
    if (!announcement.trim()) return;
    if (!showBanner && !postToServers) {
      addNotification("Sélectionnez au moins un canal de diffusion (bannière ou salons).", "error");
      return;
    }
    if (countdownPreset === 'custom' && !computeAnnouncementExpiresAt()) {
      addNotification("Veuillez choisir une date/heure valide pour le compte à rebours.", "error");
      return;
    }

    const expiresAt = computeAnnouncementExpiresAt();
    const deliverySummary = [
      showBanner ? 'bannière globale en direct' : null,
      postToServers ? 'salon principal de tous les serveurs' : null,
    ]
      .filter(Boolean)
      .join(' + ');

    setConfirmDialog({
      title: 'Envoyer une annonce globale',
      description: `Diffuser cette annonce (${announcementSeverity.toUpperCase()}) via : ${deliverySummary} ?`,
      confirmText: 'Diffuser',
      onConfirm: async () => {
        try {
          const { session, baseUrl } = await getFreshSessionAndBaseUrl();
          if (!session) return;

          const res = await fetch(`${baseUrl}/api/admin/announce`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${session.access_token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              message: announcement.trim(),
              severity: announcementSeverity,
              expiresAt,
              showBanner,
              postToServers,
            })
          });

          if (!res.ok) throw new Error(await res.text());
          const data = await res.json();
          if (showBanner && data.announcement) {
            setGlobalAnnouncement(data.announcement);
          }

          addNotification(
            postToServers
              ? `Annonce diffusée (${data.serversReached} serveur(s) atteint(s)) !`
              : "Bannière globale activée en direct !",
            "success"
          );
          setAnnouncement('');
        } catch (err: any) {
          addNotification("Failed to send announcement: " + err.message, "error");
        }
      }
    });
  };

  const handleClearGlobalBanner = async () => {
    try {
      const { session, baseUrl } = await getFreshSessionAndBaseUrl();
      if (!session) return;

      const res = await fetch(`${baseUrl}/api/admin/announce`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${session.access_token}`
        }
      });
      if (!res.ok) throw new Error(await res.text());
      setGlobalAnnouncement(null);
      addNotification("Bannière globale retirée.", "success");
    } catch (err: any) {
      addNotification("Erreur lors du retrait de la bannière : " + err.message, "error");
    }
  };

  const handleImpersonate = (u: any) => {
    setConfirmDialog({
      title: 'Impersonate User',
      description: `Are you sure you want to impersonate ${u.username}? You will see the app as them temporarily.`,
      confirmText: 'Impersonate',
      onConfirm: () => {
        const mockUser = {
          id: u.id,
          email: u.email,
          user_metadata: { username: u.username, avatar_url: u.avatar_url },
          app_metadata: {},
          aud: 'authenticated',
          created_at: u.created_at || new Date().toISOString(),
          role: 'authenticated',
          updated_at: u.updated_at || new Date().toISOString()
        };
        startImpersonation(mockUser as any, u);
        addNotification(`Started impersonating ${u.username}`, "success");
        onClose();
      }
    });
  };

  const handleUserEdit = (u: any) => {
    setEditUserTarget({
      user: u,
      username: u.username || '',
      resetAvatar: false
    });
  };

  const submitUserEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editUserTarget) return;
    const { user: u, username, resetAvatar } = editUserTarget;
    const trimmedUsername = username.trim();
    if (!trimmedUsername && !resetAvatar) {
      addNotification("Please enter a username or select avatar reset.", "error");
      return;
    }

    try {
      const { session, baseUrl } = await getFreshSessionAndBaseUrl();
      if (!session) return;
      const res = await fetch(`${baseUrl}/api/admin/user/${u.id}`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${session.access_token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          username: trimmedUsername && trimmedUsername !== u.username ? trimmedUsername : undefined,
          resetAvatar
        })
      });
      if (!res.ok) throw new Error(await res.text());
      addNotification("User profile updated", "success");
      setEditUserTarget(null);
      loadData();
    } catch (err: any) {
      addNotification("Failed to edit user: " + err.message, "error");
    }
  };

  const handleResetPassword = (u: any) => {
    setResetPwdTarget(u);
  };

  const executeResetPassword = async (newPassword: string) => {
    if (!resetPwdTarget) return;
    if (newPassword.trim().length < 6) {
      addNotification("Password must be at least 6 characters long.", "error");
      return;
    }

    try {
      const { session, baseUrl } = await getFreshSessionAndBaseUrl();
      if (!session) return;
      const res = await fetch(`${baseUrl}/api/admin/reset-password`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.access_token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          userId: resetPwdTarget.id,
          newPassword: newPassword.trim()
        })
      });
      if (!res.ok) throw new Error(await res.text());
      addNotification(`Password for ${resetPwdTarget.username} has been successfully reset.`, "success");
    } catch (e: any) {
      addNotification("Failed to reset password: " + e.message, "error");
    }
  };

  const handleServerEdit = (s: any) => {
    setEditServerTarget({
      server: s,
      name: s.name || '',
      ownerId: s.owner_id || ''
    });
  };

  const submitServerEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editServerTarget) return;
    const { server: s, name, ownerId } = editServerTarget;
    const trimmedName = name.trim();
    const trimmedOwnerId = ownerId.trim();
    if (!trimmedName && !trimmedOwnerId) return;

    try {
      const { session, baseUrl } = await getFreshSessionAndBaseUrl();
      if (!session) return;
      const res = await fetch(`${baseUrl}/api/admin/server/${s.id}`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${session.access_token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          name: trimmedName && trimmedName !== s.name ? trimmedName : undefined,
          owner_id: trimmedOwnerId && trimmedOwnerId !== s.owner_id ? trimmedOwnerId : undefined
        })
      });
      if (!res.ok) throw new Error(await res.text());
      addNotification("Server updated", "success");
      setEditServerTarget(null);
      loadData();
    } catch (err: any) {
      addNotification("Failed to edit server: " + err.message, "error");
    }
  };

  const handleMessageSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!messageSearch.trim()) return;

    setLoading(true);
    try {
      const { session, baseUrl } = await getFreshSessionAndBaseUrl();
      if (!session) return;
      const res = await fetch(`${baseUrl}/api/admin/messages/search?q=${encodeURIComponent(messageSearch)}`, {
        headers: { 'Authorization': `Bearer ${session.access_token}` },
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      setMessages(data || []);
    } catch (e: any) {
      addNotification("Message search failed: " + e.message, "error");
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteMessage = (msgId: string) => {
    setConfirmDialog({
      title: 'Delete Message',
      description: 'Are you sure you want to forcibly delete this message?',
      confirmText: 'Delete',
      danger: true,
      onConfirm: async () => {
        try {
          const { session, baseUrl } = await getFreshSessionAndBaseUrl();
          if (!session) return;
          const res = await fetch(`${baseUrl}/api/admin/messages/${msgId}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${session.access_token}` },
          });
          if (!res.ok) throw new Error(await res.text());
          addNotification("Message deleted successfully", "success");
          setMessages(prev => prev.filter(m => m.id !== msgId));
        } catch (e: any) {
          addNotification("Failed to delete message: " + e.message, "error");
        }
      }
    });
  };

  const handleReportStatus = async (reportId: string, status: string) => {
    try {
      const { session, baseUrl } = await getFreshSessionAndBaseUrl();
      if (!session) return;
      const res = await fetch(`${baseUrl}/api/admin/reports/${reportId}`, {
        method: 'PUT',
        headers: { 
          'Authorization': `Bearer ${session.access_token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ status })
      });
      if (!res.ok) throw new Error(await res.text());
      addNotification(`Report marked as ${status}`, "success");
      setReports(reports.map(r => r.id === reportId ? { ...r, details: JSON.stringify({ ...JSON.parse(r.details || '{}'), status }) } : r));
    } catch (e: any) {
      addNotification("Failed to update report: " + e.message, "error");
    }
  };

  const toggleUserCreationRights = async (userId: string, current: boolean) => {
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ can_create_servers: !current })
        .eq('id', userId);
      if (error) throw error;
      
      setUsers(users.map(u => u.id === userId ? { ...u, can_create_servers: !current } : u));
      addNotification("User rights updated", "success");
    } catch (err: any) {
      addNotification("Update failed: " + err.message, "error");
    }
  };

  const handleBulkBan = (ban: boolean) => {
    if (selectedUserIds.size === 0) return;
    setConfirmDialog({
      title: ban ? 'Ban Users' : 'Unban Users',
      description: `Are you sure you want to ${ban ? 'ban' : 'unban'} ${selectedUserIds.size} user(s)?`,
      confirmText: ban ? 'Ban' : 'Unban',
      danger: ban,
      onConfirm: async () => {
        try {
          const { session, baseUrl } = await getFreshSessionAndBaseUrl();
          if (!session) return;

          const res = await fetch(`${baseUrl}/api/admin/ban`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${session.access_token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ userIds: Array.from(selectedUserIds), ban })
          });

          if (!res.ok) throw new Error(await res.text());

          addNotification(`Users ${ban ? 'banned' : 'unbanned'} successfully`, "success");
          loadData();
        } catch (err: any) {
          addNotification("Failed to update ban status: " + err.message, "error");
        }
      }
    });
  };

  const handleSingleBan = (userId: string, ban: boolean) => {
    setConfirmDialog({
      title: ban ? 'Ban User' : 'Unban User',
      description: `Are you sure you want to ${ban ? 'ban' : 'unban'} this user?`,
      confirmText: ban ? 'Ban' : 'Unban',
      danger: ban,
      onConfirm: async () => {
        try {
          const { session, baseUrl } = await getFreshSessionAndBaseUrl();
          if (!session) return;

          const res = await fetch(`${baseUrl}/api/admin/ban`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${session.access_token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ userIds: [userId], ban })
          });

          if (!res.ok) throw new Error(await res.text());

          addNotification(`User ${ban ? 'banned' : 'unbanned'} successfully`, "success");
          loadData();
        } catch (err: any) {
          addNotification("Failed to update ban status: " + err.message, "error");
        }
      }
    });
  };

  const toggleUserSelection = (userId: string) => {
    const next = new Set(selectedUserIds);
    if (next.has(userId)) next.delete(userId);
    else next.add(userId);
    setSelectedUserIds(next);
  };

  const toggleAllUsers = () => {
    const selectableUsers = filteredUsers.filter(u => !u.is_super_admin);
    if (selectedUserIds.size === selectableUsers.length && selectableUsers.length > 0) {
      setSelectedUserIds(new Set());
    } else {
      setSelectedUserIds(new Set(selectableUsers.map(u => u.id)));
    }
  };

  const deleteServer = (serverId: string) => {
    setConfirmDialog({
      title: 'Delete Server',
      description: 'Are you sure you want to delete this server as a Super Admin?',
      confirmText: 'Delete Server',
      danger: true,
      onConfirm: async () => {
        try {
          const { error } = await supabase
            .from('servers')
            .delete()
            .eq('id', serverId);
          if (error) throw error;

          setServers(prev => prev.filter(s => s.id !== serverId));
          addNotification("Server deleted successfully", "success");
        } catch (err: any) {
          addNotification("Failed to delete server: " + err.message, "error");
        }
      }
    });
  };

  const joinServer = async (serverId: string) => {
    if (!currentUser) return;
    try {
      const { error } = await supabase
        .from('server_members')
        .insert({ server_id: serverId, user_id: currentUser.id, roles: [] });
      
      if (error && error.code !== '23505') throw error;
      
      setSelectedServerId(serverId);
      addNotification("Joined server automatically", "success");
      onClose();
    } catch (err: any) {
      addNotification("Failed to join server: " + err.message, "error");
    }
  };

  const copyInvite = async (serverId: string) => {
    if (!currentUser) return;
    try {
      const { data: invites } = await supabase
        .from('invites')
        .select('code')
        .eq('server_id', serverId)
        .order('created_at', { ascending: false })
        .limit(1);

      let inviteCode = '';
      if (invites && invites.length > 0) {
        inviteCode = invites[0].code;
      } else {
        inviteCode = Math.random().toString(36).substring(2, 8);
        await supabase.from('invites').insert({
          server_id: serverId,
          creator_id: currentUser.id,
          code: inviteCode,
          uses: 0,
          max_uses: 0
        });
      }

      const inviteUrl = buildInviteUrl(inviteCode);
      await copyToClipboard(inviteUrl);
      addNotification("Lien d'invitation copié dans le presse-papier !", "success");
    } catch (err: any) {
      addNotification("Impossible de copier le lien d'invitation: " + err.message, "error");
    }
  };

  if (!isOpen) return null;
  if (!currentUserProfile?.is_super_admin) return null;

  const filteredUsers = users.filter(u => 
    u.username?.toLowerCase().includes(search.toLowerCase()) || 
    u.email?.toLowerCase().includes(search.toLowerCase()) || 
    u.id.includes(search)
  );
  const filteredServers = servers.filter(s => s.name?.toLowerCase().includes(search.toLowerCase()) || s.id.includes(search));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80">
      <div className="bg-zinc-800 w-full max-w-4xl h-full md:h-[80vh] rounded-none md:rounded-lg shadow-2xl flex flex-col md:flex-row overflow-hidden border border-zinc-700/50">
        
        {/* Sidebar Compact */}
        <div className="w-full md:w-52 bg-zinc-900/60 flex md:flex-col p-3 border-b md:border-b-0 md:border-r border-zinc-700/50 shrink-0 gap-1.5 overflow-x-auto">
          <div className="hidden md:flex items-center gap-2 mb-3 px-2 text-indigo-400">
            <Shield className="w-4 h-4" />
            <span className="font-bold uppercase tracking-wider text-xs">{t('superAdmin.title', 'Super Admin')}</span>
          </div>
          
          <button
            onClick={() => setActiveTab('users')}
            className={clsx(
              "flex items-center gap-2.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
              activeTab === 'users' ? "bg-zinc-700/50 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-300"
            )}
          >
            <UsersIcon className="w-3.5 h-3.5" />
            <span>{t('superAdmin.usersMgmt', 'Users Mgmt')}</span>
          </button>
          
          <button
            onClick={() => setActiveTab('servers')}
            className={clsx(
              "flex items-center gap-2.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
              activeTab === 'servers' ? "bg-zinc-700/50 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-300"
            )}
          >
            <Server className="w-3.5 h-3.5" />
            <span>{t('superAdmin.serversMgmt', 'Servers Mgmt')}</span>
          </button>

          <button
            onClick={() => setActiveTab('dashboard')}
            className={clsx(
              "flex items-center gap-2.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
              activeTab === 'dashboard' ? "bg-zinc-700/50 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-300"
            )}
          >
            <BarChart2 className="w-3.5 h-3.5" />
            <span>{t('superAdmin.dashboard', 'Dashboard')}</span>
          </button>

          <button
            onClick={() => setActiveTab('storage')}
            className={clsx(
              "flex items-center gap-2.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
              activeTab === 'storage' ? "bg-zinc-700/50 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-300"
            )}
          >
            <Database className="w-3.5 h-3.5" />
            <span>{t('superAdmin.storageMgmt', 'Stockage')}</span>
          </button>

          <button
            onClick={() => setActiveTab('messages')}
            className={clsx(
              "flex items-center gap-2.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
              activeTab === 'messages' ? "bg-zinc-700/50 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-300"
            )}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>{t('superAdmin.globalMod', 'Modération')}</span>
          </button>

          <button
            onClick={() => setActiveTab('audit')}
            className={clsx(
              "flex items-center gap-2.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
              activeTab === 'audit' ? "bg-zinc-700/50 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-300"
            )}
          >
            <History className="w-3.5 h-3.5" />
            <span>{t('superAdmin.auditLogs', 'Audit Logs')}</span>
          </button>
          
          <button
            onClick={() => setActiveTab('reports')}
            className={clsx(
              "flex items-center gap-2.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
              activeTab === 'reports' ? "bg-zinc-700/50 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-300"
            )}
          >
            <Flag className="w-3.5 h-3.5" />
            <span>{t('reports.menuTitle', 'Signalements')}</span>
          </button>
        </div>

        {/* Content Compact */}
        <div className="flex-1 flex flex-col bg-zinc-800 relative min-h-0 min-w-0">
          <div className="absolute top-3 right-3 z-10 flex items-center gap-2">
            <button onClick={onClose} className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700 rounded-full transition-colors">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-4 md:p-6 flex-1 overflow-hidden flex flex-col min-w-0">
            <h2 className="text-base font-bold text-zinc-100 mb-4">
              {activeTab === 'users' ? t('superAdmin.userManagement', 'User Management') : 
               activeTab === 'servers' ? t('superAdmin.serverManagement', 'Server Management') : 
               activeTab === 'dashboard' ? t('superAdmin.dashboard', 'Dashboard') :
               activeTab === 'storage' ? t('superAdmin.storageManagement', 'Gestion du Stockage & Fichiers') :
               activeTab === 'audit' ? t('superAdmin.auditLogs', 'Audit Logs') : 
               activeTab === 'reports' ? t('reports.headerTitle', 'Signalements Utilisateurs') : t('superAdmin.globalMessagesSearch', 'Global Messages Search')}
            </h2>

            {activeTab !== 'dashboard' && activeTab !== 'audit' && activeTab !== 'messages' && activeTab !== 'reports' && activeTab !== 'storage' && (
              <div className="flex flex-col sm:flex-row gap-3 mb-4">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-400" />
                  <input
                    type="text"
                    placeholder="Search..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full bg-zinc-900 border border-zinc-700 rounded-md py-1.5 pl-9 pr-3 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                {activeTab === 'users' && selectedUserIds.size > 0 && (
                  <div className="flex gap-2">
                    <button 
                      onClick={() => handleBulkBan(true)}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-red-500/20 text-red-400 hover:bg-red-500 hover:text-white transition-colors rounded-md text-xs font-medium"
                    >
                      <Ban className="w-3.5 h-3.5" />
                      Ban Selected
                    </button>
                    <button 
                      onClick={() => handleBulkBan(false)}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500 hover:text-white transition-colors rounded-md text-xs font-medium"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Unban Selected
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="flex-1 overflow-y-auto pr-1 custom-scrollbar min-w-0">
              {loading ? (
                <div className="flex justify-center items-center h-40">
                  <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-indigo-500" />
                </div>
              ) : activeTab === 'dashboard' ? (
                <div className="space-y-4">
                  {/* Stats Grid Compact */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="bg-zinc-900/50 border border-zinc-700/50 p-4 rounded-lg flex flex-col gap-1">
                      <div className="text-zinc-400 text-xs font-medium uppercase tracking-wider">Messages Today</div>
                      <div className="text-2xl font-bold text-white">{stats?.messagesToday ?? '-'}</div>
                    </div>
                    <div className="bg-zinc-900/50 border border-zinc-700/50 p-4 rounded-lg flex flex-col gap-1">
                      <div className="text-zinc-400 text-xs font-medium uppercase tracking-wider">New Accounts Today</div>
                      <div className="text-2xl font-bold text-white">{stats?.accountsToday ?? '-'}</div>
                    </div>
                    <div className="bg-zinc-900/50 border border-zinc-700/50 p-4 rounded-lg flex flex-col gap-1">
                      <div className="text-zinc-400 text-xs font-medium uppercase tracking-wider">Total Servers</div>
                      <div className="text-2xl font-bold text-white">{stats?.totalServers ?? '-'}</div>
                    </div>
                  </div>

                  {chartData.length > 0 && (
                    <div className="bg-zinc-900/50 border border-zinc-700/50 p-4 rounded-lg">
                      <h3 className="text-xs font-bold text-zinc-200 uppercase tracking-wider mb-4 flex items-center gap-2">
                        <BarChart2 className="w-4 h-4 text-indigo-400" />
                        Activity Overview (14 Days)
                      </h3>
                      <div className="h-56">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={chartData} margin={{ top: 5, right: 15, bottom: 5, left: -20 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#3f3f46" />
                            <XAxis dataKey="date" stroke="#a1a1aa" fontSize={11} tickMargin={8} />
                            <YAxis stroke="#a1a1aa" fontSize={11} />
                            <RechartsTooltip 
                              contentStyle={{ backgroundColor: '#18181b', borderColor: '#3f3f46', color: '#f4f4f5', fontSize: 12 }}
                              itemStyle={{ color: '#818cf8' }}
                            />
                            <Line type="monotone" dataKey="messages" name="Messages" stroke="#818cf8" strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                            <Line type="monotone" dataKey="users" name="New Users" stroke="#34d399" strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {/* Global Announcement Section Compact */}
                  <div className="bg-zinc-900/50 border border-zinc-700/50 p-4 rounded-lg flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-indigo-400">
                        <Bell className="w-4 h-4" />
                        <h3 className="text-xs font-bold text-zinc-200 uppercase tracking-wider">Annonce Globale</h3>
                      </div>
                      <div className="flex items-center gap-1">
                        {([
                          { key: 'info', label: 'Info', Icon: Info, active: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40' },
                          { key: 'warning', label: 'Avertissement', Icon: AlertTriangle, active: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
                          { key: 'urgent', label: 'Urgent', Icon: AlertOctagon, active: 'bg-red-500/20 text-red-300 border-red-500/40' },
                        ] as const).map(({ key, label, Icon, active }) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setAnnouncementSeverity(key)}
                            className={clsx(
                              "px-2 py-1 rounded border text-[11px] font-medium flex items-center gap-1 transition-colors",
                              announcementSeverity === key
                                ? active
                                : "bg-zinc-950/60 border-zinc-800 text-zinc-400 hover:text-zinc-200"
                            )}
                          >
                            <Icon className="w-3 h-3" />
                            <span>{label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {globalAnnouncement && (
                      <div className="bg-zinc-950 border border-zinc-700/70 rounded-md p-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                            <span className={clsx(
                              "px-1.5 py-0.5 rounded",
                              globalAnnouncement.severity === 'urgent' ? 'bg-red-500/20 text-red-300' :
                              globalAnnouncement.severity === 'warning' ? 'bg-amber-500/20 text-amber-300' :
                              'bg-indigo-500/20 text-indigo-300'
                            )}>
                              Bannière active • {globalAnnouncement.severity}
                            </span>
                            {globalAnnouncement.expiresAt && (
                              <span className="text-zinc-500">
                                Échéance : {new Date(globalAnnouncement.expiresAt).toLocaleString()}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-zinc-200 mt-1 break-words">{globalAnnouncement.message}</div>
                        </div>
                        <button
                          type="button"
                          onClick={handleClearGlobalBanner}
                          className="px-2.5 py-1 bg-red-500/15 hover:bg-red-500 text-red-300 hover:text-white rounded text-[11px] font-medium shrink-0 transition-colors flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Retirer la bannière</span>
                        </button>
                      </div>
                    )}

                    <textarea
                      value={announcement}
                      onChange={e => setAnnouncement(e.target.value)}
                      placeholder="Ex: Maintenance planifiée — le serveur doit être redémarré dans 24h..."
                      className="w-full bg-zinc-950 border border-zinc-700 rounded-md p-2.5 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500 min-h-[72px] resize-y"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-zinc-400 flex items-center gap-1 mr-1">
                          <Clock className="w-3 h-3" />
                          Compte à rebours :
                        </span>
                        {([
                          { key: 'none', label: 'Aucun' },
                          { key: '15m', label: '15 min' },
                          { key: '1h', label: '1h' },
                          { key: '6h', label: '6h' },
                          { key: '24h', label: '24h' },
                          { key: 'custom', label: 'Date précise' },
                        ] as const).map(({ key, label }) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setCountdownPreset(key)}
                            className={clsx(
                              "px-2 py-0.5 rounded text-[11px] font-medium border transition-colors",
                              countdownPreset === key
                                ? "bg-indigo-600/30 border-indigo-500/50 text-indigo-200"
                                : "bg-zinc-950/60 border-zinc-800 text-zinc-400 hover:text-zinc-200"
                            )}
                          >
                            {label}
                          </button>
                        ))}
                        {countdownPreset === 'custom' && (
                          <input
                            type="datetime-local"
                            value={customExpiresAt}
                            onChange={(e) => setCustomExpiresAt(e.target.value)}
                            className="bg-zinc-950 border border-zinc-700 rounded px-2 py-0.5 text-[11px] text-zinc-100 focus:outline-none focus:border-indigo-500"
                          />
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-zinc-800">
                      <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-300">
                        <label className="flex items-center gap-1.5 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={showBanner}
                            onChange={(e) => setShowBanner(e.target.checked)}
                            className="w-3.5 h-3.5 rounded border-zinc-600 bg-zinc-950 accent-indigo-500"
                          />
                          <span>Bannière globale en direct</span>
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={postToServers}
                            onChange={(e) => setPostToServers(e.target.checked)}
                            className="w-3.5 h-3.5 rounded border-zinc-600 bg-zinc-950 accent-indigo-500"
                          />
                          <span>Message dans tous les serveurs</span>
                        </label>
                      </div>

                      <button
                        onClick={handleGlobalAnnounce}
                        disabled={!announcement.trim() || (!showBanner && !postToServers)}
                        className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-medium rounded transition-colors flex items-center gap-1.5"
                      >
                        <Bell className="w-3.5 h-3.5" />
                        <span>Diffuser l'annonce</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : activeTab === 'storage' ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="bg-zinc-900/50 border border-zinc-700/50 p-4 rounded-lg flex flex-col gap-1">
                      <div className="text-zinc-400 text-xs font-medium uppercase tracking-wider">Espace Total Utilisé</div>
                      <div className="text-2xl font-bold text-white">{formatBytes(storageStats?.totalSize || 0)}</div>
                    </div>
                    <div className="bg-zinc-900/50 border border-zinc-700/50 p-4 rounded-lg flex flex-col gap-1">
                      <div className="text-zinc-400 text-xs font-medium uppercase tracking-wider">Fichiers Totaux</div>
                      <div className="text-2xl font-bold text-white">{(storageStats?.totalFiles || 0).toLocaleString()}</div>
                    </div>
                  </div>

                  <div className="bg-zinc-900/50 border border-zinc-700/50 p-4 rounded-lg space-y-3">
                    <h3 className="text-xs font-bold text-zinc-200 uppercase tracking-wider flex items-center gap-2">
                      <Database className="w-4 h-4 text-indigo-400" />
                      Détails par Bucket Storage
                    </h3>
                    <div className="space-y-2.5">
                      {storageStats?.stats && Object.entries(storageStats.stats).map(([bucketName, data]: [string, any]) => {
                        const pct = storageStats.totalSize > 0 ? (data.size / storageStats.totalSize) * 100 : 0;
                        return (
                          <div key={bucketName} className="bg-zinc-950/60 border border-zinc-800 p-3 rounded-md space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold text-zinc-200 capitalize">{bucketName.replace('-', ' ')}</span>
                              <span className="text-zinc-400">{formatBytes(data.size)} ({data.count} fichiers)</span>
                            </div>
                            <div className="w-full bg-zinc-800 h-1.5 rounded-full overflow-hidden">
                              <div className="bg-indigo-500 h-full rounded-full transition-all" style={{ width: `${Math.max(pct, 2)}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : activeTab === 'users' ? (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-3 px-3 py-1.5 text-[11px] font-semibold text-zinc-500 uppercase">
                    <input 
                      type="checkbox" 
                      onChange={toggleAllUsers}
                      checked={filteredUsers.length > 0 && selectedUserIds.size === filteredUsers.filter(u => !u.is_super_admin).length}
                      className="rounded border-zinc-600 cursor-pointer w-3.5 h-3.5"
                    />
                    <div className="flex-1">User Info</div>
                    <div className="w-28 text-center">Status</div>
                    <div className="w-48 text-right">Actions</div>
                  </div>
                  {filteredUsers.map(u => (
                    <div key={u.id} className={clsx(
                      "bg-zinc-900/50 border border-zinc-700/50 px-3 py-2.5 rounded-lg flex items-center justify-between group gap-3 transition-colors",
                      selectedUserIds.has(u.id) && "border-indigo-500/50 bg-indigo-500/10"
                    )}>
                      <input 
                        type="checkbox"
                        checked={selectedUserIds.has(u.id)}
                        onChange={() => toggleUserSelection(u.id)}
                        disabled={u.is_super_admin}
                        className="rounded border-zinc-600 bg-zinc-800 shrink-0 cursor-pointer disabled:opacity-50 w-3.5 h-3.5"
                      />
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <img src={u.avatar_url || 'https://via.placeholder.com/32'} alt="" className="w-8 h-8 rounded-full bg-zinc-800 shrink-0 object-cover" />
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-xs text-zinc-100 flex items-center gap-1.5 truncate">
                            <span className={clsx("truncate", u.is_banned && "text-zinc-500 line-through")}>{u.username}</span>
                            {u.is_super_admin && <span title="Super Admin" className="shrink-0"><Shield className="w-3 h-3 text-rose-500" /></span>}
                          </div>
                          <div className="text-[11px] text-zinc-500 font-mono truncate">
                            {u.email && <span className="truncate">{u.email}</span>}
                          </div>
                        </div>
                      </div>
                      
                      <div className="w-28 shrink-0 flex justify-center">
                        {u.is_banned ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-red-400/10 text-red-400 border border-red-400/20">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-400"></span> Banned
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-emerald-400/10 text-emerald-400 border border-emerald-400/20">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span> Active
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-end w-48 shrink-0 gap-1.5">
                        <button
                          onClick={() => handleUserEdit(u)}
                          disabled={u.is_super_admin}
                          title="Edit User Profile"
                          className={clsx(
                            "p-1 rounded transition-colors block",
                            "bg-blue-500/10 text-blue-400 hover:bg-blue-500 hover:text-white",
                            u.is_super_admin && "opacity-50 cursor-not-allowed hidden"
                          )}
                        >
                          <Edit className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleResetPassword(u)}
                          disabled={u.is_super_admin || !u.is_local_user}
                          title={u.is_local_user ? "Reset Password" : "Password reset only available for local accounts"}
                          className={clsx(
                            "p-1 rounded transition-colors block",
                            u.is_local_user 
                              ? "bg-purple-500/10 text-purple-400 hover:bg-purple-500 hover:text-white"
                              : "bg-zinc-800 text-zinc-600 cursor-not-allowed",
                            u.is_super_admin && "opacity-50 cursor-not-allowed hidden"
                          )}
                        >
                          <Key className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleImpersonate(u)}
                          disabled={u.is_super_admin}
                          title="Impersonate User"
                          className={clsx(
                            "p-1 rounded transition-colors block",
                            "bg-amber-500/10 text-amber-400 hover:bg-amber-500 hover:text-white",
                            u.is_super_admin && "opacity-50 cursor-not-allowed hidden"
                          )}
                        >
                          <Ghost className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleSingleBan(u.id, !u.is_banned)}
                          disabled={u.is_super_admin}
                          title={u.is_banned ? "Unban User" : "Ban User"}
                          className={clsx(
                            "p-1 rounded transition-colors block",
                            u.is_banned 
                              ? "bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500 hover:text-white" 
                               : "bg-red-500/10 text-red-400 hover:bg-red-500 hover:text-white",
                            u.is_super_admin && "opacity-50 cursor-not-allowed hidden"
                          )}
                        >
                          {u.is_banned ? <Check className="w-3.5 h-3.5" /> : <Ban className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          onClick={() => toggleUserCreationRights(u.id, !!u.can_create_servers)}
                          disabled={u.is_super_admin}
                          title={u.can_create_servers ? "Revoke server creation rights" : "Grant server creation rights"}
                          className={clsx(
                            "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors",
                            u.can_create_servers ? "bg-emerald-500" : "bg-zinc-600",
                            u.is_super_admin && "opacity-50 cursor-not-allowed hidden"
                          )}
                        >
                          <span className={clsx("inline-block h-2.5 w-2.5 transform rounded-full bg-white transition-transform", u.can_create_servers ? "translate-x-3.5" : "translate-x-0.5")} />
                        </button>
                      </div>
                    </div>
                  ))}
                  {filteredUsers.length === 0 && (
                    <div className="text-center p-6 text-zinc-500 text-xs">No users found.</div>
                  )}
                </div>
              ) : activeTab === 'messages' ? (
                <div className="space-y-3">
                  <form onSubmit={handleMessageSearch} className="flex gap-2">
                    <input
                      type="text"
                      placeholder="Search messages across all servers (Hit enter)..."
                      className="flex-1 bg-zinc-900 border border-zinc-700 rounded-md px-3 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                      value={messageSearch}
                      onChange={(e) => setMessageSearch(e.target.value)}
                    />
                    <button type="submit" className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-xs font-medium flex items-center justify-center">
                      <Search className="w-3.5 h-3.5" />
                    </button>
                  </form>
                  <div className="space-y-2 mt-2">
                    {messages.map(m => (
                      <div key={m.id} className="bg-zinc-900/50 border border-zinc-700/50 p-3 rounded-lg flex flex-col group gap-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-zinc-400">
                            <strong className="text-zinc-200">{m.profiles?.username || 'Unknown'}</strong> 
                            &nbsp;in {m.channels?.servers?.name} #{m.channels?.name}
                          </span>
                          <span className="text-zinc-600">{new Date(m.created_at).toLocaleString()}</span>
                        </div>
                        <div className="text-xs text-zinc-100">
                          {m.content}
                        </div>
                        <div className="flex justify-end mt-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button onClick={() => handleDeleteMessage(m.id)} className="text-[11px] flex items-center gap-1 text-red-400 hover:text-red-300 bg-red-500/10 hover:bg-red-500/20 px-2 py-0.5 rounded">
                            <Trash2 className="w-3 h-3" /> Delete
                          </button>
                        </div>
                      </div>
                    ))}
                    {messages.length === 0 && !loading && (
                      <div className="text-center text-zinc-500 py-6 text-xs">No messages found. Try searching.</div>
                    )}
                  </div>
                </div>
              ) : activeTab === 'audit' ? (
                <div className="space-y-2">
                  {auditLogs.map((log, i) => (
                    <div key={i} className="bg-zinc-900/50 border border-zinc-700/50 p-3 rounded-lg flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-zinc-800 flex items-center justify-center shrink-0">
                        {log.type === 'user_joined' ? <UsersIcon className="w-4 h-4 text-indigo-400" /> : <Server className="w-4 h-4 text-emerald-400" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-xs text-zinc-100 truncate">{log.title}</div>
                        <div className="text-[11px] text-zinc-500">{new Date(log.date).toLocaleString()} • ID: {log.details}</div>
                      </div>
                    </div>
                  ))}
                  {auditLogs.length === 0 && !loading && (
                    <div className="text-center text-zinc-500 py-6 text-xs">No events found.</div>
                  )}
                </div>
              ) : activeTab === 'reports' ? (
                <div className="space-y-3">
                  <div className="flex items-center gap-3 px-3 py-1.5 text-[11px] font-semibold text-zinc-500 uppercase">
                    <div className="flex-1">Report Details</div>
                    <div className="w-28 text-center">Status</div>
                    <div className="w-40 text-right">Actions</div>
                  </div>
                  {reports.map((r) => {
                    let details: any = {};
                    try { details = JSON.parse(r.details || '{}') } catch(e){}
                    return (
                      <div key={r.id} className="bg-zinc-900/50 border border-zinc-700/50 p-3 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold text-zinc-200 text-xs mb-1">
                            Reported by: <span className="text-indigo-400">{r.profiles?.username}</span>
                            <span className="text-zinc-500 font-normal ml-2 text-[11px]">{new Date(r.created_at).toLocaleString()}</span>
                          </div>
                          <div className="text-xs text-zinc-300 bg-zinc-950 p-2.5 rounded-md mb-1.5 border border-zinc-800">
                            <strong>Reason:</strong> {details.reason}
                          </div>
                          {details.content && (
                            <div className="text-[11px] text-zinc-400 border-l-2 border-zinc-700 pl-2.5 italic">
                              Message ({details.authorName}): "{details.content}"
                            </div>
                          )}
                        </div>
                        
                        <div className="w-28 flex justify-center shrink-0">
                          <span className={clsx(
                            "px-2 py-0.5 rounded text-[10px] font-medium uppercase tracking-wide",
                            details.status === 'resolved' ? "bg-emerald-500/10 text-emerald-400" :
                            details.status === 'dismissed' ? "bg-zinc-500/10 text-zinc-400" :
                            "bg-amber-500/10 text-amber-400"
                          )}>
                            {details.status || 'pending'}
                          </span>
                        </div>

                        <div className="w-40 flex justify-end gap-1.5 shrink-0">
                          {(!details.status || details.status === 'pending') && (
                            <>
                              <button
                                onClick={() => handleReportStatus(r.id, 'resolved')}
                                className="px-2.5 py-1 bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500 hover:text-white transition-colors rounded text-xs font-medium flex items-center gap-1"
                              >
                                <Check className="w-3.5 h-3.5" /> Resolve
                              </button>
                              <button
                                onClick={() => handleReportStatus(r.id, 'dismissed')}
                                className="px-2.5 py-1 bg-zinc-700/50 text-zinc-300 hover:bg-zinc-600 hover:text-white transition-colors rounded text-xs font-medium flex items-center gap-1"
                              >
                                <X className="w-3.5 h-3.5" /> Dismiss
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  {reports.length === 0 && !loading && (
                    <div className="text-center text-zinc-500 py-6 text-xs">No reports found.</div>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {filteredServers.map(s => (
                    <div key={s.id} className="bg-zinc-900/50 border border-zinc-700/50 px-3 py-2.5 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between group gap-3">
                      <div className="flex items-center gap-3 flex-1 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-zinc-800 flex items-center justify-center shrink-0 overflow-hidden">
                          {s.icon_url ? <img src={s.icon_url} alt="" className="w-full h-full object-cover" /> : <Server className="w-4 h-4 text-zinc-500" />}
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-xs text-zinc-100 truncate">{s.name}</div>
                          <div className="text-[11px] text-zinc-500 truncate mt-0.5">Owner: {s.profiles?.username || s.owner_id} • ID: {s.id}</div>
                        </div>
                      </div>
                      
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => handleServerEdit(s)}
                          className="flex items-center gap-1 px-2.5 py-1 bg-zinc-700/50 text-zinc-300 hover:bg-zinc-600 hover:text-white rounded transition-colors text-xs font-medium"
                          title="Edit Server"
                        >
                          <Edit className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => copyInvite(s.id)}
                          className="flex items-center gap-1 px-2.5 py-1 bg-zinc-700/50 text-zinc-300 hover:bg-zinc-600 hover:text-white rounded transition-colors text-xs font-medium"
                          title="Copy Invite Code"
                        >
                          <Link2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => joinServer(s.id)}
                          className="flex items-center gap-1 px-2.5 py-1 bg-indigo-500/10 text-indigo-400 hover:bg-indigo-500 hover:text-white rounded transition-colors text-xs font-medium"
                          title="Join Server automatically"
                        >
                          <LogIn className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">Join</span>
                        </button>
                        <button
                          onClick={() => deleteServer(s.id)}
                          className="p-1 bg-red-500/10 text-red-400 hover:bg-red-500 hover:text-white rounded transition-colors"
                          title="Delete Server globally"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                  {filteredServers.length === 0 && (
                    <div className="text-center p-6 text-zinc-500 text-xs">No servers found.</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <ConfirmModal
        isOpen={!!confirmDialog}
        onClose={() => setConfirmDialog(null)}
        onConfirm={() => {
          confirmDialog?.onConfirm();
        }}
        title={confirmDialog?.title || ''}
        description={confirmDialog?.description || ''}
        confirmText={confirmDialog?.confirmText}
        danger={confirmDialog?.danger}
      />

      <PromptModal
        isOpen={!!resetPwdTarget}
        onClose={() => setResetPwdTarget(null)}
        onSubmit={executeResetPassword}
        title="Reset Password"
        description={resetPwdTarget ? `Enter a new password for ${resetPwdTarget.username} (minimum 6 characters):` : ''}
        inputLabel="New Password"
        inputType="password"
        placeholder="••••••"
        submitText="Reset Password"
      />

      {editUserTarget && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[90] p-4">
          <div className="bg-zinc-800 rounded-xl w-full max-w-sm p-5 shadow-xl border border-zinc-700">
            <div className="flex justify-between items-center mb-3">
              <h2 className="text-base font-bold text-zinc-100">Edit User</h2>
              <button onClick={() => setEditUserTarget(null)} className="text-zinc-400 hover:text-zinc-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={submitUserEdit} className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-zinc-400 mb-1.5">
                  Username
                </label>
                <input
                  type="text"
                  value={editUserTarget.username}
                  onChange={(e) => setEditUserTarget({ ...editUserTarget, username: e.target.value })}
                  className="w-full bg-zinc-900 text-zinc-100 rounded-md px-3 py-1.5 outline-none border border-zinc-700 focus:border-indigo-500 text-xs"
                  autoFocus
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={editUserTarget.resetAvatar}
                  onChange={(e) => setEditUserTarget({ ...editUserTarget, resetAvatar: e.target.checked })}
                  className="w-3.5 h-3.5 rounded border-zinc-600 bg-zinc-900 accent-indigo-500"
                />
                <span>Reset user avatar</span>
              </label>
              <div className="flex justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setEditUserTarget(null)}
                  className="px-3 py-1.5 text-xs text-zinc-300 hover:underline"
                >
                  {t('common.cancel', 'Annuler')}
                </button>
                <button
                  type="submit"
                  className="px-3 py-1.5 bg-indigo-500 hover:bg-indigo-600 text-white rounded text-xs font-medium"
                >
                  {t('common.save', 'Enregistrer')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editServerTarget && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[90] p-4">
          <div className="bg-zinc-800 rounded-xl w-full max-w-sm p-5 shadow-xl border border-zinc-700">
            <div className="flex justify-between items-center mb-3">
              <h2 className="text-base font-bold text-zinc-100">Edit Server</h2>
              <button onClick={() => setEditServerTarget(null)} className="text-zinc-400 hover:text-zinc-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={submitServerEdit} className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-zinc-400 mb-1.5">
                  Server Name
                </label>
                <input
                  type="text"
                  value={editServerTarget.name}
                  onChange={(e) => setEditServerTarget({ ...editServerTarget, name: e.target.value })}
                  className="w-full bg-zinc-900 text-zinc-100 rounded-md px-3 py-1.5 outline-none border border-zinc-700 focus:border-indigo-500 text-xs"
                  autoFocus
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-zinc-400 mb-1.5">
                  Owner ID (UUID)
                </label>
                <input
                  type="text"
                  value={editServerTarget.ownerId}
                  onChange={(e) => setEditServerTarget({ ...editServerTarget, ownerId: e.target.value })}
                  className="w-full bg-zinc-900 text-zinc-100 rounded-md px-3 py-1.5 outline-none border border-zinc-700 focus:border-indigo-500 font-mono text-xs"
                />
              </div>
              <div className="flex justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setEditServerTarget(null)}
                  className="px-3 py-1.5 text-xs text-zinc-300 hover:underline"
                >
                  {t('common.cancel', 'Annuler')}
                </button>
                <button
                  type="submit"
                  className="px-3 py-1.5 bg-indigo-500 hover:bg-indigo-600 text-white rounded text-xs font-medium"
                >
                  {t('common.save', 'Enregistrer')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
