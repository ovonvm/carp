import { describe, expect, it } from "vitest";
import { ConfigSchema, defaultConfig } from "../src/config.js";

describe("Config", () => {
  it("默认值符合已确认决策", () => {
    const config = defaultConfig();
    expect(config.version).toBe(1);
    expect(config.server.host).toBe("127.0.0.1");
    expect(config.server.port).toBe(9012);
    expect(config.server.portFallback).toBe(9013);
    expect(config.site.language).toBe("zh-CN");
    expect(config.site.themeColor).toBe("violet");
    expect(config.site.colorMode).toBe("system");
    expect(config.limits.quotaPerUser).toBe(1024 ** 3);
    expect(config.limits.maxUploadSize).toBe(1024 ** 3);
    expect(config.security.sessionTtlMs).toBe(7 * 24 * 60 * 60 * 1000);
    expect(config.security.allowRegistration).toBe(false);
    expect(config.share.defaultExpireDays).toBe(7);
    expect(config.share.defaultAllowDownload).toBe(true);
  });

  it("部分字段缺失时用默认值补齐", () => {
    const parsed = ConfigSchema.parse({ version: 1, server: { port: 9000 } });
    expect(parsed.server.port).toBe(9000);
    expect(parsed.server.host).toBe("127.0.0.1");
    expect(parsed.site.themeColor).toBe("violet");
  });

  it("忽略旧版媒体配置字段", () => {
    const parsed = ConfigSchema.parse({
      version: 1,
      limits: { cacheQuotaBytes: 123 },
      media: { enabled: true, cacheQuotaBytes: 456 },
    });
    expect(parsed.limits.quotaPerUser).toBe(1024 ** 3);
    expect("media" in parsed).toBe(false);
    expect("cacheQuotaBytes" in parsed.limits).toBe(false);
  });

  it("拒绝非法端口与未知主题色", () => {
    expect(ConfigSchema.safeParse({ version: 1, server: { port: 0 } }).success).toBe(false);
    expect(
      ConfigSchema.safeParse({ version: 1, site: { themeColor: "magenta" } }).success,
    ).toBe(false);
  });
});
