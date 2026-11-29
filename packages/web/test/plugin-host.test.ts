import { describe, expect, it } from "vitest";
import { isModuleClientEntry } from "../src/plugins/host";

describe("isModuleClientEntry", () => {
  it("识别 JS 模块入口", () => {
    expect(isModuleClientEntry("/plugin-client/hello/client/index.mjs?v=1.2.0")).toBe(true);
    expect(isModuleClientEntry("/plugin-client/demo/client/app.js?x=1")).toBe(true);
    expect(isModuleClientEntry("https://example.com/plugin/main.JS")).toBe(true);
  });

  it("把 HTML 页面入口视为 iframe 页面而非模块", () => {
    expect(isModuleClientEntry("/plugin-client/http-download/client/index.html?v=0.1.2")).toBe(false);
    expect(isModuleClientEntry("/plugin-client/qbt-download/client/index.html?v=1.0.1")).toBe(false);
    expect(isModuleClientEntry("/plugin-client/file-organizer/client/index.HTML")).toBe(false);
  });

  it("无扩展名或其它扩展名不当作模块", () => {
    expect(isModuleClientEntry("/plugin-client/demo/client/app")).toBe(false);
    expect(isModuleClientEntry("/plugin-client/demo/client/app.css")).toBe(false);
  });
});
