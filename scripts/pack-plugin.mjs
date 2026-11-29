#!/usr/bin/env node
/**
 * 把 plugins/<id> 打成可分发的 zip（根目录含 plugin.json / client / server）。
 * 用法：node scripts/pack-plugin.mjs <id> [outFile]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const id = process.argv[2];
if (!id) {
  console.error("用法：node scripts/pack-plugin.mjs <id> [outFile]");
  process.exit(1);
}
const dir = path.join(ROOT, "plugins", id);
if (!existsSync(path.join(dir, "plugin.json"))) {
  console.error(`插件不存在或缺少 plugin.json：${dir}`);
  process.exit(1);
}
const manifest = JSON.parse(readFileSync(path.join(dir, "plugin.json"), "utf8"));
const version = manifest.version ?? "0.0.0";
const outDir = path.join(ROOT, "dist", "plugins");
mkdirSync(outDir, { recursive: true });
const outFile = path.resolve(ROOT, process.argv[3] ?? path.join("dist", "plugins", `${id}-${version}.zip`));
rmSync(outFile, { force: true });
const entries = ["plugin.json"];
for (const name of ["client", "server", "assets"]) {
  if (existsSync(path.join(dir, name))) entries.push(name);
}
execFileSync("tar", ["-a", "-c", "-f", outFile, "-C", dir, ...entries], { stdio: "inherit" });
console.log(`已生成：${outFile} (${statSync(outFile).size} 字节)`);
