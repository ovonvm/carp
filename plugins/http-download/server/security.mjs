import dns from "node:dns";
import net from "node:net";

export class DownloadError extends Error {
  constructor(message, code = "download_error") {
    super(message);
    this.name = "DownloadError";
    this.code = code;
  }
}

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home", ".lan"];

function hostnameOf(url) {
  return String(url.hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

export function parseHttpUrl(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new DownloadError("请输入下载链接", "bad_url");
  }
  const value = raw.trim();
  if (value.length > 8192) throw new DownloadError("链接过长", "bad_url");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new DownloadError("下载链接格式不正确", "bad_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new DownloadError("只支持 http 或 https 链接", "bad_url");
  }
  if (url.username || url.password) {
    throw new DownloadError("链接里不能带账号密码", "bad_url");
  }
  if (!hostnameOf(url)) throw new DownloadError("下载链接缺少主机名", "bad_url");
  return url;
}

export function isPrivateAddress(address) {
  const raw = String(address || "").replace(/^\[|\]$/g, "").split("%")[0];
  const family = net.isIP(raw);
  if (family === 4) return isPrivateIPv4(raw);
  if (family === 6) return isPrivateIPv6(raw);
  return true;
}

function isPrivateIPv4(ip) {
  const parts = ip.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const value = ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
  const ranges = [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
    ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
    ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
    ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
  ];
  for (const [base, bits] of ranges) {
    const baseValue = base.split(".").reduce((acc, part) => ((acc << 8) + Number(part)) >>> 0, 0) >>> 0;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if ((value & mask) >>> 0 === (baseValue & mask) >>> 0) return true;
  }
  return false;
}

function ipv6ToBigInt(ip) {
  let text = String(ip || "").replace(/^\[|\]$/g, "").split("%")[0];
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = tail.split(".").map(Number);
    if (v4.length !== 4 || v4.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
    text = text.slice(0, lastColon + 1) + ((v4[0] << 8) + v4[1]).toString(16) + ":" + ((v4[2] << 8) + v4[3]).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    value = (value << 16n) + BigInt(parseInt(group, 16));
  }
  return value;
}

function inPrefix(value, base, bits) {
  const shift = BigInt(128 - bits);
  return (value >> shift) === (ipv6ToBigInt(base) >> shift);
}

function isPrivateIPv6(ip) {
  const value = ipv6ToBigInt(ip);
  if (value === null) return true;
  if (value === 0n || value === 1n) return true;
  if ((value >> 32n) === 0xffffn) {
    const v4 = [Number((value >> 24n) & 0xffn), Number((value >> 16n) & 0xffn), Number((value >> 8n) & 0xffn), Number(value & 0xffn)];
    return isPrivateIPv4(v4.join("."));
  }
  const blocked = [
    ["::", 96], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32],
    ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
  ];
  for (const [base, bits] of blocked) {
    if (inPrefix(value, base, bits)) return true;
  }
  return false;
}

export function assertHostAllowed(host, allowPrivate) {
  if (allowPrivate) return;
  const name = String(host || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (name === "localhost" || name === "localhost.localdomain" || BLOCKED_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
    throw new DownloadError("默认不允许访问本机或内网地址", "private_address");
  }
  if (net.isIP(name) && isPrivateAddress(name)) {
    throw new DownloadError("默认不允许访问内网地址", "private_address");
  }
}

export function createGuardedLookup(allowPrivate) {
  return function guardedLookup(hostname, options, callback) {
    const requested = options && typeof options === "object" ? options : {};
    dns.lookup(hostname, { ...requested, all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        callback(err);
        return;
      }
      const list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0) {
        callback(new DownloadError("域名没有可用地址", "dns_error"));
        return;
      }
      if (!allowPrivate) {
        const blocked = list.find((item) => isPrivateAddress(item.address));
        if (blocked) {
          callback(new DownloadError("域名解析到内网地址，已拒绝", "private_address"));
          return;
        }
      }
      if (requested.all) {
        callback(null, list);
      } else {
        callback(null, list[0].address, list[0].family);
      }
    });
  };
}

function sanitizeName(input) {
  let name = String(input || "").replace(/\\/g, "/");
  const slash = name.lastIndexOf("/");
  if (slash >= 0) name = name.slice(slash + 1);
  name = name
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/[. ]+$/, "")
    .trim()
    .split("")
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? "_" : ch))
    .join("");
  if (name === "" || name === "." || name === "..") name = "download";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) name = "_" + name;
  if (name.length > 180) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    name = name.slice(0, 180 - ext.length) + ext;
  }
  return name;
}

export function filenameFrom(headers, finalUrl) {
  const value = headers && typeof headers === "object" ? headers["content-disposition"] : "";
  const disposition = Array.isArray(value) ? value[0] : String(value || "");
  let candidate = "";
  const encoded = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(disposition);
  if (encoded) {
    try {
      candidate = decodeURIComponent(encoded[1].replace(/^"|"$/g, ""));
    } catch {
      candidate = "";
    }
  }
  if (!candidate) {
    const plain = /filename\s*=\s*("([^"]*)"|([^;]*))/i.exec(disposition);
    candidate = plain ? String(plain[2] ?? plain[3] ?? "").trim() : "";
    if (candidate.slice(0, 2) === "??" && candidate.slice(-2) === "??") candidate = "";
  }
  if (!candidate) {
    try {
      const url = new URL(finalUrl);
      candidate = decodeURIComponent(url.pathname.split("/").pop() || "");
    } catch {
      candidate = "";
    }
  }
  return sanitizeName(candidate);
}
