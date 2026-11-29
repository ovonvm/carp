export default function install(api) {
  api.menu.register("file", {
    label: "打个招呼",
    async action(ctx) {
      const data = await ctx.http("/ping");
      ctx.alert(`服务器说：${data.greeting} · 当前用户：${data.user}`);
    },
  });
  return { uninstall() {} };
}
