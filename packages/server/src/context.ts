import type { DatabaseSync } from "node:sqlite";
import type { Permission } from "@carp2/shared";
import type { Config } from "./config.js";
import { type LoginLimiter } from "./auth/validation.js";
import type { Logger } from "./logger.js";
import type { PluginRegistry } from "./plugins/registry.js";
import type { PluginHost } from "./plugins/host.js";
import type { JobQueue } from "./jobs/queue.js";

/** 应用运行期依赖：路由层只认这个对象，不自己读环境变量。 */
export interface AppDeps {
  config: Config;
  /** 实际使用的 config.json 路径；测试可覆盖。 */
  configFile?: string;
  db: DatabaseSync;
  startedAt: number;
  log: Logger;
  /** 用户文件根目录的绝对路径。 */
  fileRoot: string;
  /** 上传临时目录（data/tmp）的绝对路径。 */
  tmpDir: string;
  /** 数据根目录（data/）的绝对路径；品牌资源等存放在这里。 */
  dataDir: string;
  /** 插件根目录的绝对路径。 */
  pluginsDir: string;
  /** 已删除插件的暂存目录（data/plugin-trash）。 */
  pluginTrashDir: string;
  /** 插件注册表（扫描结果与启用状态）。 */
  plugins: PluginRegistry;
  /** 服务端插件宿主（worker 生命周期）。 */
  pluginHost: PluginHost;
  /** 后台任务队列（备份/巡检/清理等）。 */
  jobs: JobQueue;
  limiter: LoginLimiter;
}

export type { Permission };
