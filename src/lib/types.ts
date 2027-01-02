export interface GithubRepoItem {
  name: string;
  description?: string;
  stars: number;
  language?: string | null;
  url: string;
}

export interface GithubLanguageStat {
  name: string;
  percent: number;
  color: string;
}

export interface GithubSnapshot {
  login?: string;
  avatar_url?: string | null;
  name?: string | null;
  bio?: string | null;
  location?: string | null;
  html_url: string;
  public_repos: number;
  public_gists?: number;
  followers: number;
  following: number;
  total_stars: number;
  created_at?: string | null;
  top_repos?: GithubRepoItem[];
  languages?: GithubLanguageStat[];
  activity?: number[];
  synced_at?: string;
}

export interface UserProfile {
  id: string;
  username: string;
  bio: string;
  avatar_color: string;
  avatar_url?: string | null;
  /** 当前登录用户给该联系人设置的备注（仅本人可见） */
  remark?: string | null;
  /** 邮箱是否已通过 Supabase Auth 验证（由数据库触发器从 auth.users 同步） */
  email_verified?: boolean;
  github_login?: string | null;
  github_data?: GithubSnapshot | null;
  github_bound_at?: string | null;
}

export interface ContactMatchItem {
  email: string;
  id: string;
  username: string;
  avatar_url?: string | null;
  avatar_color?: string;
  is_friend?: boolean;
}

export interface GithubFriendMatchedItem {
  github: { github_id: number; login: string; avatar_url: string; html_url: string };
  profile: UserProfile;
}

export interface GithubFriendsResult {
  ok: boolean;
  github_login: string;
  total_count: number;
  matched: GithubFriendMatchedItem[];
  unmatched: Array<{ github_id: number; login: string; avatar_url: string; html_url: string }>;
}

export type MessageType = 'text' | 'image' | 'file' | 'audio';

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
  autostartRequired?: boolean;
  autostartConfirmed?: boolean;
  channelImportance?: number;
  bannerEnabled?: boolean;
  badgeChannelEnabled?: boolean;
  isXiaomi?: boolean;
  isHyperOS?: boolean;
  isHuawei?: boolean;
  focusProtocol?: number;
  focusSupported?: boolean;
  focusPermitted?: boolean;
  overlayEnabled?: boolean;
  overlayPopupEnabled?: boolean;
  miuiSetupConfirmed?: boolean;
  huaweiSetupConfirmed?: boolean;
  huaweiBadgeLastResult?: string;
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
  if (m.msg_type === 'audio') return m.content ? `[语音] ${m.content}` : '[语音]';
  return m.content || '';
}

export interface ChatDeviceItem {
  id: string;
  label: string;
  status: string;
  last_seen_at: string | null;
  created_at: string;
}
