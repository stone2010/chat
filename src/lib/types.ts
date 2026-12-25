export interface UserProfile {
  id: string;
  username: string;
  bio: string;
  avatar_color: string;
  avatar_url?: string | null;
  /** 当前登录用户给该联系人设置的备注（仅本人可见） */
  remark?: string | null;
}

export type MessageType = 'text' | 'image' | 'file';

export interface MessageReactionSummary {
  emoji: string;
  userIds: string[];
}

export interface ReplyPreview {
  id: string;
  sender_name?: string;
  content: string;
  msg_type?: MessageType;
  recalled?: boolean;
}

export interface MessageItem {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  created_at: string;
  msg_type?: MessageType;
  attachment_url?: string | null;
  attachment_name?: string | null;
  attachment_size?: number | null;
  reply_to_id?: string | null;
  recalled?: boolean;
  sender_name?: string;
  sender_username?: string;
  sender_color?: string;
  sender_avatar_url?: string | null;
  reply_to?: ReplyPreview | null;
  reactions?: MessageReactionSummary[];
}

export interface ConversationItem {
  id: string;
  type: 'group' | 'direct';
  name: string;
  /** 对方原始昵称（私聊有备注时 name 为备注名） */
  peerUsername?: string;
  avatarColor: string;
  avatarUrl?: string | null;
  peerId?: string;
  peerOnline?: boolean;
  memberCount?: number;
  ownerId?: string | null;
  announcement?: string;
  pinned?: boolean;
  muted?: boolean;
  clearedAt?: string | null;
  lastMessage?: {
    content: string;
    sender_id: string;
    sender_name?: string;
    created_at: string;
    recalled?: boolean;
    msg_type?: MessageType;
    attachment_name?: string | null;
  };
  unreadCount: number;
  lastReadAt: string;
  updatedAt: string;
}

export interface FriendRequestItem {
  id: string;
  requester_id: string;
  addressee_id: string;
  verify_msg: string;
  status: 'pending' | 'accepted' | 'rejected';
  created_at: string;
  /** 对方用户资料（收到的申请为申请人，发出的申请为被申请人） */
  profile?: UserProfile;
}

export interface FriendData {
  incoming: FriendRequestItem[];
  outgoing: FriendRequestItem[];
  friendIds: string[];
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

export function formatMessagePreview(m: {
  content?: string | null;
  recalled?: boolean;
  msg_type?: MessageType;
  attachment_name?: string | null;
}): string {
  if (m.recalled) return '撤回了一条消息';
  if (m.msg_type === 'image') return '[图片]';
  if (m.msg_type === 'file') return `[文件] ${m.attachment_name || ''}`.trim();
  return m.content || '';
}
