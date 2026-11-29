#!/usr/bin/env node
/**
 * carp2 发布包构建脚本。
 *
 * 用法：
 *   node scripts/build-release.mjs --platform win --arch x64
 *   node scripts/build-release.mjs --platform linux --arch x64
 *   node scripts/build-release.mjs --platform linux --arch arm64 --node-bin /usr/local/bin/node
 *   node scripts/build-release.mjs --platform linux --arch x64 --variant core
 *   SKIP_BUILD=1 node scripts/build-release.mjs --platform win
 *
 * 产物：
 *   dist/carp2-<version>-<platform>-<arch>-full.zip|tar.gz
 *   dist/carp2-<version>-<platform>-<arch>-core.zip|tar.gz
 *   dist/carp2-plugins-<version>.zip
 *
 * 约定：
 * - full 含内置插件，core 不含；独立的 plugins 包用来给 core 补插件。
 * - 不给发布包放源码、测试、开发数据与内部文档。
 * - Linux 包内的 install.sh 由 tar-perms.mjs 修正为可执行。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { normalizeTarGz } from "./tar-perms.mjs";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
const VERSION = pkg.version;

function arg(name, fallback = "") {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

const platform = arg("platform", process.platform === "win32" ? "win" : "linux");
const arch = arg("arch", "x64");
const variantArg = arg("variant", "both");
const nodeBinArg = arg("node-bin", "");
if (!["win", "linux"].includes(platform)) {
  console.error(`不支持的 platform: ${platform}`);
  process.exit(1);
}
if (platform === "win" && arch !== "x64") {
  console.error("Windows 目前只构建 x64");
  process.exit(1);
}
if (!["x64", "arm64"].includes(arch)) {
  console.error(`不支持的 arch: ${arch}`);
  process.exit(1);
}
const variants =
  variantArg === "both" ? ["full", "core"] : [variantArg];
if (!variants.every((v) => v === "full" || v === "core")) {
  console.error(`不支持的 variant: ${variantArg}（full / core / both）`);
  process.exit(1);
}

const tools = process.env.CARP2_TOOLS_DIR ?? path.resolve(ROOT, "..", "tools");
const deployDir = path.join(ROOT, "dist", `.deploy-${platform}-${arch}`);
const pluginStageName = `carp2-plugins-${VERSION}`;
const pluginStage = path.join(ROOT, "dist", pluginStageName);

function run(cmd, args, opts = {}) {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
    ...opts,
  });
  if (result.status !== 0) {
    throw new Error(`命令失败（exit ${result.status}）：${cmd} ${args.join(" ")}`);
  }
}

function normalizeShellText(file) {
  const raw = readFileSync(file, "utf8");
  const normalized = raw.replace(/\r\n?/g, "\n");
  if (normalized !== raw) writeFileSync(file, normalized);
}

function copyFile(src, dst, mode) {
  mkdirSync(path.dirname(dst), { recursive: true });
  cpSync(src, dst);
  if (mode) {
    try {
      execFileSync("chmod", ["755", dst]);
    } catch {
      // Windows 上忽略；Linux tar 由 normalizeTarGz 修正权限。
    }
  }
}

function copyDir(src, dst) {
  mkdirSync(dst, { recursive: true });
  cpSync(src, dst, { recursive: true });
}

function zipDir(dir, archive) {
  // 用宿主机可用的压缩器；插件 zip 跨平台共享，格式只需是有效 zip。
  if (process.platform === "win32") {
    const psDir = dir.replace(/'/g, "''");
    const psZip = archive.replace(/'/g, "''");
    run("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference='Stop'; Compress-Archive -Path '${psDir}\\*' -DestinationPath '${psZip}' -CompressionLevel Optimal -Force`,
    ]);
  } else {
    run("zip", ["-qr", archive, "."], { cwd: dir });
  }
}

function sizeOf(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += sizeOf(full);
    else if (entry.isFile()) total += statSync(full).size;
  }
  return total;
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function resolveNodeBin() {
  if (nodeBinArg) {
    if (!existsSync(nodeBinArg)) {
      throw new Error(`--node-bin 不存在：${nodeBinArg}`);
    }
    return nodeBinArg;
  }
  if (platform === "win") {
    const winNode = path.join(tools, "node", "node.exe");
    if (!existsSync(winNode)) throw new Error(`缺少 Windows Node：${winNode}`);
    return winNode;
  }
  const candidates = [
    path.join(tools, "release", `linux-${arch}`, "node"),
    path.join(tools, "release", "linux", "node"),
  ];
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(
      `缺少 Linux ${arch} Node 运行时；请用 --node-bin 指定（例如 CI 的 $(which node)）`,
    );
  }
  return found;
}

function copyPluginTree(srcDir, dstDir) {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const name = entry.name;
    if (name === "src" || name === "node_modules" || name === ".git") continue;
    if (/\.(?:ts|map)$/.test(name) || name === ".DS_Store") continue;
    const srcPath = path.join(srcDir, name);
    const dstPath = path.join(dstDir, name);
    if (entry.isDirectory()) copyPluginTree(srcPath, dstPath);
    else if (entry.isFile()) copyFile(srcPath, dstPath);
  }
}

// 插件目录不是固定白名单：preview-common 这类插件把 viewer 放在
// archive/office/text/extra 等子目录里，必须递归复制，否则运行时会报
// client/viewer.html ENOENT。
function copyPlugins(destPlugins) {
  const pluginsRoot = path.join(ROOT, "plugins");
  if (!existsSync(pluginsRoot)) return;
  for (const entry of readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const srcDir = path.join(pluginsRoot, entry.name);
    if (!existsSync(path.join(srcDir, "plugin.json"))) continue;
    copyPluginTree(srcDir, path.join(destPlugins, entry.name));
  }
}

function seedPlugins(destPlugins, variant) {
  if (variant === "full") {
    copyPlugins(destPlugins);
    return;
  }
  writeFileSync(
    path.join(destPlugins, "README.md"),
    [
      "此核心包不包含插件。",
      "",
      `安装插件：把 carp2-plugins-${VERSION}.zip 里的 plugins/ 内容解压到本目录（保持 plugins/<插件 id>/ 结构），再重启。`,
      "已经初始化过的安装：复制后重启，到「设置 → 插件」里启用需要的插件。",
      "",
    ].join("\n"),
  );
}

function ensureArgon2(stage) {
  const packageName =
    platform === "win"
      ? "argon2-win32-x64-msvc"
      : `argon2-linux-${arch}-gnu`;
  const target = path.join(stage, "app", "server", "node_modules", "@node-rs", packageName);
  if (existsSync(target)) return;
  mkdirSync(target, { recursive: true });

  const pnpmCopy = path.join(
    ROOT,
    "node_modules",
    ".pnpm",
    `@node-rs+${packageName}@2.2.2`,
    "node_modules",
    "@node-rs",
    packageName,
  );
  if (existsSync(pnpmCopy)) {
    copyDir(pnpmCopy, target);
    return;
  }

  // 旧构建机的离线兜底：Linux x64 的 tgz 只覆盖 x64。
  if (platform === "linux" && arch === "x64") {
    const tgz = path.join(tools, "downloads", "release", "npm", "node-rs-argon2-linux-x64-gnu-2.2.2.tgz");
    if (existsSync(tgz)) {
      run("tar", ["-xzf", tgz, "-C", target, "--strip-components=1"]);
      return;
    }
  }

  throw new Error(
    `缺少目标平台原生包 @node-rs/${packageName}；请在 ${platform}-${arch} 上重新 pnpm install/deploy`,
  );
}

function stripDevFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) stripDevFiles(abs);
    else if (/\.d\.ts$|\.d\.ts\.map$|\.js\.map$|\.tsbuildinfo$/.test(entry.name)) rmSync(abs, { force: true });
  }
}

function pruneStaleServerDist() {
  const dist = path.join(ROOT, "packages", "server", "dist");
  const src = path.join(ROOT, "packages", "server", "src");
  const exts = [".js", ".d.ts", ".js.map", ".d.ts.map"];
  const prune = (rel, sourceRel) => {
    if (existsSync(path.join(src, sourceRel))) return;
    for (const ext of exts) rmSync(path.join(dist, rel + ext), { force: true });
  };
  // M7 已经把主站媒体管线迁到插件；旧 dist 里残留的模块不能进入发布包。
  if (!existsSync(path.join(src, "media"))) rmSync(path.join(dist, "media"), { recursive: true, force: true });
  prune("routes/media", "routes/media.ts");
  prune("jobs/handlers/transcode", "jobs/handlers/transcode.ts");
  prune("jobs/handlers/convert", "jobs/handlers/convert.ts");
}

function createStage(variant) {
  pruneStaleServerDist();
  const stageName = `carp2-${VERSION}-${platform}-${arch}-${variant}`;
  const stage = path.join(ROOT, "dist", stageName);
  console.log(`\n[carp2] 构建 ${stageName}`);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  // 1) 服务端生产依赖 + 包清单
  mkdirSync(path.join(stage, "app", "server"), { recursive: true });
  copyDir(path.join(deployDir, "node_modules"), path.join(stage, "app", "server", "node_modules"));
  copyFile(path.join(ROOT, "packages", "server", "package.json"), path.join(stage, "app", "server", "package.json"));

  // 2) 服务端编译产物（不含 web）
  for (const entry of readdirSync(path.join(ROOT, "packages", "server", "dist"), { withFileTypes: true })) {
    if (entry.name === "web") continue;
    const src = path.join(ROOT, "packages", "server", "dist", entry.name);
    const dst = path.join(stage, "app", "server", entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else copyFile(src, dst);
  }

  // 3) 前端产物
  copyDir(path.join(ROOT, "packages", "server", "dist", "web"), path.join(stage, "app", "web"));

  // 4) 目标平台 Node 运行时
  const nodeBin = resolveNodeBin();
  copyFile(
    nodeBin,
    path.join(stage, "runtime", platform === "win" ? "win" : "linux", platform === "win" ? "node.exe" : "node"),
    true,
  );

  // 5) 插件（full 带，core 不带）
  mkdirSync(path.join(stage, "plugins"), { recursive: true });
  seedPlugins(path.join(stage, "plugins"), variant);

  // 6) 启停脚本、安装器、版本、架构、文档
  copyFile(path.join(ROOT, "start.bat"), path.join(stage, "start.bat"));
  copyFile(path.join(ROOT, "start.sh"), path.join(stage, "start.sh"), true);
  normalizeShellText(path.join(stage, "start.sh"));
  if (platform === "linux") {
    copyFile(path.join(ROOT, "install.sh"), path.join(stage, "install.sh"), true);
    normalizeShellText(path.join(stage, "install.sh"));
    copyFile(path.join(ROOT, "scripts", "carp2"), path.join(stage, "carp2"), true);
    normalizeShellText(path.join(stage, "carp2"));
  }
  writeFileSync(path.join(stage, "VERSION"), `${VERSION}\n`);
  writeFileSync(path.join(stage, "ARCH"), `${arch}\n`);
  if (existsSync(path.join(ROOT, "LICENSE"))) copyFile(path.join(ROOT, "LICENSE"), path.join(stage, "LICENSE"));
  copyFile(path.join(ROOT, "README.md"), path.join(stage, "README.md"));
  const notices = path.join(ROOT, "THIRD-PARTY-NOTICES.md");
  if (existsSync(notices)) copyFile(notices, path.join(stage, "THIRD-PARTY-NOTICES.md"));

  // 7) 空数据目录占位（Linux install.sh 会使用独立数据目录）
  for (const dir of ["data", "file"]) {
    mkdirSync(path.join(stage, dir), { recursive: true });
    writeFileSync(path.join(stage, dir, ".keep"), "");
  }

  // 8) 目标平台原生依赖
  ensureArgon2(stage);

  // 9) 清掉类型声明、sourcemap、源码
  stripDevFiles(path.join(stage, "app/server"));
  for (const junk of ["app/server/src", "app/server/test", "app/server/tsconfig.json"]) {
    rmSync(path.join(stage, junk), { recursive: true, force: true });
  }
  // pnpm deploy 会把 workspace 自身复制进 .pnpm；服务端入口已直接使用 app/server，
  // 这份 @carp2/server 副本只带源码，删除以缩小包且避免源码进入发布包。
  const workspaceCopies = path.join(
    stage,
    "app",
    "server",
    "node_modules",
    ".pnpm",
    "node_modules",
    "@carp2",
  );
  rmSync(path.join(workspaceCopies, "server"), { recursive: true, force: true });
  rmSync(path.join(workspaceCopies, "shared", "src"), { recursive: true, force: true });
  stripDevFiles(path.join(workspaceCopies, "shared"));
  // pnpm deploy 会在 @carp2/shared/dist 里留下 .tsbuildinfo；node_modules 被 stripDevFiles 跳过。
  function stripBuildInfo(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) stripBuildInfo(abs);
      else if (entry.name.endsWith(".tsbuildinfo")) rmSync(abs, { force: true });
    }
  }
  stripBuildInfo(path.join(stage, "app", "server"));

  // 10) 打包 + 校验
  const outBase = path.join(ROOT, "dist", stageName);
  const outBaseRel = `dist/${stageName}`;
  if (platform === "win") {
    zipDir(stage, `${outBase}.zip`);
  } else {
    run("tar", ["-czf", `${outBaseRel}.tar.gz`, "-C", "dist", stageName]);
    const fixed = normalizeTarGz(`${outBase}.tar.gz`);
    console.log(`  perms: 已修正 ${fixed.changed} 个条目（start.sh / install.sh / node 可执行）`);
  }
  const archive = platform === "win" ? `${outBase}.zip` : `${outBase}.tar.gz`;
  writeFileSync(`${outBase}.sha256`, `${sha256(archive)}  ${path.basename(archive)}\n`);
  console.log(`  ${path.basename(archive)}  ${(sizeOf(stage) / 1024 / 1024).toFixed(1)} MB`);
  return { stage, stageName, archive };
}

if (process.env.SKIP_BUILD !== "1") {
  run(path.basename(process.execPath), ["scripts/build-plugins.mjs"], { env: { ...process.env } });
  const buildEnv = { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--max-old-space-size=1536" };
  for (const filter of ["@carp2/shared", "@carp2/server", "@carp2/web"]) {
    run("pnpm", ["--filter", filter, "run", "build"], { env: buildEnv });
  }
}

if (!existsSync(path.join(ROOT, "packages", "server", "dist", "index.js"))) {
  console.error("服务端未构建：缺少 packages/server/dist/index.js");
  process.exit(1);
}
if (!existsSync(path.join(ROOT, "packages", "server", "dist", "web", "index.html"))) {
  console.error("前端未构建：缺少 packages/server/dist/web/index.html");
  process.exit(1);
}

rmSync(deployDir, { recursive: true, force: true });
console.log(`\n[carp2] 部署生产依赖 ${platform}-${arch}`);
run("pnpm", ["--filter", "@carp2/server", "deploy", "--prod", "--legacy", deployDir]);

const built = variants.map(createStage);
rmSync(deployDir, { recursive: true, force: true });

// 独立插件包（平台无关，给 core 补插件）
console.log(`\n[carp2] 构建 ${pluginStageName}`);
rmSync(pluginStage, { recursive: true, force: true });
mkdirSync(path.join(pluginStage, "plugins"), { recursive: true });
copyPlugins(path.join(pluginStage, "plugins"));
writeFileSync(path.join(pluginStage, "VERSION"), `${VERSION}\n`);
writeFileSync(
  path.join(pluginStage, "README.md"),
  [
    `carp2 插件包 ${VERSION}`,
    "",
    "full 包已经包含这些插件；core 包不包含。安装方式：",
    "",
    "1. 新安装：先解压 core 包，再把本包 plugins/ 下的所有目录复制到程序目录的 plugins/ 目录，然后首次启动。",
    "2. 已经初始化过的安装：复制后重启，在「设置 → 插件」里启用需要的插件。",
    "",
  ].join("\n"),
);
const pluginArchive = path.join(ROOT, "dist", `${pluginStageName}.zip`);
zipDir(pluginStage, pluginArchive);
writeFileSync(
  path.join(ROOT, "dist", `${pluginStageName}.sha256`),
  `${sha256(pluginArchive)}  ${path.basename(pluginArchive)}\n`,
);

console.log("\n[carp2] 完成：");
for (const item of built) {
  console.log(`  ${path.relative(ROOT, item.archive)}  ${(statSync(item.archive).size / 1024 / 1024).toFixed(1)} MB`);
}
console.log(`  ${path.relative(ROOT, pluginArchive)}  ${(statSync(pluginArchive).size / 1024 / 1024).toFixed(1)} MB`);
