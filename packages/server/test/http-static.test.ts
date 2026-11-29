import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { sendIndexHtml } from "../src/http/static.js";

function fakeResponse(): { res: ServerResponse; body: () => string } {
  let output = "";
  const res = {
    writeHead() {},
    end(value?: string | Buffer) {
      if (value) output = Buffer.isBuffer(value) ? value.toString("utf8") : value;
    },
  } as unknown as ServerResponse;
  return { res, body: () => output };
}

describe("sendIndexHtml 分享 sid 注入", () => {
  it("把 </script> 等序列转义，不能闭合内联脚本", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "carp2-static-"));
    const file = path.join(dir, "index.html");
    await writeFile(file, "<!doctype html><html><head></head><body></body></html>", "utf8");
    try {
      const { res, body } = fakeResponse();
      const payload = '</script><script src=/api/s/abc/raw></script>';
      await sendIndexHtml({ method: "GET" } as IncomingMessage, res, file, {}, "nonce", {
        shareSid: payload,
      });
      const html = body();
      expect(html).toContain("window.__CARP2_SHARE_SID__=");
      expect(html).toContain("\\u003c/script\\u003e");
      expect(html).not.toContain(payload);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
