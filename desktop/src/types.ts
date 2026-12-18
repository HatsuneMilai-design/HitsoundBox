/** 站内内容相同的音效来源；表示引用关系，不代表原作者或版权归属。 */
export interface SoundContentSource {
  libraryId: number;
  libraryName: string;
  ownerId: number;
  ownerName: string;
  ownerOsuId?: number;
  isSystem?: boolean;
  path: string;
}

export interface SoundContentMetadata {
  /** 原始文件字节的 SHA-256，与文件名及所在目录无关。 */
  sha256?: string;
  /** 仅返回当前请求者有权查看的其他来源库。 */
  source?: SoundContentSource;
}

export interface SoundReuseCounts {
  reusedFiles?: number;
  newFiles?: number;
}

export interface SoundEntry extends SoundContentMetadata {
  name: string;
  /** relative POSIX path from the sounds root, e.g. "hitsounds_lasse_jan2021/bell/bell_a.wav" */
  path: string;
  /** relative dir, POSIX, "" for root */
  category: string;
  /** extension without dot, lowercase */
  format: string;
  /** bytes */
  size: number;
  /** seconds, null when probing failed */
  duration: number | null;
  /** community libraries: URL prefix (e.g. "/community/3"); official = undefined → /sounds */
  baseUrl?: string;
  /** Phase H1: file_tags annotations (community detail) */
  tags?: string[];
  /** Built-in pitched instrument sample MIDI center key (0..127) */
  rootNote?: number;
  /** Database file row id for concurrency manifest verification */
  fileId?: number;
}

export interface SoundsIndex {
  generatedAt: string;
  soundsDir: string;
  count: number;
  sounds: SoundEntry[];
}

export interface TreeNode {
  name: string;
  path: string;
  /** files in this subtree */
  count: number;
  /** files directly in this folder */
  files: number;
  children: TreeNode[];
}

// ── Phase C: users & community libraries ─────────────────────────────────────

export type UserRole = 'user' | 'admin' | 'superadmin';
export type UserStatus = 'normal' | 'warning' | 'suspended' | 'banned';

export interface User {
  id: number;
  osu_id: number;
  username: string;
  avatar: string;
  profile_url: string;
  country: string;
  pp: number | null;
  /** osu! statistics.accuracy 原始比率（0～1），显示百分比时乘 100。 */
  accuracy: number | null;
  rank: number | null;
  bio: string;
  /** Phase I1 */
  role: UserRole;
  status: UserStatus;
  status_reason: string;
  created_at: string;
  /** 上次活跃时间（UTC 字符串，用于看板娘「十云」登录间隔问候；老接口缺省可忽略）。 */
  previous_seen_at?: string | null;
}

export interface CommunityLibrary {
  id: number;
  owner_id: number;
  library_name: string;
  cover_image: string;
  visibility: string;
  tags: string;
  created_at: string;
  /** 1 = 官方系统库；普通用户上传库为 0。 */
  is_system?: number;
  /** Phase G: 溯源与审核 */
  source_type?: 'original' | 'reupload';
  original_creator?: string;
  original_creator_id?: number | null;
  source_url?: string;
  license_info?: string;
  verification_status?: 'verified' | 'pending' | 'approved' | 'rejected';
  version?: string;
  /** Phase I2: visible|hidden（hidden 仅 owner/admin 可见） */
  status?: 'visible' | 'hidden';
  /** Phase I2: 0 = 非精选；1–9 = 精选序号（小者优先） */
  featured?: number;
  /** joined owner fields (list endpoints) */
  owner_username?: string;
  owner_avatar?: string;
  owner_osu_id?: number;
  file_count?: number;
  /** Phase H1: serialized social stats */
  favorite_count?: number;
  avg_rating?: number | null;
  rating_count?: number;
  downloads?: number;
}

/** Phase G: library_versions row (file_changes parsed from JSON). */
export interface LibraryVersion {
  id: number | string;
  library_id: number;
  version: string;
  notes: string;
  /** full listing snapshot [{path,size}] or diff {added,removed,changed,total} */
  file_changes:
    | { path: string; size: number }[]
    | { added: string[]; removed: string[]; changed: string[]; total: number }
    | null;
  created_at: string;
  file_count: number | null;
  review_status?: 'pending' | 'approved' | 'rejected';
  revision_id?: string;
}

export interface LibraryRevisionDetail {
  revision: {
    id: string;
    version: string;
    file_count: number;
    total_size: number;
    created_at: string;
    state: 'pending' | 'approved' | 'rejected';
  };
  files: LibraryFileRow[];
}

export interface LibraryFileRow extends SoundContentMetadata {
  id: number;
  library_id: number;
  filename: string;
  path: string;
  category: string;
  format: string;
  size: number;
  /** seconds (Phase H1), null when not probed */
  duration?: number | null;
  /** Phase H1: file_tags annotation layer (detail endpoint) */
  tags?: string[];
}

export interface LibraryDetail {
  library: CommunityLibrary;
  owner: { username: string; avatar: string; osu_id: number } | null;
  files: LibraryFileRow[];
}

// ── Phase E: global search + public profiles ─────────────────────────────────

export interface SearchFileHit extends SoundContentMetadata {
  filename: string;
  path: string;
  category: string;
  format: string;
  size: number;
  libraryId: number;
  libraryName: string;
  ownerName: string;
  ownerAvatar: string;
  ownerOsuId: number;
  official: boolean;
  /** Phase H1 */
  duration?: number | null;
  plays?: number;
  downloads?: number;
  /** comma-joined from GROUP_CONCAT, null when untagged */
  tags?: string | null;
}

export interface SearchLibraryHit {
  id: number;
  name: string;
  cover_image: string;
  visibility: string;
  is_system: boolean;
  file_count: number;
  owner: { username: string; osu_id: number; avatar: string };
  /** Phase H1 */
  avg_rating?: number | null;
  rating_count?: number;
  downloads?: number;
  favorite_count?: number;
}

export interface SearchUserHit {
  username: string;
  osu_id: number;
  avatar: string;
  profile_url: string;
  is_system_user: boolean;
  library_count: number;
}

export interface SearchResults {
  files: SearchFileHit[];
  libraries: SearchLibraryHit[];
  users: SearchUserHit[];
  /** 旧服务端可缺省；独立于音效文件的 20 条分页。 */
  beatmaps?: SearchBeatmapHit[];
  beatmapNextOffset?: number | null;
  /** 只影响谱面分组，其他搜索结果仍可使用。 */
  beatmapsError?: string;
}

export interface OfficialBeatmapMetadata {
  /** osu! 官方标签原文，以空格分隔；不含本站推荐语。 */
  tags?: string | null;
  genre?: string | null;
  genre_id?: number | null;
  language?: string | null;
  language_id?: number | null;
  metadata_updated_at?: number | null;
  official_metadata_complete?: boolean;
}

export interface SearchBeatmapHit extends BeatmapRecommendation {
  /** 收藏快照与官网作品的 id 为 0，不可当成推荐记录操作。 */
  search_source: 'recommendation' | 'profile' | 'favorite';
  favorited: boolean;
}

/** 官网实时公开搜索；上传者不自动成为本站用户。 */
export interface OfficialBeatmapHit extends BeatmapRecommendation {
  search_source: 'official';
  uploader_osu_id: number;
  status: string;
}

export interface OfficialBeatmapSearchPage {
  beatmaps: OfficialBeatmapHit[];
  nextCursor: string | null;
}

export interface PublicUserProfile {
  libraries_total?: number;
  recommendations_total?: number;
  user: User & {
    is_system_user: boolean;
    follower_count: number;
    following_count: number;
    is_following: boolean;
  };
  libraries: (CommunityLibrary & { is_system?: number; file_count?: number })[];
  recommendations: BeatmapRecommendation[];
}

export interface ProfileBeatmapDifficulty {
  id: number;
  version: string;
  stars: number | null;
  mode: 'osu' | 'taiko' | 'fruits' | 'mania';
  bpm: number | null;
  length_seconds: number | null;
  is_guest?: boolean;
}

export interface BeatmapRecommendation extends OfficialBeatmapMetadata {
  id: number;
  user_id: number;
  beatmapset_id: number;
  beatmap_id: number | null;
  title: string | null;
  artist: string | null;
  mapper: string | null;
  difficulty: string | null;
  background: string | null;
  preview_url: string | null;
  bpm: number | null;
  stars: number | null;
  osu_url: string;
  /** 官网谱面集包含的完整难度列表（个人主页作品卡可展开查看）。 */
  difficulties?: ProfileBeatmapDifficulty[];
  /** 官网谱面集真实状态（如 ranked / loved / qualified / pending / wip / graveyard）。 */
  map_status?: string | null;
  /** 是否为客串谱面（用于展示状态标签与高亮客串难度）。 */
  is_guest_map?: boolean;
  /** 推荐人写的推荐语（2026-10-12；没写 = null / 旧数据缺省） */
  comment?: string | null;
  created_at: string;
  /** joined owner fields (list endpoints) */
  owner_username?: string;
  owner_avatar?: string;
  /** 站内公开主页使用 osu! ID；user_id 仍是数据库内部编号。旧响应可缺省。 */
  owner_osu_id?: number;
}

/** osu! 官网按上传者及当前状态返回的谱面集，不是本站推荐记录。 */
export interface ProfileBeatmapCounts {
  ranked: number | null;
  pending: number | null;
  guest: number | null;
  graveyard: number | null;
}

export type ProfileBeatmapType = 'ranked' | 'pending' | 'graveyard' | 'guest';
export type ProfileBeatmap = Pick<BeatmapRecommendation,
  'beatmapset_id' | 'beatmap_id' | 'title' | 'artist' | 'mapper' | 'difficulty' |
  'background' | 'preview_url' | 'bpm' | 'stars' | 'osu_url'> & OfficialBeatmapMetadata & {
    status: ProfileBeatmapType;
    map_status?: string | null;
    difficulties?: ProfileBeatmapDifficulty[];
  };
export interface ProfileBeatmapsPage {
  beatmaps: ProfileBeatmap[];
  /** 官网原始列表下一页位置；过滤后空页仍可能有后续条目。 */
  nextOffset: number | null;
}

/** 推荐前查询到的谱面集难度（2026-10-12；difficulties = null 表示无法列出，按原样式推荐） */
export interface BeatmapDifficultyOption {
  id: number;
  version: string;
  stars: number | null;
  /** osu / taiko / fruits / mania */
  mode: string;
}

export interface BeatmapsetLookup {
  beatmapsetId: number;
  /** 链接里本来就带的难度（#osu/<id>），没有 = null */
  beatmapId: number | null;
  title: string | null;
  artist: string | null;
  difficulties: BeatmapDifficultyOption[] | null;
}

// ── Phase H: social + stats ──────────────────────────────────────────────────

export interface CommentRow {
  id: number;
  library_id: number;
  parent_id: number | null;
  content: string;
  created_at: string;
  user: { username: string; avatar: string; osu_id: number };
}

export interface NotificationPreferences {
  notifyUpdates: boolean;
  notifyFollowedLive: boolean;
}

export interface LiveRoomStatusParticipant {
  clientId: string;
  username: string;
  osuId: number | null;
  avatar: string | null;
  isHost: boolean;
  isGuest: boolean;
  canEdit: boolean;
}

export interface LiveRoomStatusResponse {
  code: string;
  status: 'live' | 'host_reconnecting' | 'ended';
  host: {
    osuId: number;
    username: string;
    avatar: string | null;
  };
  title: string;
  beatmap: {
    artist: string;
    title: string;
    version: string;
    creator: string;
  } | null;
  participantCount: number;
  maxParticipants: number;
  participants: LiveRoomStatusParticipant[];
  roomSettings: {
    allowAllEdit: boolean;
    allowViewerDraw: boolean;
    allowViewerChat: boolean;
  } | null;
  createdAt: number;
  expiresAt: number;
}

export interface NotificationItem {
  id: number;
  user_id: number;
  type: 'library_published' | 'library_version' | 'comment' | 'comment_reply' | 'changelog' | 'live_started' | string;
  payload: {
    from?: { username: string; osu_id: number; avatar: string };
    libraryId?: number;
    libraryName?: string;
    version?: string;
    changelogId?: string;
    title?: string;
    kind?: 'feature' | 'improvement' | 'fix';
    date?: string | null;
    queueOsuId?: number;
    queueName?: string;
    submissionId?: string;
    postId?: string;
    commentId?: string;
    category?: string;
    ownerNote?: string;
    viaEditor?: boolean;
    roomCode?: string;
  };
  read_at: string | null;
  created_at: string;
}

export interface FavoriteRow {
  id: number;
  user_id: number;
  target_type: 'library' | 'file' | 'beatmap';
  target_id: string;
  created_at: string;
}

export interface FavoriteGroups {
  counts?: { library: number; file: number; beatmap: number };
  library?: (FavoriteRow & { name: string | null; cover_image: string | null; owner_id: number | null; available: boolean; is_system: boolean })[];
  file?: (FavoriteRow & SoundContentMetadata & {
    libraryId: number | null;
    path: string;
    filename: string;
    libraryName: string | null;
    is_system: boolean;
    available: boolean;
    size: number | null;
    format: string | null;
    duration: number | null;
    category: string | null;
  })[];
  beatmap?: (FavoriteRow & Pick<BeatmapRecommendation,
    'beatmapset_id' | 'beatmap_id' | 'title' | 'artist' | 'mapper' | 'difficulty' |
    'background' | 'preview_url' | 'bpm' | 'stars' | 'osu_url'>)[];
}

export interface FolloweeRow {
  id: number;
  osu_id: number;
  username: string;
  avatar: string;
  followed_at: string;
  library_count: number;
}

export interface PopularLibrary {
  id: number;
  library_name: string;
  cover_image: string;
  version: string;
  is_system: number;
  owner_username: string;
  owner_osu_id: number;
  file_count: number;
  rating_count?: number;
  avg_rating?: number | null;
  downloads?: number;
  favorite_count?: number;
  week_score?: number;
}

// ── Phase I1: admin ──────────────────────────────────────────────────────────

export interface TrendPoint {
  day: string; // YYYY-MM-DD
  count: number;
}

export interface AdminDashboard {
  totals: {
    users: number;
    newUsers7d: number;
    libraries: number;
    files: number;
    plays: number;
    downloads: number;
    favorites: number;
    ratings: number;
    comments: number;
    reports: number;
  };
  trends: { users: TrendPoint[]; libraries: TrendPoint[]; comments: TrendPoint[] };
}

export interface AdminUserRow {
  id: number;
  osu_id: number;
  username: string;
  avatar: string;
  role: UserRole;
  status: UserStatus;
  status_reason: string;
  status_by: number | null;
  status_at: string | null;
  created_at: string;
  library_count: number;
}

export interface AdminLogRow {
  id: number;
  actor_id: number | null;
  actor_name: string;
  action: string;
  target: string;
  detail: string;
  created_at: string;
}

// ── Phase I2: admin ops ──────────────────────────────────────────────────────

/** 公开运营开关（GET /api/settings，无需登录） */
export interface PublicSettings {
  uploadMaxMB: number;
  allowedFormats: string[];
  commentsEnabled: boolean;
  ratingsEnabled: boolean;
  reviewMode: 'reupload' | 'all';
}

/** 全量设置（GET /api/admin/settings，字符串值） */
export type AdminSettings = Record<
  | 'uploadMaxMB'
  | 'allowedFormats'
  | 'commentsEnabled'
  | 'ratingsEnabled'
  | 'reviewMode'
  | 'maxLibrariesPerUser'
  | 'maxStorageMBPerUser'
  | 'maxEditorStorageMBPerUser',
  string
>;

export interface AdminLibraryRow extends CommunityLibrary {
  total_size?: number;
  pending_revision_id?: string | null;
  pending_version?: string | null;
  submitted_at?: string;
}

export interface AdminFileRow {
  id: number;
  library_id: number;
  filename: string;
  path: string;
  category: string;
  format: string;
  size: number;
  duration: number | null;
  library_name: string;
  is_system: number;
  owner_username: string;
}

export type ReportKind = 'spam' | 'inappropriate' | 'copyright' | 'other';
export type ReportStatus = 'open' | 'resolved' | 'dismissed';

export interface ReportRow {
  id: number;
  target_type: 'library' | 'comment';
  target_id: string;
  reporter_id: number;
  kind: ReportKind;
  description: string;
  status: ReportStatus;
  created_at: string;
  reporter_username?: string | null;
  reporter_osu_id?: number | null;
  target_label?: string | null;
}

export interface AdminCommentRow {
  id: number;
  user_id: number;
  library_id: number;
  parent_id: number | null;
  content: string;
  status: 'visible' | 'hidden';
  created_at: string;
  username: string;
  avatar: string;
  osu_id: number;
  library_name: string;
}

export interface StorageInfo {
  dirs: { name: string; path: string; bytes: number; files: number }[];
  dbBytes: number;
  counts: {
    users: number;
    libraries: number;
    pendingReview: number;
    files: number;
    comments: number;
    reportsOpen: number;
  };
}
