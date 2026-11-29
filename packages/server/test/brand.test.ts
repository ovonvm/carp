import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/config.js";
import type { AppDeps } from "../src/context.js";
import {
  defaultBrand,
  loadBrand,
  readI18nOverride,
  resetBrand,
  updateBrandMeta,
} from "../src/brand.js";

let dir: string;
let deps: AppDeps;
let warn: ReturnType<typeof vi.fn>;

function brandPath(): string {
  return path.join(dir, "brand", "brand.json");
}

function overridePath(): string {
  return path.join(dir, "brand", "i18n-override.json");
}

async function writeBrandJson(): Promise<void> {
  const stored: Record<string, unknown> = { ...defaultBrand(deps) };
  delete stored.i18nOverride;
  await mkdir(path.join(dir, "brand"), { recursive: true });
  await writeFile(brandPath(), `${JSON.stringify(stored, null, 2)}\n`, "utf8");
}

async function writeOverride(value: unknown): Promise<void> {
  await mkdir(path.join(dir, "brand"), { recursive: true });
  await writeFile(overridePath(), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "carp2-brand-"));
  warn = vi.fn();
  deps = {
    config: defaultConfig(),
    dataDir: dir,
    log: {
      debug: () => undefined,
      info: () => undefined,
      warn,
      error: () => undefined,
      child() {
        return this;
      },
    },
  } as unknown as AppDeps;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("品牌词条覆盖", () => {
  it("没有品牌文件时返回默认品牌且覆盖为空", async () => {
    expect(await readI18nOverride(deps)).toEqual({});
    const brand = await loadBrand(deps);
    expect(brand.siteName.zh).toBe("本站");
    expect(brand.i18nOverride).toEqual({});
  });

  it("读取合法覆盖并合并进品牌数据", async () => {
    await writeOverride({ "zh-CN": { "nav.files": "文件库" }, en: { "nav.files": "Files" } });
    const brand = await loadBrand(deps);
    expect(brand.i18nOverride).toEqual({
      "zh-CN": { "nav.files": "文件库" },
      en: { "nav.files": "Files" },
    });
  });

  it("非法 JSON 与非法结构都降级为空并记 warn", async () => {
    await mkdir(path.join(dir, "brand"), { recursive: true });
    await writeFile(overridePath(), "{not json", "utf8");
    expect(await readI18nOverride(deps)).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);

    await writeOverride({ "zh-CN": { "nav.files": 42 } });
    expect(await readI18nOverride(deps)).toEqual({});
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("旧版 brand.json 没有 i18nOverride 也能加载，且缓存命中时仍重读覆盖", async () => {
    await writeBrandJson();
    const first = await loadBrand(deps);
    expect(first.version).toBe(1);
    expect(first.i18nOverride).toEqual({});

    await writeOverride({ en: { "nav.files": "Files" } });
    const second = await loadBrand(deps);
    expect(second.i18nOverride).toEqual({ en: { "nav.files": "Files" } });
  });

  it("保存品牌元数据不写 i18nOverride，但保留覆盖", async () => {
    await writeBrandJson();
    await writeOverride({ "zh-CN": { "nav.files": "文件库" } });
    const current = await loadBrand(deps);
    const saved = await updateBrandMeta(deps, {
      version: current.version,
      siteName: { zh: "我的网盘", en: "My Drive" },
      tagline: { zh: "副标题", en: "Tagline" },
      footer: "页脚",
      accent: "teal",
      colorMode: "dark",
    });

    expect(saved.i18nOverride).toEqual({ "zh-CN": { "nav.files": "文件库" } });
    expect(saved.siteName.zh).toBe("我的网盘");
    const raw = JSON.parse(await readFile(brandPath(), "utf8")) as Record<string, unknown>;
    expect(raw.i18nOverride).toBeUndefined();
    expect(raw.siteName).toEqual({ zh: "我的网盘", en: "My Drive" });
    const reloaded = await loadBrand(deps);
    expect(reloaded.i18nOverride).toEqual({ "zh-CN": { "nav.files": "文件库" } });
  });

  it("恢复默认品牌时保留部署方的词条覆盖", async () => {
    await writeBrandJson();
    await writeOverride({ en: { "nav.files": "Files" } });
    await loadBrand(deps);

    const brand = await resetBrand(deps);
    expect(brand.siteName.zh).toBe("本站");
    expect(brand.i18nOverride).toEqual({ en: { "nav.files": "Files" } });
    await expect(readFile(brandPath(), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    const raw = JSON.parse(await readFile(overridePath(), "utf8")) as Record<string, unknown>;
    expect(raw).toEqual({ en: { "nav.files": "Files" } });
  });
  it("允许站点名、副标题与页脚为空，并保存合法外链", async () => {
    await writeBrandJson();
    const current = await loadBrand(deps);
    const saved = await updateBrandMeta(deps, {
      version: current.version,
      siteName: { zh: "", en: "" },
      tagline: { zh: "", en: "" },
      footer: "",
      footerEn: "",
      footerLinks: [
        { label: " 官网 ", url: "https://example.com" },
        { label: "", url: "http://ok.test" },
      ],
      accent: "blue",
      colorMode: "system",
    });

    expect(saved.siteName).toEqual({ zh: "", en: "" });
    expect(saved.tagline).toEqual({ zh: "", en: "" });
    expect(saved.footer).toBe("");
    expect(saved.footerLinks).toEqual([
      { label: "官网", url: "https://example.com" },
      { label: "", url: "http://ok.test" },
    ]);
  });

  it("拒绝非 http/https 的页脚外链", async () => {
    await writeBrandJson();
    const current = await loadBrand(deps);
    await expect(
      updateBrandMeta(deps, {
        version: current.version,
        siteName: { zh: "carp2", en: "carp2" },
        tagline: { zh: "", en: "" },
        footer: "",
        accent: "blue",
        colorMode: "system",
        footerLinks: [{ label: "bad", url: "javascript:alert(1)" }],
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("旧版 brand.json 缺少页脚与外链字段时补空值", async () => {
    await writeBrandJson();
    const raw = JSON.parse(await readFile(brandPath(), "utf8")) as Record<string, unknown>;
    delete raw.footer;
    delete raw.footerEn;
    delete raw.footerLinks;
    await writeFile(brandPath(), `${JSON.stringify(raw, null, 2)}\n`, "utf8");
    const brand = await loadBrand(deps);
    expect(brand.footer).toBe("");
    expect(brand.footerEn).toBe("");
    expect(brand.footerLinks).toEqual([]);
  });
});
