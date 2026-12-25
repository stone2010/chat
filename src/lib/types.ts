export interface UserProfile {
  id: string;
  username: string;
  bio: string;
  avatar_color: string;
}

export interface MessageItem {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  created_at: string;
  sender_name?: string;
  sender_color?: string;
}

export interface ConversationItem {
  id: string;
  type: 'group' | 'direct';
  name: string;
  avatarColor: string;
  peerId?: string;
  peerOnline?: boolean;
  memberCount?: number;
  lastMessage?: {
    content: string;
    sender_id: string;
    sender_name?: string;
    created_at: string;
  };
  unreadCount: number;
  lastReadAt: string;
  updatedAt: string;
}

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

export interface KeepAliveStatus {
  notificationsEnabled: boolean;
  batteryOptimizationIgnored: boolean;
  serviceRunning: boolean;
  keepAliveEnabled: boolean;
  manufacturer: string;
  brand: string;
  sdkInt: number;
  autostartSupported: boolean;
}
