document.getElementById("ping").addEventListener("click", async () => {
  const out = document.getElementById("out");
  out.textContent = "请求中…";
  try {
    const res = await fetch("/p/hello/ping", { credentials: "same-origin" });
    out.textContent = res.status + " " + (await res.text());
  } catch (err) {
    out.textContent = "请求失败：" + err;
  }
});
