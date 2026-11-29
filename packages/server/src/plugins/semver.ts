/** 极简 semver：只覆盖插件清单需要的「解析、比较、范围判断」。 */

export interface Semver {
  major: number;
  minor: number;
  patch: number;
}

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/;
const RANGE_TOKEN_RE = /^(\^|~|>=|<=|>|<|=)?(\d+)\.(\d+)\.(\d+)$/;

export function parseSemver(value: string): Semver | null {
  const match = VERSION_RE.exec(value.trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function compareSemver(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

export function isValidRange(range: string): boolean {
  const text = range.trim();
  if (!text) return false;
  const tokens = text.split(/\s+/);
  return tokens.every((token) => RANGE_TOKEN_RE.test(token) || token === "*");
}

/** 空格分隔的多个条件按 AND 处理；支持 ^ 与 ~ 的常见语义。 */
export function satisfiesRange(version: string, range: string): boolean {
  const target = parseSemver(version);
  if (!target) return false;
  const tokens = range.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  for (const token of tokens) {
    if (token === "*") continue;
    const match = RANGE_TOKEN_RE.exec(token);
    if (!match) return false;
    const op = match[1] ?? "=";
    const bound = parseSemver(`${match[2]}.${match[3]}.${match[4]}`);
    if (!bound) return false;
    if (op === ">=" && compareSemver(target, bound) < 0) return false;
    if (op === "<=" && compareSemver(target, bound) > 0) return false;
    if (op === ">" && compareSemver(target, bound) <= 0) return false;
    if (op === "<" && compareSemver(target, bound) >= 0) return false;
    if (op === "=" && compareSemver(target, bound) !== 0) return false;
    if (op === "~") {
      if (compareSemver(target, bound) < 0) return false;
      if (target.major !== bound.major || target.minor !== bound.minor) return false;
    }
    if (op === "^") {
      if (compareSemver(target, bound) < 0) return false;
      const limit =
        bound.major > 0
          ? { major: bound.major + 1, minor: 0, patch: 0 }
          : bound.minor > 0
            ? { major: 0, minor: bound.minor + 1, patch: 0 }
            : { major: 0, minor: 0, patch: bound.patch + 1 };
      if (compareSemver(target, limit) >= 0) return false;
    }
  }
  return true;
}
