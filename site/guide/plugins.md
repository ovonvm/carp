# 插件与皮肤

carp2 的插件是独立目录，放在 `plugins/` 下。内置插件随包发布，第三方插件可以单独安装。

## 最小插件

```text
plugins/my-plugin/
├── plugin.json
└── client/
    └── index.js
```

`plugin.json`：

```json
{
  "id": "my-plugin",
  "name": "我的插件",
  "version": "1.0.0",
  "permissions": ["ui:style"],
  "client": "client/index.js"
}
```

客户端脚本：

```js
export function setup(api) {
  api.theme.register({
    id: "my-skin",
    label: "我的皮肤",
    css: new URL("./skin.css", import.meta.url).href,
    mount(ctx) {
      // ctx.stage 是内容层下方的全屏容器
      // 返回的函数会在切换皮肤或卸载时调用
      return () => {};
    },
  });
}
```

## 皮肤能力

皮肤只能改变颜色、材质、圆角、间距和动效，不改变布局，也不隐藏功能。

- `css`：单个 CSS 文件；可以写 `null`，只使用 JS 动效。
- `mount(ctx)`：可选。`ctx` 包含 `stage`、`signal`、`mode`、`reducedMotion`。返回清理函数。
- `stage`：固定全屏、`pointer-events: none`、位于内容下方；用来放环境动效（粒子、光、网格等）。
- 必须尊重 `prefers-reduced-motion`；`ctx.reducedMotion` 为真时只渲染静态画面。

## 首屏皮肤预加载

5.0.4 起支持 `client.skin.css`：

```json
{
  "client": {
    "entry": "client/index.js",
    "skin": { "css": "client/skins/my-skin.css" }
  }
}
```

服务端会在首屏 HTML 中提前注入这个 CSS（自动带 `?v=<version>`），并在应用启动前设置好 `data-skin`，避免刷新时先闪一下基础皮肤。插件 JS 随后才注册皮肤并挂载动效。

没有声明 `client.skin.css` 的旧插件仍然可用，但会走兼容回退，可能出现很短的闪烁。

## 每日轮换

设置页可以开启“每天换一套”。轮换只保存在当前浏览器，默认按本机星期选择；点选任意皮肤会固定该皮肤并关闭每日轮换。

## 安全边界

插件由部署者安装，运行在同一页面内。只安装可信插件。网络来源的 CSS/JS 必须同源；不要从远程地址动态加载脚本。
