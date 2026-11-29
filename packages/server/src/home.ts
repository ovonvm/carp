import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  HOME_THEME_IDS,
  HOME_WEEKDAYS,
  type HomeSchedule,
  type HomeScheduleDays,
  type HomeThemeId,
  type HomeToday,
  type HomeWeekday,
} from "@carp2/shared";
import type { AppDeps } from "./context.js";
import { HttpError } from "./http/respond.js";

const DEFAULT_DAYS: HomeScheduleDays = {
  mon: "blank",
  tue: "drawer",
  wed: "expiry",
  thu: "dry",
  fri: "radio",
  sat: "harbor",
  sun: "grow",
};

const DEFAULT_TIMEZONE = "Asia/Shanghai";
const THEMES = new Set<string>(HOME_THEME_IDS);
const WEEKDAYS = new Set<string>(HOME_WEEKDAYS);

export interface HomeInput {
  version: number;
  enabled: boolean;
  timezone: string;
  days: HomeScheduleDays;
}

export function isHomeThemeId(value: unknown): value is HomeThemeId {
  return typeof value === "string" && THEMES.has(value);
}

export function isHomeWeekday(value: unknown): value is HomeWeekday {
  return typeof value === "string" && WEEKDAYS.has(value);
}

/** 校验 IANA 时区；非法时区让配置立刻失败，而不是在午夜悄悄错位。 */
export function isValidTimezone(value: string): boolean {
  if (!value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function defaultHome(): HomeSchedule {
  return {
    version: 1,
    enabled: true,
    timezone: DEFAULT_TIMEZONE,
    days: { ...DEFAULT_DAYS },
    updatedAt: new Date(0).toISOString(),
  };
}

function homeFile(deps: AppDeps): string {
  return path.join(deps.dataDir, "home.json");
}

function normalizeDays(value: unknown): HomeScheduleDays {
  const source = (value ?? {}) as Record<string, unknown>;
  const days = {} as HomeScheduleDays;
  for (const day of HOME_WEEKDAYS) {
    const id = source[day];
    days[day] = isHomeThemeId(id) ? id : DEFAULT_DAYS[day];
  }
  return days;
}

function normalizeSchedule(value: unknown): HomeSchedule {
  const source = (value ?? {}) as Record<string, unknown>;
  return {
    version: Number.isInteger(source.version) && (source.version as number) > 0 ? (source.version as number) : 1,
    enabled: source.enabled !== false,
    timezone:
      typeof source.timezone === "string" && isValidTimezone(source.timezone) ? source.timezone : DEFAULT_TIMEZONE,
    days: normalizeDays(source.days),
    updatedAt: typeof source.updatedAt === "string" ? source.updatedAt : new Date(0).toISOString(),
  };
}

/** 读取排期配置；文件缺失/损坏时回退默认周排期，不阻塞首页。 */
export async function loadHome(deps: AppDeps): Promise<HomeSchedule> {
  try {
    const raw = await readFile(homeFile(deps), "utf8");
    return normalizeSchedule(JSON.parse(raw));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") deps.log.warn("首页排期文件读取失败，已使用默认排期", err);
    return defaultHome();
  }
}

async function persistHome(deps: AppDeps, schedule: HomeSchedule): Promise<HomeSchedule> {
  await mkdir(deps.dataDir, { recursive: true });
  const file = homeFile(deps);
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, JSON.stringify(schedule, null, 2), "utf8");
  await rename(temp, file);
  return schedule;
}

/** 计算某时区当前的星期；时区异常时按默认时区。 */
export function weekdayInTimezone(timezone: string, now = new Date()): HomeWeekday {
  const zone = isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
  const short = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: zone })
    .format(now)
    .toLowerCase()
    .slice(0, 3);
  return isHomeWeekday(short) ? short : "mon";
}

/** 当前日期应展示的主题；关闭排期时固定主首页 A《抽屉》。 */
export function themeForSchedule(schedule: HomeSchedule, weekday: HomeWeekday): HomeThemeId {
  if (!schedule.enabled) return "drawer";
  return schedule.days[weekday] ?? "drawer";
}

export async function homeToday(deps: AppDeps, now = new Date()): Promise<HomeToday> {
  const schedule = await loadHome(deps);
  const weekday = weekdayInTimezone(schedule.timezone, now);
  return {
    ...schedule,
    weekday,
    themeId: themeForSchedule(schedule, weekday),
  };
}

export async function saveHome(deps: AppDeps, input: HomeInput): Promise<HomeToday> {
  const current = await loadHome(deps);
  if (input.version !== current.version) {
    throw new HttpError(409, "home_conflict", "首页排期已被其他窗口修改，请刷新后重试");
  }
  if (typeof input.enabled !== "boolean") {
    throw new HttpError(400, "bad_request", "排期开关格式不正确");
  }
  if (!isValidTimezone(input.timezone)) {
    throw new HttpError(400, "bad_request", "时区格式不正确（例：Asia/Shanghai）");
  }
  if (!input.days || typeof input.days !== "object") {
    throw new HttpError(400, "bad_request", "一周排期格式不正确");
  }
  const days = {} as HomeScheduleDays;
  for (const day of HOME_WEEKDAYS) {
    const id = input.days[day];
    if (!isHomeThemeId(id)) throw new HttpError(400, "bad_request", `星期 ${day} 的主题不正确`);
    days[day] = id;
  }
  const next: HomeSchedule = {
    version: current.version + 1,
    enabled: input.enabled,
    timezone: input.timezone,
    days,
    updatedAt: new Date().toISOString(),
  };
  const saved = await persistHome(deps, next);
  const weekday = weekdayInTimezone(saved.timezone);
  return { ...saved, weekday, themeId: themeForSchedule(saved, weekday) };
}
