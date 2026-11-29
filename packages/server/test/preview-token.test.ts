import { describe, expect, it } from "vitest";
import { PREVIEW_TOKEN_TTL_MS, signPreviewToken, verifyPreviewToken } from "../src/preview/token.js";

const secret = "test-secret-please-change-0123456789";

describe("预览令牌", () => {
  it("签名后可验证并还原 payload", () => {
    const token = signPreviewToken(secret, { u: 7, p: "videos/a.mp4", k: "abc", m: "file" });
    const payload = verifyPreviewToken(secret, token);
    expect(payload?.u).toBe(7);
    expect(payload?.p).toBe("videos/a.mp4");
    expect(payload?.m).toBe("file");
    expect(payload?.exp).toBeGreaterThan(Date.now() + PREVIEW_TOKEN_TTL_MS - 60_000);
  });

  it("篡改内容或换密钥都会失败", () => {
    const token = signPreviewToken(secret, { u: 1, p: "a.mp4", k: "", m: "direct" });
    const [body, sig] = token.split(".");
    const tampered = Buffer.from(
      JSON.stringify({ u: 2, p: "a.mp4", k: "", m: "direct", exp: Date.now() + 1000 }),
    ).toString("base64url");
    expect(verifyPreviewToken(secret, `${tampered}.${sig}`)).toBeNull();
    expect(verifyPreviewToken("another-secret", token)).toBeNull();
    expect(verifyPreviewToken(secret, `${body ?? ""}.bad`)).toBeNull();
  });

  it("过期令牌不可用", () => {
    const token = signPreviewToken(secret, { u: 1, p: "a.mp4", k: "", m: "direct" }, -1000);
    expect(verifyPreviewToken(secret, token)).toBeNull();
  });
});
