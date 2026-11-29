import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;

function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(input: string): Buffer {
  const clean = input.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error("无效的 TOTP secret");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpCode(secret: string, counter: number): string {
  const key = base32Decode(secret);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", key).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export interface TotpVerification {
  ok: boolean;
  counter: number;
}

/** ±1 个 30 秒窗口；要求 counter > lastCounter 防重放。 */
export function verifyTotp(secret: string, token: string, lastCounter = 0): TotpVerification {
  const clean = token.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return { ok: false, counter: 0 };
  const current = Math.floor(Date.now() / 1000 / TOTP_PERIOD_SECONDS);
  for (const offset of [0, -1, 1]) {
    const counter = current + offset;
    if (counter <= lastCounter) continue;
    const expected = totpCode(secret, counter);
    const a = Buffer.from(expected);
    const b = Buffer.from(clean);
    if (a.length === b.length && timingSafeEqual(a, b)) return { ok: true, counter };
  }
  return { ok: false, counter: 0 };
}

export function buildOtpauthUrl(issuer: string, account: string, secret: string): string {
  const label = `${issuer}:${account}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: "6",
    period: "30",
  });
  return `otpauth://totp/${encodeURIComponent(label)}?${params.toString()}`;
}

function deriveKey(secretKey: string): Buffer {
  return createHash("sha256").update(secretKey).digest();
}

/** AES-256-GCM 封装 TOTP secret，格式 v1.iv.tag.data（base64url）。 */
export function sealTotpSecret(secret: string, secretKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secretKey), iv);
  const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), data.toString("base64url")].join(".");
}

export function openTotpSecret(sealed: string, secretKey: string): string {
  const [version, ivPart, tagPart, dataPart] = sealed.split(".");
  if (version !== "v1" || !ivPart || !tagPart || !dataPart) throw new Error("TOTP secret 格式无效");
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(secretKey), Buffer.from(ivPart, "base64url"));
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(dataPart, "base64url")), decipher.final()]).toString("utf8");
}

function normalizeRecoveryCode(code: string): string {
  return code.replace(/[\s-]/g, "").toUpperCase();
}

function recoveryDigest(code: string, secretKey: string): string {
  return createHmac("sha256", deriveKey(secretKey))
    .update(normalizeRecoveryCode(code))
    .digest("hex");
}

/** 生成 10 个一次恢复码，并返回用于入库的 JSON（只存 HMAC）。 */
export function generateRecoveryCodes(secretKey: string): { codes: string[]; hashes: string[] } {
  const codes: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const raw = randomBytes(5).toString("hex").toUpperCase();
    const code = `${raw.slice(0, 5)}-${raw.slice(5)}`;
    codes.push(code);
    hashes.push(recoveryDigest(code, secretKey));
  }
  return { codes, hashes };
}

/** 命中则返回剩余恢复码 JSON；否则 null。 */
export function consumeRecoveryCode(
  recoveryJson: string | null | undefined,
  code: string,
  secretKey: string,
): string | null {
  if (!recoveryJson) return null;
  let hashes: string[];
  try {
    const parsed = JSON.parse(recoveryJson);
    if (!Array.isArray(parsed)) return null;
    hashes = parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return null;
  }
  const digest = recoveryDigest(code, secretKey);
  const index = hashes.findIndex((hash) => {
    const a = Buffer.from(hash);
    const b = Buffer.from(digest);
    return a.length === b.length && timingSafeEqual(a, b);
  });
  if (index < 0) return null;
  hashes.splice(index, 1);
  return JSON.stringify(hashes);
}
