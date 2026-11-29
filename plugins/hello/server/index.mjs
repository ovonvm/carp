export function activate(ctx) {
  ctx.log("info", "hello 插件已加载");

  ctx.http.get("/ping", (ctx, req) => ({
    pong: true,
    greeting: ctx.settings.greeting,
    user: req.user.username,
  }));

  ctx.hooks.on("fs.afterUpload", (payload) => {
    ctx.log("info", `插件看到上传完成：${payload?.path ?? "?"}`);
  });

  return { deactivate() { ctx.log("info", "hello 插件已卸载"); } };
}
