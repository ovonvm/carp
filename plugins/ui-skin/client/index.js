/**
 * 极光皮肤：通过宿主提供的 theme.register 注册皮肤样式表。
 * 样式只覆盖颜色/材质/动效令牌，不改布局与交互。
 */
export function install(api) {
  if (!api.theme) {
    console.warn("当前宿主没有 ui:style 能力，跳过皮肤注册");
    return () => {};
  }
  const baseHref = new URL("./skins/aurora-base.css", import.meta.url).href;
  const fullHref = new URL("./skins/aurora.css", import.meta.url).href;
  api.theme.register({
    id: "aurora-base",
    label: "极光 · 基础",
    css: baseHref,
    preview: { bg: "#f2f3f8", surface: "#ffffff", accent: "#8b7bff" },
  });
  api.theme.register({
    id: "aurora",
    label: "极光 · 完整",
    css: fullHref,
    preview: { bg: "#eef0ff", surface: "#ffffff", accent: "#7c5cff" },
  });
  return () => {};
}
