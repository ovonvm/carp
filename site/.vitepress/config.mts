import { defineConfig } from "vitepress";

export default defineConfig({
  lang: "zh-CN",
  title: "carp2",
  description: "一个安静、私人、可以慢慢用的文件空间。",
  base: "/carp/",
  cleanUrls: true,
  lastUpdated: false,
  head: [
    ["meta", { name: "theme-color", content: "#1b2a1e" }],
  ],
  themeConfig: {
    logo: "/logo.svg",
    nav: [
      { text: "开始使用", link: "/guide/quickstart" },
      { text: "安装", link: "/guide/install-linux" },
      { text: "插件开发", link: "/guide/plugin-development" },
      { text: "安全", link: "/guide/security" },
      { text: "更新日志", link: "/guide/changelog" },
    ],
    sidebar: {
      "/guide/": [
        {
          text: "开始",
          items: [
            { text: "五分钟上手", link: "/guide/quickstart" },
            { text: "Linux 安装", link: "/guide/install-linux" },
            { text: "Windows 便携版", link: "/guide/install-windows" },
          ],
        },
        {
          text: "使用",
          items: [
            { text: "账号与安全", link: "/guide/security" },
            { text: "插件与皮肤", link: "/guide/plugins" },
            { text: "插件开发手册", link: "/guide/plugin-development" },
            { text: "旧版 2.x", link: "/guide/legacy" },
          ],
        },
        {
          text: "关于",
          items: [
            { text: "更新日志", link: "/guide/changelog" },
          ],
        },
      ],
    },
    socialLinks: [],
    footer: {
      message: "carp2 6.1 · 从 0 重构",
      copyright: "数据留在你自己的机器上。",
    },
    outline: { label: "本页", level: [2, 3] },
    docFooter: { prev: "上一页", next: "下一页" },
  },
});
