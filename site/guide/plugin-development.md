# carp2 插件开发手册

> 适用版本：carp2 **6.1.0**，插件 SDK **1.0.0**
>
> 读者：准备为 carp2 开发插件、把现有页面接入 carp2、或评审第三方插件的人。
> 本文以当前源码为准，不沿用旧版手册中已经失效的 API。

---

## 目录

1. [先理解插件模型](#1-先理解插件模型)
2. [十分钟快速开始](#2-十分钟快速开始)
3. [目录、加载与生命周期](#3-目录加载与生命周期)
4. [plugin.json 完整参考](#4-pluginjson-完整参考)
5. [服务端入口与 ctx API](#5-服务端入口与-ctx-api)
6. [插件 HTTP 接口](#6-插件-http-接口)
7. [前端模块插件](#7-前端模块插件)
8. [页面插件（iframe）](#8-页面插件iframe)
9. [预览器与浮窗](#9-预览器与浮窗)
10. [设置、数据与日志](#10-设置数据与日志)
11. [打包、安装与升级](#11-打包安装与升级)
12. [测试与调试](#12-测试与调试)
13. [安全清单](#13-安全清单)
14. [6.1.0 的能力边界](#14-610-的能力边界)
15. [API 速查表](#15-api-速查表)
16. [完整示例](#16-完整示例)

---

## 1. 先理解插件模型

carp2 的插件不是“另一套后端”，而是挂在宿主上的扩展。宿主负责登录、用户、权限、文件真相、索引、配额、审计和 HTTP 外壳；插件负责某一类业务语义。

### 1.1 三种插件形态

| 形态 | 入口 | 能做什么 | 典型例子 |
|---|---|---|---|
| 服务端插件 | `plugin.json.server` 指向 JS 文件 | 注册 `/p/<id>/...` HTTP、订阅文件事件、用 `ctx.fs` 读写当前用户文件、持有自己的数据目录 | `qbt-download`、`http-download`、`file-organizer` |
| 前端模块插件 | `client.entry` 指向 `.js/.mjs` | 被主应用 `import()`，注册文件右键菜单、皮肤 | `hello`、`ui-skin` |
| 页面插件 | `client.entry` 是 `.html`，或 `client.nav[].path` 是 `.html` | 在 `/plugin/<id>/<page>` 中以 iframe 打开一个完整页面 | `file-organizer`、`qbt-download` |
| 预览器插件 | `viewers[]` 指向 `.html` | 接管某类扩展名的预览，整页或浮窗打开 | `image-viewer`、`media-viewer`、`preview-common` |

一个插件可以同时具备多种形态。例如 `file-organizer` 同时有服务端接口和侧栏页面；`media-viewer` 只有 viewer 和客户端页面。

### 1.2 边界原则

适合做插件：
- 只服务某一类外部系统、文件格式或工作流；
- 需要独立启停、独立升级、可被用户删除；
- 依赖第三方库或外部服务，主框架不应长期背负；
- 只增加入口、页面、设置，不改变文件、用户、权限等核心模型。

应该改主框架：
- 涉及登录、会话、用户、权限、文件真相、索引、审计、配额等核心不变量；
- 多个插件都需要、协议已经稳定的通用能力；
- 性能或安全边界必须在核心统一处理。

不要在插件里写 `if (plugin === "xxx")` 去改主站业务分支；也不要在主站里识别某个插件 id。

### 1.3 安全模型（先读）

- 服务端插件运行在**独立 Node 子进程**，使用 Node 权限模型：只能读插件安装目录、运行时目录、自己的数据目录，只能写自己的数据目录。
- 用户文件不能直接 `import node:fs` 操作用户目录，必须走 `ctx.fs`；宿主按当前登录用户根目录做 `resolveWithin`/`realpath` 校验。
- **Node 权限模型不限制网络**。插件可以访问外网、访问 localhost/内网，所以抓取外部 URL 时必须自己做私网/回环/重定向校验。
- 插件前端与主站**同源**；页面 iframe 默认没有 `sandbox`。只安装可信插件，插件页面等同“能带登录态运行的代码”。
- 插件 `client/` 与 `assets/` 目录通过 `/plugin-client/<id>/...` **无需登录即可读取**，不要放密钥、用户数据或未脱敏日志。
- 宿主不替插件校验 CSRF。所有会改变状态的自定义 HTTP 接口，插件自己校验来源、插件标记和令牌（见第 6 章）。
- 插件安装包目前没有签名校验；安装入口只对超级管理员开放，但安装前仍应人工确认来源。

---

## 2. 十分钟快速开始

以下命令在 carp2 源码仓库根目录执行。需要 Node 24、pnpm 10.20（仓库 `packageManager` 已固定）。

### 2.1 生成骨架

```bash
node scripts/create-plugin.mjs my-tool \
  --name "我的工具" \
  --description "演示用的侧栏工具" \
  --author "your-name"
```

生成目录：

```text
plugins/my-tool/
├─ plugin.json
├─ server/index.mjs
├─ client/
│  ├─ index.html
│  ├─ app.js
│  ├─ app.css
│  └─ host.css
├─ README.md
└─ （默认还会生成 packages/server/test/my-tool.test.ts）
```

生成器会校验 id（`^[a-z][a-z0-9-]{1,31}$`）、拒绝已存在的非空目录、替换 `__ID__`/`__NAME__`/`__DESCRIPTION__`/`__AUTHOR__`。可以用 `--out`、`--test-out`、`--no-test` 控制输出。

### 2.2 启用并打开

1. 启动开发实例（或使用已有实例）；
2. 用超级管理员登录；
3. 打开「管理 → 插件」，点「重新扫描」；
4. 找到 `my-tool`，点「启用」；
5. 左侧栏出现「我的工具」，点进去即可。

开发期插件目录就是 `plugins/<id>/`，改完服务端代码后需要在插件管理页点「重新扫描」，或重启实例；只改前端静态文件可刷新页面。

### 2.3 测试与打包

```bash
# 单插件测试（生成器默认已经建好测试文件）
pnpm exec vitest run packages/server/test/my-tool.test.ts --pool=threads --maxWorkers=1

# 重新构建带 vendor 的前端（如果你的插件用了需要打包的第三方库）
node scripts/build-plugins.mjs

# 打包 zip
node scripts/pack-plugin.mjs my-tool
```

打包脚本当前使用系统 `tar -a` 生成 zip；在 Windows/bsdtar 上通常可用，在 Linux GNU tar 上可能生成不可安装的包。Linux 建议：

```bash
cd plugins/my-tool
zip -r ../../my-tool.zip .
```

或使用 PowerShell：

```powershell
Compress-Archive -Path plugins\my-tool\* -DestinationPath my-tool.zip
```

### 2.4 安装

「管理 → 插件 → 安装插件」选择 zip。ZIP 根目录直接包含 `plugin.json`（或只有一个顶层目录也可以）；安装后会出现在列表里，按需启用。

---

## 3. 目录、加载与生命周期

### 3.1 三种目录

| 目录 | 用途 | 可写 |
|---|---|---|
| `plugins/<id>/` | 插件源码/发布文件；运行时只读 | 否 |
| `<dataHome>/data/plugins/<id>/` | 插件持久数据，即 `ctx.dataDir` | 是 |
| `<dataHome>/data/plugin-trash/` | 升级/删除后的旧插件目录 | 宿主管理 |

`<dataHome>` 默认是 carp2 的数据根（Windows 便携包是包内 `data`，Linux 安装是 `/var/lib/carp2`；可用 `CARP2_HOME` 覆盖）。`<dataHome>/logs/app-YYYY-MM-DD.log` 是宿主日志。

开发期 `pluginsDir` 是仓库根 `plugins/`；发布包是包根 `plugins/`；可用 `CARP2_PLUGINS_DIR` 覆盖。

### 3.2 加载顺序

```text
扫描 plugins/<id>/plugin.json
  → 校验清单（id/version/engine/路径/权限/viewers/settings）
  → 读取启用状态（DB settings `plugins.enabled`）
  → 有 server 的插件 fork 子进程
  → 子进程 import 入口，调用 activate(ctx)
  → 状态 active；HTTP 路由和 hooks 生效
```

清单无效时插件不会加载，状态为 `error`，错误文本显示在管理页。

### 3.3 启用/禁用/重载

- 启用：写入启用状态，`pluginHost.load(id)` 启动子进程。
- 禁用：`pluginHost.unload(id)`，先调用返回对象的 `deactivate()`，再停止子进程。
- 设置保存后：宿主 `unload` + `load`，插件会重启，内存中的令牌/定时器/连接都会丢失。
- 升级/降级：停实例 → 旧目录移入 `plugin-trash` → 新目录就位 → 重新扫描 → 恢复原启用状态；失败会回滚。
- 删除：插件目录移入 `plugin-trash`，**不会删除** `data/plugins/<id>/`；重新安装同 id 会复用旧数据。
- 崩溃：1 分钟内超过 3 次自动禁用；状态 `crashed`，错误文本保留。

### 3.4 默认启用

`plugin.json.defaultEnabled: true` 的插件，在首次初始化、扫描到新插件、或升级包新增插件时自动启用一次；用户手动关闭后不会反复打开。安装后也可以手动启用。

### 3.5 状态值

`ready`（已加载但还不一定激活）、`loading`、`active`、`crashed`、`disabled`、`error`。管理页和 `/api/plugins` 返回这些状态。

---

## 4. plugin.json 完整参考

文件必须位于插件目录根部，最大 64 KB，必须是严格 JSON。`id` 必须与目录名完全一致。

### 4.1 顶层字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | `^[a-z][a-z0-9-]{1,31}$`，2–32 字符，等于目录名 |
| `name` | string | 是 | 1–60 字符，显示名 |
| `version` | string | 是 | `major.minor.patch`，插件自己的版本 |
| `engine` | string | 是 | SDK 兼容范围，如 `>=1.0.0 <3.0.0` |
| `description` | string | 否 | ≤280 字符 |
| `author` | string | 否 | ≤80 字符 |
| `server` | string | 否 | 服务端入口，插件目录内相对路径，必须是文件 |
| `client` | string \| object | 否 | 前端入口，见 4.2 |
| `assets` | string | 否 | 静态资源目录，必须是目录 |
| `permissions` | string[] | 否 | 见 4.5 |
| `viewers` | object[] | 否 | 预览器声明，见 4.3，最多 20 个 |
| `settings` | object[] | 否 | 设置项，见 4.4，最多 50 个 |
| `clientSettings` | string[] | 否 | 允许下发给前端的设置键，最多 20 个 |
| `defaultEnabled` | boolean | 否 | 是否默认启用，默认 false |
| `isolation` | `"process"` \| `"none"` | 否 | 当前实现始终用子进程；该字段会被解析但没有额外效果 |
| `preview` | object | 否 | 旧版字段，仅兼容；新插件用 `viewers` |

### 4.2 `client`

字符串写法：

```json
"client": "client/index.mjs"
```

对象写法：

```json
"client": {
  "entry": "client/index.mjs",
  "nav": [
    { "path": "client/index.html", "label": "我的工具", "placement": "sidebar" }
  ],
  "skin": { "css": "client/skins/theme.css" }
}
```

- `entry` 以 `.js`/`.mjs` 结尾：作为 ES 模块被主应用 `import()`，适合注册菜单/皮肤；不会自动生成侧栏入口。
- `entry` 以 `.html` 结尾：只作为页面入口，不参与模块加载；通常配合 `nav` 或 `viewers` 使用。
- `nav[].path` 必须是插件目录内的 `.html` 文件；页面 URL 是 `/plugin/<id>/<path>`，iframe 实际地址是 `/plugin-client/<id>/<path>`。
- `nav[].placement` 是 `sidebar` 或 `topbar`，默认 `sidebar`。
- `nav[].adminOnly` 为 true 时只有超级管理员能看到入口；服务端接口仍需自行校验。
- `skin.css` 会在插件 JS 之前预加载，宿主自动加 `?v=<version>`；只允许 `.css`。

### 4.3 `viewers`

```json
"viewers": [
  {
    "id": "image",
    "label": "图片查看器",
    "ext": ["jpg", "jpeg", "png", "gif", "webp"],
    "entry": "client/viewer.html",
    "priority": 90,
    "surface": "float",
    "float": {
      "width": 900,
      "height": 640,
      "minWidth": 560,
      "minHeight": 400,
      "resizable": true,
      "aspectRatio": 1.40625,
      "closeMode": "stop",
      "autoCollapse": false
    },
    "limits": { "maxBytes": 104857600 }
  }
]
```

| 字段 | 说明 |
|---|---|
| `id` | 插件内唯一，`^[a-z][a-z0-9-]{1,31}$` |
| `label` | 1–60 字符 |
| `ext` | 小写扩展名，不含点，1–50 个 |
| `entry` | 插件目录内 `.html`，通过 `/plugin-client/<id>/<entry>` 加载 |
| `priority` | 0–1000，默认 500；越大越优先 |
| `surface` | `page` 或 `float`，默认 `page`；`float` 必须声明 `ui:float` |
| `setting` | 可选，绑定插件设置里的布尔键；为 false 时该 viewer 不参与协商 |
| `float` | 浮窗尺寸/行为，见 9.4 |
| `limits.maxBytes` | 可选，文件大小超过该值时宿主跳过此 viewer |
| `actions` | 当前只支持 `["open"]` |

`float` 字段：`width`（240–1600，默认 360）、`height`（120–1200，默认 190）、`expandedHeight`（大于 height）、`dockSlot`、`resizable`、`minWidth`/`minHeight`/`maxWidth`/`maxHeight`、`aspectRatio`（0.4–4）、`autoCollapse`、`closeMode`（`collapse`/`stop`）、`listToggle`。

### 4.4 `settings` 与 `clientSettings`

```json
"settings": [
  { "key": "greeting", "type": "string", "default": "你好", "label": "问候语" },
  { "key": "maxEntries", "type": "number", "default": 50, "label": "最多显示条目" },
  { "key": "mode", "type": "select", "default": "auto", "label": "模式",
    "options": [{ "value": "auto", "label": "自动" }, { "value": "manual", "label": "手动" }] }
],
"clientSettings": ["greeting", "maxEntries"]
```

- `key`：`^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$`，同一插件内不可重复。
- `type`：`boolean`、`number`、`string`、`select`。
- `default` 必须与 type 匹配；`select` 的 `options` 最多 20 个。
- 管理页保存时只接受清单声明的 key，类型/选项不合法返回 400；保存后插件重启。
- `clientSettings` 只控制哪些设置随 `BootPayload.plugins[].settings` 下发给前端；**不要把密码、令牌放进这个列表**。
- 服务端通过 `ctx.settings` 读取当前值；设置更新会重启插件，`activate` 重新读到的就是新值。

### 4.5 权限

| 权限 | 实际作用 |
|---|---|
| `fs:read` | 允许 `ctx.fs.list/stat/readText/quota` |
| `fs:write` | 允许 `ctx.fs.writeText/mkdir/rename/remove/importFile` |
| `http:route` | 允许注册 `/p/<id>/...` 路由 |
| `ui:float` | 允许声明 `viewers[].surface = "float"` |
| `ui:style` | 允许前端 `api.theme.register` 与 `client.skin.css` |
| `ui:preview` | 为兼容保留；当前宿主没有单独强制 |
| `ui:menu` | 为兼容保留；当前菜单注册没有单独强制 |
| `jobs` | **6.1.0 未实现**，声明无效果 |
| `media:probe` | **6.1.0 未实现**，声明无效果 |

原则：只申请真正需要的权限；`http:route` + `fs:*` 已经足够大多数业务插件。即使 `ui:preview`/`ui:menu` 当前没有强制，也建议声明，便于后续版本收紧。

### 4.6 一个最小可用清单

```json
{
  "id": "my-tool",
  "name": "我的工具",
  "version": "0.1.0",
  "engine": ">=1.0.0 <3.0.0",
  "description": "演示插件",
  "author": "you",
  "server": "server/index.mjs",
  "permissions": ["http:route", "fs:read", "fs:write"],
  "client": {
    "entry": "client/index.html",
    "nav": [{ "path": "client/index.html", "label": "我的工具", "placement": "sidebar" }]
  },
  "settings": [
    { "key": "greeting", "type": "string", "default": "你好", "label": "问候语" }
  ],
  "clientSettings": ["greeting"]
}
```

---

## 5. 服务端入口与 ctx API

服务端入口必须导出 `activate(ctx)`，可以返回一个带 `deactivate()` 的对象：

```js
export function activate(ctx) {
  ctx.log("info", "插件已加载 " + ctx.pluginId);

  ctx.http.get("/ping", (_ctx, req) => ({
    greeting: ctx.settings.greeting,
    user: req.user.username,
  }));

  ctx.hooks.on("fs.afterUpload", (payload) => {
    ctx.log("info", "上传完成：" + payload.path);
  });

  return {
    deactivate() {
      ctx.log("info", "插件已卸载");
    },
  };
}
```

也支持 `export default function activate(ctx) {}`。入口文件扩展名不限，但必须是 ESM。

### 5.1 `ctx` 字段

| 字段 | 说明 |
|---|---|
| `ctx.pluginId` | 当前插件 id |
| `ctx.sdkVersion` | `"1.0.0"` |
| `ctx.settings` | 当前设置值对象（缺失项用 default 补齐） |
| `ctx.dataDir` | 插件持久数据目录，绝对路径 |
| `ctx.log(level, message)` | 写宿主日志；level 为 `debug`/`info`/`warn`/`error` |
| `ctx.hooks.on(name, fn)` / `off(name)` | 订阅/取消生命周期事件 |
| `ctx.http.get/post/put/delete(path, handler)` | 注册插件 HTTP 路由 |
| `ctx.fs` | 宿主文件能力，见 5.3 |

### 5.2 事件

事件是**后置通知**，发生在宿主操作成功之后；不能阻止、修改或回滚本次操作。事件处理失败只记录日志，不影响请求。每个事件名只能挂一个 handler（后注册的覆盖先注册的）。

| 事件 | 触发时机 | payload |
|---|---|---|
| `fs.afterUpload` | 分片上传完成、文件落盘并刷新索引后 | `{ userId, path, size, name }` |
| `fs.afterMkdir` | 新建目录成功后 | `{ userId, target }` |
| `fs.afterRename` | 重命名成功后 | `{ userId, target, body }` |
| `fs.afterMove` | 移动成功后 | `{ userId, target, body }` |
| `fs.afterCopy` | 复制成功后 | `{ userId, target, body }` |
| `fs.afterDelete` | 移入回收站成功后 | `{ userId, target, body }` |
| `fs.afterRestore` | 从回收站还原成功后 | `{ userId, target }` |
| `fs.afterPurge` | 彻底删除成功后 | `{ userId, target }` |
| `fs.afterClear` | 清空回收站成功后 | `{ userId, target }` |

钩子里**没有用户文件作用域**：在钩子里调用 `ctx.fs` 会得到 `plugin_no_scope`。需要后台文件操作时，先在 HTTP 请求里 `retain` 一个 token（见 5.4）。

### 5.3 `ctx.fs` 能力

路径：相对路径相对于当前登录用户的根目录；绝对路径必须位于该根目录内；不允许 `..`、NUL、Windows 盘符越界；不能直接操作 `.carp2-recycle`。所有方法异步，错误对象带 `code`。

| 方法 | 返回 | 权限 | 说明 |
|---|---|---|---|
| `list(path)` | `FsEntry[]` | `fs:read` | 目录不存在/不可读抛 `not_found` |
| `stat(path)` | `FsEntry \| null` | `fs:read` | 不存在或符号链接越界返回 `null` |
| `readText(path, maxBytes?)` | `{text, bytes, truncated}` | `fs:read` | 默认/最大 4 MB；`bytes` 是文件总大小 |
| `quota(token?)` | `{usedBytes,reservedBytes,quotaBytes,remainingBytes}` | `fs:read` | 含未完成上传的预留量 |
| `writeText(path, text)` | `{bytes}` | `fs:write` | 只写 UTF-8 文本；不能写根目录；覆盖前查配额；拒绝符号链接 |
| `mkdir(path, token?)` | `{path}` | `fs:write` | 递归创建；不能创建根目录 |
| `rename(from, to)` | `{path}` | `fs:write` | 直接移动/改名；目标已存在报 `name_exists`；不进入回收站 |
| `remove(path)` | `{recycled:true}` | `fs:write` | 移入回收站；不能删根目录 |
| `importFile(source, to, token?)` | `{path,size}` | `fs:write` | 把插件数据目录里的文件移入用户目录；源必须在 `ctx.dataDir` 内；不覆盖；30 分钟超时 |
| `retain(ttlMs?)` | `{token,expiresAt}` | 无 | 保留当前请求作用域，默认 24h、上限 7 天 |
| `release(token)` | — | 无 | 释放保留作用域 |

`FsEntry` 形状：

```ts
{
  path: string;      // 相对用户根，根目录为 ""
  name: string;
  kind: "file" | "dir";
  size: number;
  mtime: string;     // ISO-8601
  ext: string | null; // 目录为 null
}
```

限制与注意：
- `readText` 只适合文本；二进制文件没有直接读取能力。插件需要处理二进制时，应在自己的 `client/` 或 `assets/` 中放资源，或通过 `importFile` 导入自己生成的文件。
- `writeText` 只能写文本；不能创建空目录以外的二进制文件。
- `mkdir`/`rename` 目前不会立即刷新搜索索引；文件列表按磁盘实时读取，搜索索引由巡检/重建更新。
- `remove` 需要宿主数据库支持；没有数据库时返回 `plugin_capability_unavailable`。
- 所有写操作都在当前用户锁内串行化，避免与上传/其他操作交叉。

### 5.4 后台作用域：retain / release

HTTP 请求结束后，`ctx.fs` 的用户上下文立即失效。需要异步任务（定时器、外部回调、批量导入）时：

```js
ctx.http.post("/start", async (_ctx, req) => {
  const { token } = await ctx.fs.retain(24 * 3600 * 1000);
  // 把 token 和任务参数存到插件自己的数据目录或内存
  return { token };
});

// 后台执行时，只有以下三个方法接受 token：
await ctx.fs.mkdir("output", token);
await ctx.fs.quota(token);
await ctx.fs.importFile(source, "downloads/file.bin", token);
```

注意：**`writeText`、`list`、`stat`、`readText`、`rename`、`remove` 不接受 token**。这是 6.1.0 的硬限制；需要后台写文本时，只能在前台请求内完成，或改用 `importFile` 导入预先写好的文件。

任务结束或取消时调用 `ctx.fs.release(token)`；插件卸载/进程退出时宿主会清理该插件的保留作用域；过期 token 返回 `plugin_scope_expired`。

### 5.5 常见错误码

| code | 含义 |
|---|---|
| `plugin_permission` | 清单没有声明所需权限 |
| `plugin_path_outside` | 路径越出用户根，或符号链接指向根外 |
| `plugin_no_scope` | 当前没有用户上下文（例如钩子里直接调用 `ctx.fs`） |
| `plugin_scope_expired` | 保留 token 过期 |
| `plugin_cap_timeout` | 能力调用超时（默认 5s） |
| `plugin_capability_unavailable` | 宿主没有提供该能力（如无数据库时的 remove） |
| `plugin_capability_unknown` | 未知能力名 |
| `bad_request` | 参数不合法 |
| `not_found` | 路径/目录不存在 |
| `name_exists` | 目标已存在 |
| `quota_exceeded` | 含未完成上传的配额不足 |

---

## 6. 插件 HTTP 接口

### 6.1 路由规则

插件声明 `http:route` 后，可以注册：

```js
ctx.http.get("/status", handler);
ctx.http.post("/tasks", handler);
ctx.http.put("/tasks", handler);
ctx.http.delete("/tasks", handler);
```

对外路径：

```text
/p/<pluginId>/<subPath>
```

例如 `ctx.http.get("/status")` 对应 `GET /p/my-tool/status`。

规则：
- 路径是**精确字符串匹配**，不支持 `:id`、`*`、正则；
- `subPath` 包含前导 `/`，因此注册 `"/status"`；
- 只支持 `get/post/put/delete` 四种注册方法；其他方法不会命中；
- 同一方法+路径重复注册会覆盖前一个 handler；
- 必须登录；未登录返回 401；
- 未声明 `http:route` 时请求返回 403 `plugin_permission`；
- 插件未运行/未处理该路径时返回 404。

### 6.2 请求对象

handler 签名：

```ts
(ctx, request) => unknown
```

`request`：

```ts
{
  query: Record<string, string>;   // URL 查询参数，重复键保留最后一个
  body: unknown;                   // 非 GET/HEAD 的 JSON body，1 MiB 上限
  user: { id: number; username: string; role: string; rootPath: string };
  headers: {
    host?: string;
    origin?: string;
    referer?: string;
    "x-forwarded-host"?: string;
    "x-forwarded-proto"?: string;
    "x-carp2-plugin"?: string;
    "x-carp2-csrf"?: string;
  };
}
```

- 宿主只转发上述少量请求头；**没有 Cookie、Authorization、User-Agent**。
- `body` 只解析 JSON；不是 JSON 会 400（1 MiB 限制）。
- `query` 只保留字符串值；数组参数取最后一个。
- `user.role` 是角色 key；超级管理员的 key 是 `admin`。插件要限制管理员操作时，自行判断 `role === "admin"`，不要只依赖前端。

### 6.3 响应契约

宿主固定返回：

```json
HTTP 200
{ "ok": true, "data": <handler 的返回值> }
```

- 插件不能自定义 HTTP 状态码、响应头、二进制内容或流。
- 业务错误请返回数据对象，例如：

```js
return { ok: false, code: "bad_request", error: "名称不合法" };
```

前端拿到的是 `data`，需要判断 `data.ok`。

- handler 抛异常会变成宿主 500 `internal_error`；不要用异常表达业务错误。
- 插件返回 `undefined` 时 `data` 为 `null`。

### 6.4 CSRF 与来源校验

宿主**不校验**插件的写接口。每个会改变状态的接口都要自己做三重校验：

1. `Origin`/`Referer` 的 host 与 `x-forwarded-host`（或 `host`）一致；
2. `x-carp2-plugin` 等于插件 id；
3. `x-carp2-csrf` 等于插件自己的令牌。

推荐模式：插件进程启动时生成随机令牌，通过一个 GET 接口下发给自己的页面；页面后续请求带上自定义头。

```js
import { randomBytes, timingSafeEqual } from "node:crypto";

const PLUGIN_ID = "my-tool";
const csrfToken = randomBytes(24).toString("base64url");

function hostOf(value) {
  try { return new URL(value).host; } catch { return ""; }
}

function checkWrite(headers) {
  const h = headers || {};
  const expectedHost = String(h["x-forwarded-host"] || h.host || "").trim();
  const originHost = hostOf(h.origin) || hostOf(h.referer);
  if (!expectedHost || !originHost || originHost !== expectedHost) {
    return { ok: false, error: "来源校验失败" };
  }
  if (h["x-carp2-plugin"] !== PLUGIN_ID) {
    return { ok: false, error: "缺少插件标记" };
  }
  const supplied = Buffer.from(String(h["x-carp2-csrf"] || ""));
  const expected = Buffer.from(csrfToken);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return { ok: false, error: "令牌无效" };
  }
  return { ok: true };
}

ctx.http.get("/bootstrap", () => ({ csrfToken }));
ctx.http.post("/folders", (_ctx, req) => {
  const guard = checkWrite(req.headers);
  if (!guard.ok) return guard;
  // ...
});
```

为什么需要自定义头：跨站表单无法设置 `x-carp2-plugin`/`x-carp2-csrf`；同源页面可以。不要只依赖 `SameSite` Cookie。

### 6.5 示例

```js
ctx.http.get("/summary", async (_ctx, req) => {
  const entries = await ctx.fs.list("");
  return {
    user: req.user.username,
    total: entries.length,
    entries: entries.slice(0, 20),
    csrfToken,
  };
});
```

---

## 7. 前端模块插件

当 `client.entry` 以 `.js`/`.mjs` 结尾时，主应用在首屏后 `import()` 它。它和主应用共享同一个 `window`，适合注册文件右键菜单、皮肤等轻量扩展。

### 7.1 入口

```js
export default function install(api) {
  api.menu.register("file", {
    label: "用我的工具处理",
    async action(ctx) {
      const data = await ctx.http("/process", {
        method: "POST",
        body: JSON.stringify({ paths: ctx.selection }),
      });
      await ctx.alert("已处理：" + data.count);
    },
  });
}
```

也支持 `export function install(api) {}`。返回值会被忽略；**当前没有可靠的卸载钩子**，不要依赖返回值清理。

### 7.2 `api`

| 字段 | 说明 |
|---|---|
| `api.pluginId` | 插件 id |
| `api.version` | 插件版本 |
| `api.http(path, init?)` | 调用 `/p/<id>/<path>`，自动带 Cookie；返回宿主 `data`；非 2xx 或 `ok:false` 抛错 |
| `api.menu.register(where, item)` | 注册文件菜单；`where` 只接受 `"file"`/`"files.context"` |
| `api.alert(message)` | 用宿主对话框显示消息，返回 Promise |
| `api.settings` | 只包含 `clientSettings` 白名单里的设置 |
| `api.theme.register(def)` | 仅 `ui:style` 可用，注册皮肤 |

菜单 `item`：

```ts
{
  label: string;
  action(ctx: {
    pluginId: string;
    selection: string[];   // 选中的相对路径；右键空白处为空数组
    currentPath: string;
    http: (path: string, init?: RequestInit) => Promise<unknown>;
    alert: (message: string) => Promise<void>;
  }): unknown;
}
```

`api.http` 默认设置 `content-type: application/json`；传 body 时记得 `JSON.stringify`。

### 7.3 皮肤

```js
api.theme.register({
  id: "my-skin",
  label: "我的皮肤",
  css: "/plugin-client/my-tool/client/skin.css", // 同源 CSS，可为 null
  preview: "#fff",
  mount(ctx) {
    // ctx.stage 是全屏装饰层，pointer-events:none
    // 返回清理函数
    return () => {};
  },
});
```

- 需要 `ui:style` 权限。
- 只改颜色、材质、圆角、间距、动效，不要改布局或隐藏功能。
- 关闭/删除插件时宿主回退到内置皮肤。

### 7.4 模块加载与排障

- 模块会被浏览器缓存；更新插件版本后，宿主 URL 带 `?v=<version>`，一般会刷新；必要时强刷。
- 入口 import 失败、`install` 不是函数、运行时抛错，只在控制台 `console.warn`，不会弹窗。开发时打开 DevTools。
- 模块插件不要依赖 `window.__CARP2_BOOT__.csrfToken` 作为唯一安全机制；服务端仍要校验。

---

## 8. 页面插件（iframe）

当 `client.entry` 是 `.html`，或 `nav[].path` 指向 `.html` 时，页面通过 iframe 打开：

```text
页面 URL：   /plugin/<id>/<path>
iframe src： /plugin-client/<id>/<path>
```

`<path>` 是相对插件目录的路径，例如 `client/index.html`。`/plugin-client/<id>/...` 是静态文件服务，**不需要登录**，所以不要把敏感数据写进 HTML/JS。

### 8.1 页面能拿到什么

- iframe 与主站同源，可以访问 `window.parent.__CARP2_BOOT__`（如果父页面存在），其中包含 `csrfToken`、用户、插件设置等。
- 但更推荐通过自己的 GET 接口获取配置和一次性令牌（见 6.4），不要把父页面当成稳定 API。
- 主题：iframe 是独立文档，不会自动继承主站 CSS 变量；需要在自己的 `host.css` 中复制变量，或读取 `parent.document.documentElement.dataset.theme` 做适配。

### 8.2 请求示例

```js
async function api(path, options = {}) {
  const res = await fetch("/p/my-tool" + path, {
    credentials: "same-origin",
    ...options,
  });
  const payload = await res.json();
  if (!res.ok || !payload.ok) {
    throw new Error(payload?.error?.message || "请求失败");
  }
  return payload.data;
}
```

非 GET 请求：

```js
await fetch("/p/my-tool/folders", {
  method: "POST",
  credentials: "same-origin",
  headers: {
    "content-type": "application/json",
    "x-carp2-plugin": "my-tool",
    "x-carp2-csrf": token,
  },
  body: JSON.stringify({ name }),
});
```

### 8.3 iframe 安全

- 当前没有 `sandbox`；页面可以读父窗口、带 Cookie 调 API。只安装可信插件。
- 不要用 iframe 加载第三方站点；`/plugin-client` 只应加载插件自己的文件。
- 不要用 `postMessage` 发送令牌；同源页面直接调用宿主 API 即可。
- 如果页面需要和父窗口通信，明确消息类型并校验 `origin`；不要把 `"*"` 作为 targetOrigin。

---

## 9. 预览器与浮窗

### 9.1 预览协商

核心只保留 PDF 与文本查看器；图片、音频、视频、Office、压缩包等由插件接管。

`POST /api/files/open` 的决策顺序：

1. 目录 → 文件页路由；
2. 找到匹配扩展名的 viewer（核心 + 插件，按 priority 降序）；
3. 插件 viewer 需要当前用户有 `preview` 权限；
4. 文件大小超过 `viewer.limits.maxBytes` 的 viewer 跳过；
5. `surface=float` → 返回 iframe plan，宿主打开浮窗；
6. `surface=page` → 返回 `/preview/session/<sid>`，整页 iframe；
7. 没有 viewer：有 `download` 权限 → 下载；否则 403。

`GET /api/files/capabilities?path=...` 返回当前文件可用的 viewers/actions，前端用它决定菜单。

### 9.2 预览会话

打开 viewer 时宿主创建会话，TTL 12 小时，保存在内存中；重启服务后失效。

```http
GET /api/preview/sessions/:id
```

返回：

```json
{
  "session": {
    "id": "...",
    "viewerId": "image",
    "pluginId": "image-viewer",
    "path": "photos/a.jpg",
    "file": { "name": "a.jpg", "ext": "jpg", "size": 12345, "mtime": "..." },
    "expiresAt": 1730000000000
  },
  "urls": {
    "raw": "/api/preview/sessions/.../raw",
    "page": "/plugin-client/image-viewer/client/viewer.html?session=..."
  }
}
```

- 需要 `preview` 权限。
- `DELETE /api/preview/sessions/:id` 需要 CSRF；页面关闭时调用。
- `GET .../raw` 返回原文件流，带 `X-Frame-Options: SAMEORIGIN`，可直接给 `<img>`/`<video>`。
- 浮窗 URL 由宿主生成，已带 `session` 和 `surface=float`；**不要从 `plan.url` 末段解析 session id**，从 `session` 查询参数取。

### 9.3 页面 viewer 协议

页面 viewer 由 `/preview/session/<sid>` 外壳加载，外壳会监听：

| 消息 | 方向 | 说明 |
|---|---|---|
| `carp2.viewer.close` | viewer → 外壳 | 关闭预览，删除会话并返回上一页 |
| `carp2.viewer.error` | viewer → 外壳 | `{message}`，显示错误 |
| `carp2.viewer.ready` | viewer → 外壳 | 可选，外壳当前不处理 |

`postMessage` 时使用 `window.parent.postMessage({type}, location.origin)`，不要用 `"*"`。

### 9.4 浮窗协议

浮窗容器与 iframe 同源，只接受 `event.origin === location.origin` 的消息。

viewer → 宿主：

| 消息 | 数据 | 说明 |
|---|---|---|
| `carp2.float.ready` | `{title, playing, listOpen, time, duration, videoWidth, videoHeight}` | 播放器就绪 |
| `carp2.float.state` | 同上 | 播放状态变化 |
| `carp2.float.error` | `{message}` | 显示错误并停止 |
| `carp2.float.stopped` | — | 停止并移除浮窗 |
| `carp2.float.close` | — | 收进顶栏栏位（继续播放） |
| `carp2.viewer.close` | — | 兼容页面 viewer 协议；浮窗中表示关闭并移除窗口 |

宿主 → viewer：

| 消息 | 数据 | 说明 |
|---|---|---|
| `carp2.float.pause` | — | 被同栏位其他媒体抢占时暂停 |
| `carp2.float.stop` | — | 停止播放 |
| `carp2.float.toggle-list` | `{open}` | 显示/隐藏播放列表 |

浮窗配置见 4.3。`closeMode: "stop"` 的关闭按钮会停止并移除；`"collapse"` 收进栏位。`dockSlot` 相同的窗口共用一个栏位，同一时刻只有一个出声；`autoCollapse` 的窗口在点击页面其他区域时收起（音频常用，视频建议 false）。

### 9.5 一个最小 viewer

`plugin.json`：

```json
{
  "viewers": [{
    "id": "image",
    "label": "图片",
    "ext": ["jpg", "png"],
    "entry": "client/viewer.html",
    "priority": 90,
    "surface": "page",
    "limits": { "maxBytes": 104857600 }
  }],
  "permissions": ["ui:preview"]
}
```

`client/viewer.html` 中的脚本：

```js
const sid = new URLSearchParams(location.search).get("session");
const res = await fetch("/api/preview/sessions/" + encodeURIComponent(sid), {
  credentials: "same-origin",
});
const payload = await res.json();
if (!res.ok || !payload.ok) throw new Error("预览会话不存在");
const data = payload.data;
const img = document.querySelector("img");
img.src = data.urls.raw;

function close() {
  window.parent.postMessage({ type: "carp2.viewer.close" }, location.origin);
}
document.querySelector("#close").addEventListener("click", close);
```

浮窗 viewer 还需要发送 `carp2.float.ready/state`，并在收到 `pause/stop/toggle-list` 时控制播放器。

---

## 10. 设置、数据与日志

### 10.1 设置

- 清单 `settings` 定义键、类型、默认值；管理页保存时验证类型/选项。
- 服务端 `ctx.settings.<key>` 读取；设置更新后插件重启，`activate` 重新执行。
- 前端模块 `api.settings` 只包含 `clientSettings` 白名单；页面插件可通过自己的 GET 接口返回需要的值。
- 设置存 DB `plugin.<id>.<key>`，不是插件数据目录里的 JSON。

### 10.2 数据目录

```text
<dataHome>/data/plugins/<id>/
```

- 插件进程可写；`ctx.dataDir` 和 `CARP2_PLUGIN_DATA` 指向它。
- 插件安装目录只读，运行期文件不要写安装目录。
- 删除插件不会删数据目录；重新安装同 id 会复用。
- 卸载/升级时请自行处理旧文件格式；当前没有 `dataVersion` 或自动迁移框架。

### 10.3 日志

```js
ctx.log("info", "任务完成");
ctx.log("error", "下载失败：" + err.message);
```

- 写到宿主日志（`<dataHome>/logs/app-YYYY-MM-DD.log`），带 `[plugin:<id>]` 前缀。
- 不要打印密码、Cookie、令牌、完整 URL 查询串。
- `console.log` 不是稳定日志通道；用 `ctx.log`。
- 子进程 stderr 会被宿主截取到日志；stdout 不保证被消费。

---

## 11. 打包、安装与升级

### 11.1 ZIP 结构

推荐根目录直接放插件内容：

```text
my-tool.zip
├─ plugin.json
├─ server/
├─ client/
└─ assets/
```

也可以只有一个顶层目录（如 `my-tool/`），安装器会找到含 `plugin.json` 的根。

限制：ZIP ≤ 20 MB；解压后 ≤ 50 MB；≤ 2000 个文件；深度 ≤ 8；拒绝符号链接、绝对路径、`..`。插件安装不会执行 `npm install`，第三方依赖需随包携带或打包进入口文件。

### 11.2 版本与升级

- 插件版本独立于 carp2 版本；`plugin.json.version` 用 semver。
- 同 id 高版本 → 升级；同版本 → 409；低版本 → 需要 `?downgrade=1` 二次确认。
- 升级会保留设置和 `data/plugins/<id>/`；旧插件目录进 `plugin-trash`，失败回滚。
- 升级后 `activate` 重新执行；如果需要数据迁移，在 `activate` 里检测旧版本文件并迁移，迁移前备份。

### 11.3 安装器行为

- 安装/升级/删除只允许超级管理员，要求 CSRF。
- 安装成功后不会自动清理数据目录；删除插件目录也不删除数据。
- 卸载时不会调用 `deactivate` 以外的钩子；进程被停止。

---

## 12. 测试与调试

### 12.1 三层测试

1. 纯单元：参数校验、状态映射、错误转换；
2. 契约/mock：mock 外部 HTTP，覆盖 401/403、超时、空数据、异常 JSON；
3. 真实集成：真实外部服务只跑关键路径，测试结束清理任务/文件。

### 12.2 插件测试骨架

`scripts/create-plugin.mjs` 默认生成 `packages/server/test/<id>.test.ts`，使用 `copyTemplatePlugin` 或 `copyPluginDir` 装载插件，起真实的 `PluginHost`，覆盖：

- GET 接口返回；
- 写接口缺少 CSRF 头被拒绝；
- 合法写接口成功；
- 路径越界/权限错误。

运行：

```bash
pnpm exec vitest run packages/server/test/my-tool.test.ts --pool=threads --maxWorkers=1
```

仓库里的 `packages/server/test/plugin-template.test.ts` 是完整参考；`packages/server/test/helpers/plugin-template.ts` 提供 `copyTemplatePlugin`/`copyPluginDir`/`REPO_ROOT`。

### 12.3 调试清单

| 现象 | 排查 |
|---|---|
| 插件状态 error | 看管理页错误文本；`plugin.json` JSON 语法、id 与目录名、engine 范围、入口文件是否存在 |
| 页面 404 | `client.nav[].path`/`viewers[].entry` 是否 `.html`，文件是否在插件目录内 |
| 接口 403 `plugin_permission` | 是否声明 `http:route`；写能力是否声明 `fs:write` |
| 接口 404 | 插件是否启用、进程是否 active、路径是否精确匹配 |
| `plugin_no_scope` | 在钩子/定时器里调用了 `ctx.fs`；改用 retain token |
| `plugin_path_outside` | 路径越出用户根，或父目录是符号链接 |
| `quota_exceeded` | 用户配额不足（含未完成上传） |
| 插件进程反复崩溃 | 看日志 `[plugin:<id>]`；1 分钟 3 次后自动禁用 |
| 前端改了没生效 | 插件版本是否变化/强刷；`build-plugins.mjs` 是否重建 vendor |
| 打包后安装失败 | 用 `zip`/`Compress-Archive` 而不是 GNU tar；检查根目录 `plugin.json` |

---

## 13. 安全清单

发布前逐项确认：

- [ ] 只申请必要权限；不声明未使用的 `jobs`/`media:probe`。
- [ ] 所有写接口校验 Origin/Referer host、`x-carp2-plugin`、`x-carp2-csrf`。
- [ ] 令牌随机生成，不写死，不通过 GET 响应以外的方式泄露；日志不打印。
- [ ] 外部请求有超时、重试上限、错误映射；抓取 URL 拒绝 localhost/私网/链路本地/云元数据，并在 DNS 解析后校验。
- [ ] 用户文件只通过 `ctx.fs`；不直接 `node:fs` 写用户目录。
- [ ] 路径不拼 `..`/绝对路径；导入文件源在 `ctx.dataDir` 内。
- [ ] 上传文件校验大小、数量、扩展名、魔数；不信任文件名。
- [ ] HTML 用 `textContent`/DOM 构建，不要 `innerHTML` 拼接外部数据；如必须，使用白名单 sanitizer。
- [ ] iframe 不加载第三方页面；不把宿主令牌发给第三方。
- [ ] 错误信息不返回内部路径、凭据、完整 URL 查询串。
- [ ] 删除/覆盖操作在 UI 明确说明保留什么、删除什么。
- [ ] 插件包不含测试数据、密钥、内网地址、用户文件。
- [ ] 插件前端与主站同源；只安装可信来源。

---

## 14. 6.1.0 的能力边界

这些不是“配置问题”，是当前版本的硬限制，设计插件时请绕开：

1. **没有插件 JobQueue**：`jobs` 权限已声明但未实现；核心任务队列没有开放给插件。需要后台任务时，插件自己维护定时器/状态文件，并处理重启恢复。
2. **没有流式/二进制 HTTP**：插件 HTTP 固定返回 200 JSON，不能设置状态码、响应头、Content-Type 或流。大文件下载/视频流请复用宿主的预览会话或 `ctx.fs.importFile`，不要试图在 `/p/` 里返回字节流。
3. **没有二进制文件能力**：`ctx.fs` 只有文本读写、目录、改名、删除、导入；没有二进制读/写、分块、copy/move 目录。
4. **没有插件依赖/迁移/卸载钩子**：不执行 npm install；升级不自动迁移数据；卸载不清理 `data/plugins/<id>/`；无签名/市场。
5. **前端 iframe 无 sandbox、同源**：插件页面可以读父页面和 Cookie；安全边界靠“可信来源”。
6. **部分 UI 权限未强制**：`ui:preview`、`ui:menu` 当前没有单独校验；`jobs`、`media:probe` 未实现。
7. **`ctx.fs.retain` token 只支持 `mkdir`、`quota`、`importFile`**：后台不能 `writeText/list/readText/rename/remove`。
8. **`ctx.fs.mkdir`/`rename` 不立即刷新搜索索引**：文件列表按磁盘读取可见，搜索索引依赖巡检/重建。
9. **插件安装器用系统 ZIP 读取**：不接受符号链接；大包/大解压体积有限制。
10. **`pack-plugin.mjs` 的 `tar -a` 在 GNU tar/Linux 上不可靠**：用 `zip` 或 PowerShell 打包。

如果这些限制会阻断你的插件，优先考虑改主框架的通用能力，而不是在插件里绕过安全边界。

---

## 15. API 速查表

### 15.1 插件管理

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/plugins` | 超管 | 分页列表、状态、侧栏可见性 |
| POST | `/api/plugins/scan` | 超管 | 重新扫描插件目录 |
| POST | `/api/plugins/:id/enable` | 超管 | 启用并加载 |
| POST | `/api/plugins/:id/disable` | 超管 | 卸载并禁用 |
| PUT | `/api/plugins/:id/settings` | 超管 | 保存设置并重启插件 |
| POST | `/api/plugins/install` | 超管 | 上传 zip 安装/升级 |
| DELETE | `/api/plugins/:id` | 超管 | 删除插件（数据保留） |
| PUT | `/api/plugins/:id/sidebar` | 超管 | 侧栏显示/隐藏 |
| PUT | `/api/plugins/order` | 超管 | 侧栏排序 |
| GET | `/api/plugins/enabled` | 登录 | 已启用插件的前端入口 |

### 15.2 插件运行时

| 接口 | 说明 |
|---|---|
| `ctx.fs.list/stat/readText/quota` | 读能力 |
| `ctx.fs.writeText/mkdir/rename/remove/importFile` | 写能力 |
| `ctx.fs.retain/release` | 后台作用域 |
| `ctx.http.get/post/put/delete` | 插件路由 |
| `ctx.hooks.on/off` | 生命周期事件 |

### 15.3 预览

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/files/open` | 打开文件，返回 page/float/download plan |
| GET | `/api/files/capabilities` | 当前文件可用 viewer/action |
| GET | `/api/preview/sessions/:id` | 预览会话元数据 |
| DELETE | `/api/preview/sessions/:id` | 关闭会话 |
| GET | `/api/preview/sessions/:id/raw` | 原始文件流 |
| GET | `/api/s/:sid/view` | 公开分享仅预览 |
| GET | `/api/s/:sid/archive` | 公开分享目录打包 |

---

## 16. 完整示例

### 16.1 服务端 + 侧栏页面（模板）

最短路径是生成模板，然后把业务替换掉：

```bash
node scripts/create-plugin.mjs my-tool --name "我的工具"
```

模板包含：

- `server/index.mjs`：`activate`、GET `/summary`、POST `/folders`（CSRF 三重校验）、`ctx.fs.list/mkdir`；
- `client/index.html` + `app.js`：加载/空/错误态，逐条 `textContent` 渲染，移动端布局；
- `client/host.css`：复制宿主主题变量；
- `README.md`：安装/配置/排障模板；
- `packages/server/test/my-tool.test.ts`：装载真实 `PluginHost`，覆盖 GET、CSRF 拒绝、创建目录。

### 16.2 只注册文件菜单

```js
// client/index.mjs
export default function install(api) {
  api.menu.register("file", {
    label: "统计选中文件",
    async action(ctx) {
      const res = await ctx.http("/count", {
        method: "POST",
        body: JSON.stringify({ paths: ctx.selection }),
      });
      await ctx.alert("共 " + res.count + " 个文件");
    },
  });
}
```

```js
// server/index.mjs
export function activate(ctx) {
  ctx.http.post("/count", (_ctx, req) => {
    const paths = Array.isArray(req.body?.paths) ? req.body.paths : [];
    return { count: paths.length };
  });
}
```

### 16.3 只做皮肤

```js
// client/index.js
export default function install(api) {
  api.theme.register({
    id: "my-skin",
    label: "我的皮肤",
    css: "/plugin-client/my-skin/client/theme.css",
  });
}
```

`plugin.json` 需要 `"permissions": ["ui:style"]`，并在 `client.skin.css` 声明同一份 CSS 以消除首屏闪烁。

---

## 附录：最小清单与调试命令

```json
{
  "id": "hello-again",
  "name": "再打个招呼",
  "version": "0.1.0",
  "engine": ">=1.0.0 <3.0.0",
  "description": "最小插件",
  "author": "you",
  "server": "server/index.mjs",
  "permissions": ["http:route", "fs:read"],
  "settings": [
    { "key": "greeting", "type": "string", "default": "你好", "label": "问候语" }
  ],
  "clientSettings": ["greeting"]
}
```

```bash
# 扫描并查看插件状态
curl -s -b cookie.txt http://127.0.0.1:9012/api/plugins | jq

# 触发扫描（超管 + CSRF）
curl -s -X POST -b cookie.txt -H "x-csrf-token: $CSRF" \
  http://127.0.0.1:9012/api/plugins/scan

# 直接访问插件接口
curl -s -b cookie.txt http://127.0.0.1:9012/p/hello-again/ping

# 单插件测试
pnpm exec vitest run packages/server/test/hello-again.test.ts --pool=threads --maxWorkers=1
```

> 本手册描述 6.1.0 的实际行为；如果后续版本新增 JobQueue、流式 HTTP 或二进制能力，请以对应版本的 `/guide/plugins` 与源码为准。
