import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface TemplateVars {
  id: string;
  name: string;
  description: string;
  author: string;
}

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const TEMPLATE_DIR = path.join(REPO_ROOT, "templates", "plugin");

function applyTokens(text: string, vars: TemplateVars, json: boolean): string {
  const safe = (value: string) => (json ? JSON.stringify(value).slice(1, -1) : value);
  return text
    .replaceAll("__ID__", safe(vars.id))
    .replaceAll("__NAME__", safe(vars.name))
    .replaceAll("__DESCRIPTION__", safe(vars.description))
    .replaceAll("__AUTHOR__", safe(vars.author));
}

/** 把模板目录展开成可加载的插件目录（.tpl 后缀去掉，占位符替换）。 */
export async function copyTemplatePlugin(target: string, vars: TemplateVars): Promise<void> {
  await mkdir(target, { recursive: true });
  const walk = async (from: string, to: string): Promise<void> => {
    await mkdir(to, { recursive: true });
    for (const entry of await readdir(from, { withFileTypes: true })) {
      if (entry.name === "test.ts.tpl") continue;
      const source = path.join(from, entry.name);
      if (entry.isDirectory()) {
        await walk(path.join(source), path.join(to, entry.name));
        continue;
      }
      const json = entry.name.endsWith(".json.tpl") || entry.name.endsWith(".json");
      const text = await readFile(source, "utf8");
      const name = entry.name.replace(/\.tpl$/, "");
      await writeFile(path.join(to, name), applyTokens(text, vars, json), "utf8");
    }
  };
  await walk(TEMPLATE_DIR, target);
}

/** 测试生成后的插件时，从仓库 plugins/<id> 复制到临时插件目录。 */
export async function copyPluginDir(id: string, target: string): Promise<void> {
  await cp(path.join(REPO_ROOT, "plugins", id), target, { recursive: true });
}

export { REPO_ROOT, TEMPLATE_DIR };
