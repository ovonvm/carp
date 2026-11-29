import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const pnpmDir = path.join(root, "node_modules", ".pnpm");
const esbuildPkg = fs
  .readdirSync(pnpmDir)
  .find((name) => {
    const pkg = path.join(pnpmDir, name, "node_modules", "esbuild", "package.json");
    return name.startsWith("esbuild@") && fs.existsSync(pkg);
  });
if (!esbuildPkg) {
  console.error("找不到 esbuild（pnpm 安装的版本）");
  process.exit(1);
}
const require = createRequire(path.join(pnpmDir, esbuildPkg, "node_modules", "esbuild", "package.json"));
const esbuild = require("esbuild");

const targets = [
  {
    name: "preview-common/archive",
    entry: "plugins/preview-common/archive/src/viewer.ts",
    outfile: "plugins/preview-common/archive/client/vendor/viewer.js",
  },
  {
    name: "preview-common/office",
    entry: "plugins/preview-common/office/src/viewer.ts",
    outfile: "plugins/preview-common/office/client/vendor/viewer.js",
  },
  {
    name: "preview-common/text",
    entry: "plugins/preview-common/text/src/viewer.ts",
    outfile: "plugins/preview-common/text/client/vendor/viewer.js",
  },
  {
    name: "preview-common/extra",
    entry: "plugins/preview-common/extra/src/viewer.ts",
    outfile: "plugins/preview-common/extra/client/vendor/viewer.js",
  },
];

for (const target of targets) {
  const entry = path.join(root, target.entry);
  if (!fs.existsSync(entry)) {
    console.log(`跳过 ${target.name}（入口不存在）`);
    continue;
  }
  const outfile = path.join(root, target.outfile);
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome120", "firefox120", "safari17"],
    minify: true,
    legalComments: "none",
    logLevel: "info",
  });
  const css = outfile.replace(/\.js$/, ".css");
  console.log(`built ${target.name}: ${path.relative(root, outfile)}${fs.existsSync(css) ? ` + ${path.basename(css)}` : ""}`);
}
