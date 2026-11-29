import { describe, expect, it } from "vitest";
import { en } from "../src/i18n/en";
import { zhCN } from "../src/i18n/zh-CN";

type Leaves = Map<string, string>;

function flatten(value: unknown, prefix = "", out: Leaves = new Map()): Leaves {
  if (typeof value === "string") {
    out.set(prefix, value);
    return out;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, prefix ? `${prefix}.${key}` : key, out);
    }
  }
  return out;
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? "").sort();
}

const zh = flatten(zhCN);
const english = flatten(en);

describe("i18n messages", () => {
  it("中英词条结构完全对齐", () => {
    expect([...english.keys()].sort()).toEqual([...zh.keys()].sort());
  });

  it("每条词条都是非空字符串", () => {
    for (const [key, value] of [...zh, ...english]) {
      expect(value.trim(), key).not.toBe("");
    }
  });

  it("同一词条的占位符完全一致", () => {
    for (const [key, value] of zh) {
      expect(placeholders(english.get(key) ?? ""), key).toEqual(placeholders(value));
    }
  });

  it("覆盖约定的命名空间", () => {
    const namespaces = new Set([...zh.keys()].map((key) => key.split(".")[0]));
    expect([...namespaces].sort()).toEqual([
      "account",
      "admin",
      "auth",
      "brand",
      "common",
      "dialog",
      "edit",
      "errors",
      "files",
      "home",
      "nav",
      "palette",
      "player",
      "preview",
      "recent",
      "settings",
      "share",
      "tasks",
      "upload",
    ]);
  });
});
