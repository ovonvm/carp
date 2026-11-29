#!/usr/bin/env node
/**
 * 用模板创建一个新插件：
 *   node scripts/create-plugin.mjs <id> [--name 名称] [--description 描述] [--author 作者]
 *        [--out 插件目录] [--test-out 测试目录] [--no-test]
 *
 * 默认写到 plugins/<id>/，同时在 packages/server/test/<id>.test.ts 生成回归测试。
 */
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = path.join(ROOT, "templates", "plugin");
const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;

function usage(message) {
  if (message) console.error(message);
  console.error(
    "用法：node scripts/create-plugin.mjs <id> [--name 名称] [--description 描述] [--author 作者] [--out 目录] [--test-out 目录] [--no-test]",
  );
  process.exit(1);
}

function parseArgs(argv) {
  const options = { id: "", name: "", description: "", author: "carp2", out: "", testOut: "", test: true };
  const takesValue = new Set(["--name", "--description", "--author", "--out", "--test-out"]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-test") {
      options.test = false;
      continue;
    }
    if (takesValue.has(arg)) {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) usage(`缺少 ${arg} 的值`);
      i += 1;
      if (arg === "--name") options.name = value;
      else if (arg === "--description") options.description = value;
      else if (arg === "--author") options.author = value;
      else if (arg === "--out") options.out = value;
      else options.testOut = value;
      continue;
    }
    if (arg.startsWith("--")) usage(`未知参数：${arg}`);
    if (options.id) usage(`只能指定一个插件 id：${arg}`);
    options.id = arg;
  }
  if (!options.id) usage("缺少插件 id");
  if (!ID_RE.test(options.id)) usage("插件 id 必须以小写字母开头，只能包含小写字母、数字和短横线，长度 2-32");
  options.name ||= options.id;
  options.description ||= `${options.name} 插件`;
  return options;
}

function applyTokens(text, vars, json) {
  const safe = (value) => (json ? JSON.stringify(value).slice(1, -1) : value);
  return text
    .replaceAll("__ID__", safe(vars.id))
    .replaceAll("__NAME__", safe(vars.name))
    .replaceAll("__DESCRIPTION__", safe(vars.description))
    .replaceAll("__AUTHOR__", safe(vars.author));
}

async function copyTemplate(from, to, vars) {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.name === "test.ts.tpl") continue;
    const source = path.join(from, entry.name);
    if (entry.isDirectory()) {
      await copyTemplate(source, path.join(to, entry.name), vars);
      continue;
    }
    const json = entry.name.endsWith(".json.tpl");
    const text = await readFile(source, "utf8");
    const name = entry.name.replace(/\.tpl$/, "");
    await writeFile(path.join(to, name), applyTokens(text, vars, json), "utf8");
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(ROOT, options.out || path.join("plugins", options.id));
  const testOut = path.resolve(ROOT, options.testOut || path.join("packages", "server", "test"));

  try {
    const info = await stat(outDir);
    if (info.isDirectory() && (await readdir(outDir)).length > 0) {
      usage(`目标目录已存在且不为空：${outDir}`);
    }
  } catch {
    // 不存在是正常情况。
  }

  const vars = { id: options.id, name: options.name, description: options.description, author: options.author };
  await copyTemplate(TEMPLATE, outDir, vars);
  const manifestPath = path.join(outDir, "plugin.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.id !== options.id) usage("模板替换失败：plugin.json 的 id 不正确");

  if (options.test) {
    const template = await readFile(path.join(TEMPLATE, "test.ts.tpl"), "utf8");
    await mkdir(testOut, { recursive: true });
    const testFile = path.join(testOut, `${options.id}.test.ts`);
    await writeFile(testFile, applyTokens(template, vars, false), "utf8");
    console.log(`测试：${path.relative(ROOT, testFile)}`);
  }

  console.log(`已创建插件：${path.relative(ROOT, outDir)}（${manifest.name} ${manifest.version}）`);
  console.log("下一步：");
  console.log("  1. 在管理页「插件」里重新扫描并启用；");
  console.log(`  2. 改服务端代码后禁用再启用，改前端刷新页面即可；`);
  console.log(`  3. 打包：node scripts/pack-plugin.mjs ${options.id}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
