import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";

/**
 * 路径收口：全项目只在这里推导目录，业务代码不自己拼路径。
 * 开发时源码在 packages/server/src，编译产物在 packages/server/dist；
 * 发布时整个包解压即用，CARP2_HOME 由启动脚本指向应用根。
 */

const here = path.dirname(fileURLToPath(import.meta.url));

/** 当前是否以源码方式运行（tsx / vitest）。 */
export const isDev = path.basename(here) === "src";

/**
 * 发布包形态：dist 内容被摊平到 <pkg>/app/server/，入口就在 app/server/index.js。
 * 开发仓库形态：packages/server/dist/index.js。
 */
export const isPackaged =
  path.basename(here) === "server" && path.basename(path.dirname(here)) === "app";

export const serverRoot = isPackaged ? here : path.resolve(here, "..");
/** 发布包根目录；开发形态为 null。 */
export const packageRoot = isPackaged ? path.resolve(serverRoot, "..", "..") : null;
/** 仓库根：开发时为 carp2 根；发布时指向包根（仅用于兜底路径）。 */
export const repoRoot = isPackaged ? packageRoot! : path.resolve(serverRoot, "../..");

/** 前端构建产物目录：发布包在 app/web，开发时在 server/dist/web。 */
export const webDistDir = isPackaged
  ? path.join(packageRoot!, "app", "web")
  : path.join(serverRoot, "dist", "web");

/** carp2 的程序/数据根；不设置 CARP2_DATA_HOME 时，可变数据也在这里。 */
export const homeDir = process.env.CARP2_HOME
  ? path.resolve(process.env.CARP2_HOME)
  : isPackaged
    ? packageRoot!
    : path.join(repoRoot, ".carp2-dev");

/**
 * 可变数据根：配置、账号库、用户文件、缓存、日志都在这一棵树下。
 * 不设置时等于 CARP2_HOME，保持便携包/开发环境的旧布局；
 * Linux 系统安装把它指向 /var/lib/carp2，程序目录 /opt/carp2 可以只读。
 */
export const dataHome = process.env.CARP2_DATA_HOME
  ? path.resolve(process.env.CARP2_DATA_HOME)
  : homeDir;

export const configFile = path.join(dataHome, "config.json");
export const lockFile = path.join(dataHome, ".carp2.lock");
export const dataDir = path.join(dataHome, "data");
export const dbFile = path.join(dataDir, "carp2.db");
/** 上传分片临时目录：与用户文件同卷，完成后 rename 落盘。 */
export const tmpDir = path.join(dataDir, "tmp");
export const fileDir = path.join(dataHome, "file");
export const logsDir = path.join(dataHome, "logs");
/** 插件目录：默认仓库根下的 plugins/，可用 CARP2_PLUGINS_DIR 覆盖（测试或自定义安装位置）。 */
export const pluginsDir = process.env.CARP2_PLUGINS_DIR
  ? path.resolve(process.env.CARP2_PLUGINS_DIR)
  : isPackaged
    ? path.join(packageRoot!, "plugins")
    : path.join(repoRoot, "plugins");

/** 已删除插件移入这里，便于手工找回。 */
export const pluginTrashDir = path.join(dataDir, "plugin-trash");

/** 首次启动时创建数据目录（幂等）。 */
export async function ensureHomeDirs(): Promise<void> {
  await Promise.all(
    [dataHome, dataDir, tmpDir, fileDir, logsDir, pluginTrashDir].map((dir) =>
      mkdir(dir, { recursive: true }),
    ),
  );
}
