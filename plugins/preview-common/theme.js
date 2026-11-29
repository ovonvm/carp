(() => {
  const root = document.documentElement;
  const host = window.parent;
  if (!host || host === window) return;

  const hostVars = [
    "--bg", "--surface", "--surface-2", "--border", "--text", "--muted",
    "--accent", "--accent-weak", "--accent-text", "--danger", "--ok", "--ok-weak",
    "--radius", "--radius-sm", "--font", "--mono",
  ];
  const aliases = {
    "--panel": "--surface",
    "--panel-2": "--surface-2",
    "--line": "--border",
    "--accent-soft": "--accent-weak",
    "--track": "--border",
    "--hover": "--surface-2",
  };
  let frame = 0;

  function apply() {
    let doc;
    try {
      doc = host.document;
    } catch {
      return;
    }
    if (!doc || !doc.documentElement) return;
    const source = doc.documentElement;
    const styles = host.getComputedStyle(source);
    for (const name of hostVars) {
      const value = styles.getPropertyValue(name).trim();
      if (value) root.style.setProperty(name, value);
      else root.style.removeProperty(name);
    }
    for (const [local, remote] of Object.entries(aliases)) {
      const value = root.style.getPropertyValue(remote);
      if (value) root.style.setProperty(local, value);
    }
    const mode = source.dataset.mode
      || (host.matchMedia && host.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    root.dataset.mode = mode;
    root.dataset.skin = source.dataset.skin || "";
    root.dataset.accent = source.dataset.accent || "";
    root.style.colorScheme = mode === "dark" ? "dark" : "light";
  }

  function schedule() {
    if (frame) host.cancelAnimationFrame(frame);
    frame = host.requestAnimationFrame(apply);
  }

  apply();
  addEventListener("load", apply);
  try {
    new MutationObserver(schedule).observe(host.document.documentElement, {
      attributes: true,
      attributeFilter: ["data-mode", "data-skin", "data-accent", "lang", "class"],
    });
  } catch {
    /* parent stylesheet changes are best-effort */
  }
})();
