import type { DatabaseSync } from "node:sqlite";
import { getSetting, setSetting } from "../db/seed.js";

/** 每个插件独立的侧栏显示开关；存插件 id 数组。 */
const VISIBLE_KEY = "plugins.sidebarVisibleIds";
/** 旧版全局开关，仅用于迁移：true 时把当前有侧栏入口的插件视为全部可见。 */
const LEGACY_KEY = "plugins.sidebarVisible";
/** 侧栏插件排序；存插件 id 数组（可拖拽调整）。 */
const ORDER_KEY = "plugins.sidebarOrder";

export interface SidebarCandidate {
  id: string;
  sidebar: boolean;
}

export function readSidebarVisibleIds(db: DatabaseSync, candidates: SidebarCandidate[]): Set<string> {
  const raw = getSetting(db, VISIBLE_KEY);
  if (raw !== null) {
    try {
      const value: unknown = JSON.parse(raw);
      if (Array.isArray(value)) {
        return new Set(value.filter((item): item is string => typeof item === "string"));
      }
    } catch {
      // 配置损坏时按“全部隐藏”处理，避免把错误数据当成可见列表。
    }
    return new Set();
  }
  if (getSetting(db, LEGACY_KEY) === "true") {
    return new Set(candidates.filter((item) => item.sidebar).map((item) => item.id));
  }
  return new Set();
}

export function writeSidebarVisibleIds(db: DatabaseSync, ids: Iterable<string>): void {
  setSetting(db, VISIBLE_KEY, JSON.stringify([...new Set(ids)].sort()));
}

/** 启用插件时自动打开侧栏入口；返回是否新增。 */
export function ensureSidebarVisible(db: DatabaseSync, candidates: SidebarCandidate[], id: string): boolean {
  if (!candidates.some((item) => item.id === id && item.sidebar)) return false;
  const ids = readSidebarVisibleIds(db, candidates);
  if (ids.has(id)) return false;
  ids.add(id);
  writeSidebarVisibleIds(db, ids);
  return true;
}

/** 读取侧栏顺序：已保存的顺序优先，未知/缺失的候选按原顺序补在后面。 */
export function readSidebarOrder(db: DatabaseSync, candidates: SidebarCandidate[]): string[] {
  const known = new Set(candidates.map((item) => item.id));
  let saved: string[] = [];
  const raw = getSetting(db, ORDER_KEY);
  if (raw !== null) {
    try {
      const value: unknown = JSON.parse(raw);
      if (Array.isArray(value)) {
        saved = value.filter((item): item is string => typeof item === "string" && known.has(item));
      }
    } catch {
      saved = [];
    }
  }
  const seen = new Set(saved);
  return [...saved, ...candidates.map((item) => item.id).filter((id) => !seen.has(id))];
}

export function writeSidebarOrder(db: DatabaseSync, ids: Iterable<string>): void {
  setSetting(db, ORDER_KEY, JSON.stringify([...new Set(ids)]));
}
