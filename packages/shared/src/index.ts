/**
 * @carp2/shared —— 前后端与插件共用的契约：角色、权限、错误码、通用类型。
 * 这里不放实现，只放「所有人都要同意」的常量与类型。
 */

export const VERSION = "6.1.4";

/** 14 项动作权限（设计文档 §7.2 的编号顺序）。 */
export const PERMISSIONS = [
  "browse",
  "search",
  "preview",
  "download",
  "upload",
  "create",
  "rename",
  "move",
  "delete",
  "recycle",
  "share",
  "favorite",
  "extensionBlacklist",
  "changePassword",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** 5 个预置角色；`admin` 全站唯一，不可删除。 */
export const ROLES = ["admin", "standard", "readonly", "preview", "blocked"] as const;

export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: "系统管理员",
  standard: "标准用户",
  readonly: "只读用户",
  preview: "仅预览",
  blocked: "禁用",
};

/**
 * 预置角色的默认权限（设计文档 §7.3）。
 * 「后台管理」不属于这 14 项，只由唯一超管持有。
 */
export const DEFAULT_ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: PERMISSIONS,
  // 标准用户：浏览/搜索/预览/下载/上传/新建/重命名/移动复制/删除/回收站/分享/收藏/扩展名/改密码
  standard: [
    "browse",
    "search",
    "preview",
    "download",
    "upload",
    "create",
    "rename",
    "move",
    "delete",
    "recycle",
    "share",
    "favorite",
    "extensionBlacklist",
    "changePassword",
  ],
  // 只读用户：浏览/搜索/预览/下载/收藏/改密码
  readonly: ["browse", "search", "preview", "download", "favorite", "changePassword"],
  // 仅预览：浏览/搜索/预览/收藏/改密码（禁下载）
  preview: ["browse", "search", "preview", "favorite", "changePassword"],
  blocked: [],
};

/** 默认扩展名黑名单（设计文档 §7.2 第 13 项）。 */
export const DEFAULT_EXTENSION_BLACKLIST = [
  "php", "php3", "php4", "php5", "phtml",
  "asp", "aspx", "jsp", "jspx",
  "sh", "bash", "bat", "cmd", "ps1", "vbs",
  "exe", "dll", "com", "scr", "msi",
  "cgi", "pl", "py", "rb",
  "htaccess",
] as const;

/** 统一 API 错误码：前端按 code 分支，message 只做展示。 */
export const API_ERROR_CODES = [
  "bad_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "idempotency_conflict",
  "payload_too_large",
  "rate_limited",
  "unsupported_media_type",
  "internal_error",
  "setup_required",
  "already_setup",
  "invalid_credentials",
  "password_change_required",
  "totp_required",
  "invalid_totp",
  "account_locked",
  "account_disabled",
  "invalid_name",
  "name_exists",
  "file_busy",
  "too_many_entries",
  "not_implemented",
  "quota_exceeded",
  "insufficient_storage",
  "extension_blocked",
  "upload_incomplete",
  "upload_not_found",
  "upload_completed",
  "chunk_size_mismatch",
  "chunk_checksum_mismatch",
  "file_checksum_mismatch",
  "archive_failed",
  "edit_conflict",
  "share_locked",
  "share_gone",
  "brand_conflict",
  "home_conflict",
  "plugin_version_conflict",
  "unsupported_media",
  "media_unavailable",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

export interface ApiFailure {
  ok: false;
  error: {
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

/** 登录态用户（服务端裁剪后下发给前端的最小集合）。 */
export interface SessionUser {
  id: number;
  username: string;
  /** 展示用昵称；为空时前端回退到 username。允许重复。 */
  nickname?: string | null;
  /** 头像公开地址；无头像时为 null。 */
  avatarUrl?: string | null;
  role: Role;
  isSuper: boolean;
  mustChangePassword: boolean;
  quotaBytes: number;
  /** 账号标识（仅管理端视图返回）。 */
  email?: string | null;
  phone?: string | null;
  /** 注销冷静期开始时间；null 表示未申请。 */
  deletionRequestedAt?: string | null;
}

/** 后台用户列表里的用户视图（不含密码哈希）。 */
export interface UserPublicView {
  id: number;
  username: string;
  /** 展示用昵称；为空时前端回退到 username。允许重复。 */
  nickname?: string | null;
  /** 头像公开地址；无头像时为 null。 */
  avatarUrl?: string | null;
  role: Role;
  roleLabel: string;
  rootPath: string;
  isSuper: boolean;
  status: "active" | "disabled";
  mustChangePassword: boolean;
  quotaBytes: number;
  /** 账号标识（仅管理端视图返回）。 */
  email?: string | null;
  phone?: string | null;
  /** 注销冷静期开始时间；null 表示未申请。 */
  deletionRequestedAt?: string | null;
  /** 后台列表附带的用量（普通用户视图中缺省）。 */
  usageBytes?: number;
  usageFiles?: number;
  createdAt: string;
}

/** 文件列表条目（WP7 列表 API 的契约，先定形状）。 */
export interface AuditItem {
  id: number;
  action: string;
  label: string;
  userId: number | null;
  username: string | null;
  target: string | null;
  ip: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface AuditPage {
  items: AuditItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface FsEntry {
  /** 相对用户根目录的 POSIX 路径，根目录为 ""。 */
  path: string;
  name: string;
  kind: "file" | "dir";
  size: number;
  /** ISO-8601，毫秒精度。 */
  mtime: string;
  /** 扩展名（小写，不含点）；目录为 null。 */
  ext: string | null;
}

/** M-TOP：文件能力与统一动作的契约。 */
export type FileViewerKind = "image" | "video" | "audio" | "pdf" | "text" | "office" | "archive" | "other";

/** 预览表面：整页 iframe 或宿主浮窗。 */
export type PreviewSurface = "page" | "float";

/** 浮窗的缺省尺寸与栏位（由插件清单声明，宿主按视口自动选横/竖版）。 */
export interface PluginFloatConfig {
  width: number;
  height: number;
  /** 展开列表时的高度；缺省为 height + 134。 */
  expandedHeight?: number;
  /** 收进顶栏时占用的栏位 id；同 id 的窗口共用一个栏位、组成一组媒体。 */
  dockSlot?: string;
  /** 允许拖动右下角调整窗口大小。 */
  resizable?: boolean;
  /** 拖拽缩放的下限/上限（像素，含标题栏）。 */
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
  /** 画面区宽高比（如 16 / 9）；设置后窗口按宽度等比计算总高度，缩放保持比例。 */
  aspectRatio?: number;
  /** 点击窗口以外区域时自动收进栏位（默认 true；视频设为 false）。 */
  autoCollapse?: boolean;
  /** 标题栏关闭按钮语义：collapse=收进栏位继续播放；stop=停止并关闭。 */
  closeMode?: "collapse" | "stop";
  /** 标题栏是否显示播放列表开关（音频列表）。 */
  listToggle?: boolean;
}

export interface FileViewer {
  id: string;
  label: string;
  kind: FileViewerKind;
  default?: boolean;
  source?: "core" | "plugin";
  pluginId?: string;
  priority?: number;
  entry?: string;
  surface?: PreviewSurface;
  float?: PluginFloatConfig;
  limits?: { maxBytes?: number };
}

export type FileActionName =
  | "download"
  | "rename"
  | "move"
  | "copy"
  | "delete"
  | "restore"
  | "purge"
  | "mkdir"
  | "unpack"
  | "archive-list";

export interface FileCapabilities {
  path: string;
  name: string;
  kind: "file" | "dir";
  viewerKind: FileViewerKind | null;
  size: number;
  mtime: string;
  ext: string | null;
  viewers: FileViewer[];
  actions: FileActionName[];
}

export interface FileOpenPlan {
  mode: "route" | "download" | "iframe";
  url?: string;
  viewerId?: string;
  /** 插件 viewer 的浮窗打开信息；surface 缺省为 page。 */
  surface?: PreviewSurface;
  pluginId?: string;
  sessionId?: string;
  /** 浮窗标题（通常是文件名）。 */
  title?: string;
  float?: PluginFloatConfig;
  reason?: string;
}

export interface FileActionRequest {
  op: FileActionName;
  path?: string;
  name?: string;
  paths?: string[];
  target?: string;
  ids?: number[];
}

export interface FileEditSession {
  id: string;
  path: string;
  name: string;
  size: number;
  etag: string;
  content: string;
  expiresAt: string;
}

export interface FileArchiveEntry {
  name: string;
  size: number;
  isDir: boolean;
}

export interface FileActionResult {
  path?: string;
  id?: number;
  ok: boolean;
  error?: { code: string; message: string };
}

export interface FileActionResults {
  op: FileActionName;
  entry?: FsEntry;
  count?: number;
  url?: string;
  path?: string;
  files?: number;
  bytes?: number;
  entries?: FileArchiveEntry[];
  /** 批量操作时按目标返回；单目标操作可省略。 */
  results?: FileActionResult[];
  /** 批量操作有失败时为 true；成功项已经生效，客户端可只重试失败项。 */
  partial?: boolean;
  /** 原样回显客户端请求 ID，便于日志关联与幂等扩展。 */
  requestId?: string;
}

/** 插件清单声明的查看器（M-TOP v2 扩展）。 */
export interface PluginViewer {
  pluginId: string;
  id: string;
  label: string;
  /** 插件设置里的布尔键；为 false 时该 viewer 不参与协商。 */
  setting?: string;
  ext: string[];
  entry: string;
  priority: number;
  surface: PreviewSurface;
  float?: PluginFloatConfig;
  /** 插件声明的单文件体积上限；宿主在预览协商时据此跳过该 viewer。 */
  limits?: { maxBytes?: number };
}

/** 服务端注入的品牌信息（站点名、主题色、Logo 地址等）。 */
export interface BrandFooterLink {
  label: string;
  url: string;
}

export interface BrandHomeFeature {
  title: string;
  hint: string;
}

/** 登录页的品牌文案；空字符串表示回退到内置文案。 */
export interface BrandHomeCopy {
  /** 首页顶部的小标签。 */
  kicker: string;
  title: string;
  subtitle: string;
  /** 主按钮文案。 */
  cta: string;
  /** 按钮下方的一句说明。 */
  ctaHint: string;
  /** 首页底部横幅标题与说明。 */
  stripTitle: string;
  stripText: string;
  features: BrandHomeFeature[];
}

/** 七套首页主题。 */
export const HOME_THEME_IDS = ["drawer", "harbor", "expiry", "blank", "dry", "radio", "grow"] as const;
export type HomeThemeId = (typeof HOME_THEME_IDS)[number];

/** 一周七天，从周一开始。 */
export const HOME_WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type HomeWeekday = (typeof HOME_WEEKDAYS)[number];

export interface HomeScheduleDays {
  mon: HomeThemeId;
  tue: HomeThemeId;
  wed: HomeThemeId;
  thu: HomeThemeId;
  fri: HomeThemeId;
  sat: HomeThemeId;
  sun: HomeThemeId;
}

/** 首页排期：服务端按 timezone 的当地星期选择主题。 */
export interface HomeSchedule {
  version: number;
  enabled: boolean;
  timezone: string;
  days: HomeScheduleDays;
  updatedAt: string;
}

/** 公开接口附加“今天”的计算结果。 */
export interface HomeToday extends HomeSchedule {
  weekday: HomeWeekday;
  themeId: HomeThemeId;
}

export interface BrandPublic {
  version: number;
  siteName: string;
  tagline: string;
  footer: string;
  footerEn: string;
  footerLinks: BrandFooterLink[];
  accent: string;
  colorMode: "system" | "light" | "dark";
  logoLightUrl: string | null;
  logoDarkUrl: string | null;
  faviconUrl: string | null;
  /** 可选绑定域名（仅展示与分享链接提示用）。 */
  domain: string;
  /** 主页文案（标题/副标题/三条特性）。 */
  home: BrandHomeCopy;
  /** 英文主页文案。 */
  homeEn: BrandHomeCopy;
}

/**
 * 品牌词条覆盖：语言 → 扁平词条 key（如 nav.files）→ 文案。
 * 存放在 data/brand/i18n-override.json，前端启动时合并进内置词条，品牌覆盖优先。
 */
export type BrandI18nOverride = Record<string, Record<string, string>>;

/**
 * 七日皮肤默认顺序。它是核心默认值，不是插件私有数据；
 * 服务端首屏注入与客户端皮肤内核共用同一份，避免两边漂移。
 */
export const DEFAULT_SKIN_DAYS = {
  mon: "weekly-blank",
  tue: "weekly-drawer",
  wed: "weekly-expiry",
  thu: "weekly-dry",
  fri: "weekly-radio",
  sat: "weekly-harbor",
  sun: "weekly-grow",
} as const;

/** 插件前端导航项（侧栏 / 顶栏模块）。 */
export interface PluginNavItem {
  path: string;
  label: string;
  placement: "sidebar" | "topbar";
  /** 仅超管可见；普通用户不渲染该入口。 */
  adminOnly?: boolean;
}

/** 已启用插件的前端入口，随首屏启动数据下发。 */
export interface PluginClientBoot {
  id: string;
  name: string;
  version: string;
  clientUrl: string;
  assetsUrl: string | null;
  /** 插件声明的皮肤样式入口；首屏可在插件 JS 之前预加载。 */
  skinCss?: string | null;
  permissions: string[];
  nav: PluginNavItem[];
  /** 该插件的设置当前值，供客户端插件读取。 */
  settings?: Record<string, unknown>;
}

/** 服务端注入到 HTML 的启动数据（window.__CARP2_BOOT__）。 */
export interface BootPayload {
  version: string;
  language: "zh-CN" | "en-US";
  themeColor: string;
  colorMode: "system" | "light" | "dark";
  brand: BrandPublic;
  i18nOverride: BrandI18nOverride;
  plugins: PluginClientBoot[];
  /** 皮肤内核的默认七日顺序；首屏脚本用它提前设置 data-skin。 */
  skinDefaults: Record<string, string>;
  /** 允许在左侧插件栏显示的插件 id；空数组表示全部隐藏。 */
  pluginSidebarIds: string[];
  setupRequired: boolean;
  /** 首次初始化是否需要额外 token。 */
  setupTokenRequired: boolean;
  csrfToken: string | null;
  user: SessionUser | null;
  permissions: Permission[];
}

/** 文件列表接口的返回形状。 */
export interface FsListing {
  path: string;
  entries: FsEntry[];
  total?: number;
  offset?: number;
  limit?: number;
  hasMore?: boolean;
}

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "auth.login": "登录",
  "auth.login_failed": "登录失败",
  "auth.logout": "退出登录",
  "auth.password": "修改密码",
  "auth.password_changed": "修改密码",
  "auth.totp_enabled": "开启两步验证",
  "auth.totp_disabled": "关闭两步验证",
  "auth.totp_failed": "两步验证失败",
  "auth.lockout": "登录锁定",
  "auth.login_new_ip": "新地点登录",
  "auth.sessions_revoked": "撤销其他设备",
  "setup.blocked": "初始化被拒绝",
  "fs.mkdir": "新建文件夹",
  "fs.rename": "重命名",
  "fs.move": "移动",
  "fs.copy": "复制",
  "fs.delete": "删除",
  "fs.purge": "清空回收站",
  "fs.restore": "还原文件",
  "upload.complete": "上传完成",
  "share.create": "创建分享",
  "share.revoke": "撤销分享",
  "share.renew": "续期分享",
  "share.update": "编辑分享",
  "share.delete": "删除分享",
  "auth.register": "注册账号",
  "account.delete_request": "申请注销",
  "account.delete_cancel": "取消注销",
  "account.purge": "清理注销账号",
  "admin.security.update": "更新安全设置",
  "plugin.order": "调整插件顺序",
  "share.unlock_failed": "提取码错误",
  "media.transcode": "媒体转码",
  "admin.user.delete": "删除账号",
  "admin.user.update": "修改账号",
  "admin.user.reset_password": "重置密码",
  "admin.transfer_super": "移交超管",
  "account.cancel": "自助注销",
  "plugin.enable": "启用插件",
  "plugin.disable": "禁用插件",
  "plugin.install": "安装插件",
  "plugin.upgrade": "升级插件",
  "plugin.downgrade": "降级插件",
  "plugin.delete": "删除插件",
  "plugin.permission_denied": "插件权限被拒",
  "plugin.sidebar": "插件侧栏开关",
  "backup.delete": "删除备份",
  "audit.clear": "清空审计日志",
  "job.delete": "删除任务",
  "admin.quota.update": "更新配额",
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}
