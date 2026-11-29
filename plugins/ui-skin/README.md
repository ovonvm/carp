# ui-skin — 极光皮肤

提供两套皮肤：「极光 · 基础」（浅紫工作区 + 玻璃顶栏）与「极光 · 完整」（渐变强调色 + 光晕 + 玻璃材质）。主体内置的「素白」皮肤不依赖本插件。

- 权限：`ui:style`（允许向宿主注册皮肤）。
- 入口：`client/index.js`，通过 `api.theme.register({ id, label, css, preview })` 注册。
- 样式：`client/skins/aurora-base.css`（极光 · 基础）与 `client/skins/aurora.css`（极光 · 完整），只覆盖颜色/材质/动效令牌与少量装饰，不改布局与交互。
- 在「设置 → 外观」选择皮肤；停用插件时自动回退到内置「素白」皮肤。
