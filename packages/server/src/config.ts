import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { generateSecretKey } from "./logger.js";
import { configFile } from "./paths.js";

/**
 * config.json：唯一需要人手工改的文件。
 * 缺失时按默认值生成；非法字段收集成一条可读错误，拒绝启动。
 * 嵌套对象用 .prefault({})，保证只写部分字段时其余字段走默认值。
 */

export const ConfigSchema = z.object({
  version: z.literal(1),
  server: z
    .object({
      host: z.string().min(1).default("127.0.0.1"),
      port: z.number().int().min(1).max(65535).default(9012),
      portFallback: z.number().int().min(1).max(65535).default(9013),
    })
    .prefault({}),
  site: z
    .object({
      language: z.enum(["zh-CN", "en-US"]).default("zh-CN"),
      themeColor: z
        .enum(["blue", "teal", "violet", "indigo", "emerald", "amber", "rose", "slate"])
        .default("violet"),
      colorMode: z.enum(["system", "light", "dark"]).default("system"),
    })
    .prefault({}),
  storage: z
    .object({
      /** 用户文件根；留空表示用数据根下的 file/。 */
      root: z.string().default(""),
      /** 回收站保留天数；0 表示不自动清理。 */
      trashRetentionDays: z.number().int().min(0).default(3),
    })
    .prefault({}),
  ui: z
    .object({
      /** 启动后是否自动打开浏览器；CARP2_NO_OPEN=1 可临时关闭。 */
      autoOpenBrowser: z.boolean().default(true),
    })
    .prefault({}),
  limits: z
    .object({
      /** 每用户配额（字节），默认 1 GiB。 */
      quotaPerUser: z.number().int().positive().default(1024 ** 3),
      /** 单文件上传上限（字节），默认 1 GiB。 */
      maxUploadSize: z.number().int().positive().default(1024 ** 3),
    })
    .prefault({}),
  security: z
    .object({
      /** 会话 Cookie 签名密钥（32 字节 base64url），首次启动自动生成。 */
      secretKey: z.string().default(""),
      /** 会话绝对有效期（毫秒），默认 24 小时。 */
      sessionTtlMs: z.number().int().positive().default(7 * 24 * 60 * 60 * 1000),
      /** 闲置超时（毫秒），默认 30 分钟。 */
      sessionIdleMs: z.number().int().positive().default(30 * 60 * 1000),
      /** 登录失败锁定时长（毫秒），默认 10 分钟。 */
      loginLockMs: z.number().int().positive().default(10 * 60 * 1000),
      /** 连续失败次数阈值。 */
      loginMaxAttempts: z.number().int().min(1).default(5),
      /** 是否信任反向代理的 X-Forwarded-For / X-Forwarded-Proto。 */
      trustProxy: z.boolean().default(false),
      /** 会话 Cookie 的 Secure 策略；auto 只在实际 HTTPS 时加。 */
      secureCookies: z.enum(["auto", "always", "never"]).default("auto"),
      /** 首次初始化的额外令牌；为空时仅允许本机初始化。 */
      setupToken: z.string().default(""),
      /** 是否允许用户自助注册，默认关闭。 */
      allowRegistration: z.boolean().default(false),
      /** 是否允许用户自助注销（3 天冷静期），默认关闭。 */
      allowSelfDeletion: z.boolean().default(false),
    })
    .prefault({}),
  share: z
    .object({
      defaultExpireDays: z.number().int().min(0).default(7),
      defaultAllowDownload: z.boolean().default(true),
    })
    .prefault({}),
  backup: z
    .object({
      /** 每日自动备份开关。 */
      enabled: z.boolean().default(true),
      /** 每日备份的整点（0–23），默认 03:00。 */
      hour: z.number().int().min(0).max(23).default(3),
      /** 保留份数，默认 7。 */
      keep: z.number().int().min(1).max(60).default(3),
    })
    .prefault({}),
  inspection: z
    .object({
      /** 每日自动巡检开关。 */
      enabled: z.boolean().default(true),
      hour: z.number().int().min(0).max(23).default(3),
      minute: z.number().int().min(0).max(59).default(30),
    })
    .prefault({}),
});

export type Config = z.infer<typeof ConfigSchema>;

export function defaultConfig(): Config {
  return ConfigSchema.parse({ version: 1 });
}

/** 读取配置；文件不存在时写入默认配置并返回。 */
export async function loadConfig(file: string = configFile): Promise<Config> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    const created = defaultConfig();
    await saveConfig(created, file);
    return created;
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`config.json 不是合法 JSON：${file}`);
  }

  const parsed = ConfigSchema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`config.json 校验失败：${file}\n${issues}`);
  }
  return parsed.data;
}

/** 首次启动补齐会话密钥并落盘（幂等）。 */
export async function ensureSecretKey(config: Config, file: string = configFile): Promise<Config> {
  if (config.security.secretKey.length >= 32) return config;
  const next: Config = {
    ...config,
    security: { ...config.security, secretKey: generateSecretKey() },
  };
  await saveConfig(next, file);
  return next;
}

export async function saveConfig(config: Config, file: string = configFile): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    // Windows 上 chmod 只影响只读位；POSIX 上确保临时文件与目标一样仅属主可读写。
    await chmod(tmp, 0o600).catch(() => undefined);
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}
