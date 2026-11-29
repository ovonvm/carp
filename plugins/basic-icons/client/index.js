const SCHEMES = new Set(["smart", "a", "b", "c", "d"]);

/** 基础图标加强：注入样式表，并把当前方案写到 html[data-icon-pack]。 */
export function install(api) {
  const scheme = SCHEMES.has(String(api.settings?.scheme ?? "")) ? String(api.settings.scheme) : "smart";
  const href = new URL("./basic-icons.css", import.meta.url).href;
  const existing = document.querySelector('link[data-basic-icons="1"]');
  const link = existing ?? document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.dataset.basicIcons = "1";
  if (!existing) document.head.appendChild(link);
  document.documentElement.dataset.iconPack = scheme;
  return () => {
    link.remove();
    delete document.documentElement.dataset.iconPack;
  };
}
