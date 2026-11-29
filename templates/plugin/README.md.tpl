# __NAME__

carp2 插件模板生成的插件。默认演示三件事：

1. 侧栏工具页（`client/index.html`）；
2. 服务端能力层 `ctx.fs` 读取当前用户根目录；
3. 带 CSRF 校验的写操作（新建文件夹）。

## 目录

```
plugin.json        插件清单（id、版本、权限、设置、侧栏入口）
server/index.mjs   服务端入口：activate(ctx) 注册 HTTP 路由
client/index.html  插件页面（iframe 加载）
client/app.js      页面逻辑：请求 /p/__ID__/* 接口
client/app.css     页面布局（只使用 host.css 里的变量）
client/host.css    主题变量与基础样式
README.md          本文件
```

## 开发

```bash
# 运行中的 carp2 会自动扫描插件目录；修改 server 代码后需要在管理页禁用再启用
pnpm --filter @carp2/server test -- __ID__

# 打包成可分发的 zip（根目录含 plugin.json）
node scripts/pack-plugin.mjs __ID__
```

## 规则

- 用户文件只能通过 `ctx.fs`（list/stat/readText/writeText/mkdir/rename/remove），不能 `import node:fs` 操作用户目录；
- 插件安装目录只读，运行期数据写到 `process.env.CARP2_PLUGIN_DATA`；
- 写操作必须校验同源、`x-carp2-plugin` 和 `x-carp2-csrf`（参考 `checkWrite`）；
- 外部请求必须带超时；不要记录的密码、Cookie、令牌不要进日志；
- 插件没有安全沙箱之外的网络限制前，先声明好 `permissions`，只申请真正用到的能力。
