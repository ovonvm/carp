import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const viewerPages = [
  "plugins/preview-common/text/client/viewer.html",
  "plugins/preview-common/archive/client/viewer.html",
  "plugins/preview-common/office/client/viewer.html",
  "plugins/preview-common/extra/client/viewer.html",
];

describe("preview-common viewer shells", () => {
  it.each(viewerPages)("%s 保留可绑定的关闭按钮", (relative) => {
    const html = fs.readFileSync(path.resolve(relative), "utf8");
    expect(html).toContain('id="close"');
    expect(html).toContain('type="button"');
  });
});
