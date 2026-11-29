/**
 * 七日皮肤：七套同名于首页主题的应用内皮肤。
 * 每套只改色彩/材质/圆角与一层幕后动效，不改布局、不隐藏功能。
 */
import { mountAmbient } from "./ambient.js";

const css = new URL("./skins/weekly.css", import.meta.url).href;

const skins = [
  {
    id: "weekly-drawer",
    label: "抽屉",
    css,
    preview: { bg: "#f2efe6", surface: "#fbf8f0", accent: "#2f5a49" },
    mount: (ctx) => mountAmbient(ctx, "drawer"),
  },
  {
    id: "weekly-harbor",
    label: "归港",
    css,
    preview: { bg: "#e8eff0", surface: "#f7faf8", accent: "#b8752f" },
    mount: (ctx) => mountAmbient(ctx, "harbor"),
  },
  {
    id: "weekly-expiry",
    label: "保质期",
    css,
    preview: { bg: "#f4efe3", surface: "#fbf7ec", accent: "#a63a2b" },
    mount: (ctx) => mountAmbient(ctx, "expiry"),
  },
  {
    id: "weekly-blank",
    label: "留白",
    css,
    preview: { bg: "#f6f6f1", surface: "#ffffff", accent: "#2547ff" },
    mount: (ctx) => mountAmbient(ctx, "blank"),
  },
  {
    id: "weekly-dry",
    label: "晾晒",
    css,
    preview: { bg: "#f7f3e9", surface: "#fffdf6", accent: "#dd5535" },
    mount: (ctx) => mountAmbient(ctx, "dry"),
  },
  {
    id: "weekly-radio",
    label: "电台",
    css,
    preview: { bg: "#141610", surface: "#1a1c14", accent: "#e7a34b" },
    mount: (ctx) => mountAmbient(ctx, "radio"),
  },
  {
    id: "weekly-grow",
    label: "生长",
    css,
    preview: { bg: "#eef0e4", surface: "#f8f9f0", accent: "#3f6b46" },
    mount: (ctx) => mountAmbient(ctx, "grow"),
  },
];

export function install(api) {
  if (!api.theme) {
    console.warn("当前宿主缺少 ui:style 能力，跳过七日皮肤");
    return () => {};
  }
  for (const skin of skins) api.theme.register(skin);
  return () => {};
}
