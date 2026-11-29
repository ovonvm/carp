import { createRouter, createWebHistory } from "vue-router";
import { useSession } from "./stores/session";
import AccountPage from "./pages/AccountPage.vue";
import AdminBrandPage from "./pages/AdminBrandPage.vue";
import AdminPluginsPage from "./pages/AdminPluginsPage.vue";
import AdminAuditPage from "./pages/AdminAuditPage.vue";
import AdminTasksPage from "./pages/AdminTasksPage.vue";
import EditPage from "./pages/EditPage.vue";
import HomePage from "./pages/HomePage.vue";
import FavoritesPage from "./pages/FavoritesPage.vue";
import FilesPage from "./pages/FilesPage.vue";
import LoginPage from "./pages/LoginPage.vue";
import PluginHostPage from "./pages/PluginHostPage.vue";
import PreviewPage from "./pages/PreviewPage.vue";
import PreviewSessionPage from "./pages/PreviewSessionPage.vue";
import RecentPage from "./pages/RecentPage.vue";
import SetupPage from "./pages/SetupPage.vue";
import SharePage from "./pages/SharePage.vue";
import SharesPage from "./pages/SharesPage.vue";
import SettingsPage from "./pages/SettingsPage.vue";
import TasksPage from "./pages/TasksPage.vue";
import TrashPage from "./pages/TrashPage.vue";
import UsersPage from "./pages/UsersPage.vue";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "home", component: HomePage, meta: { public: true } },
    { path: "/login", name: "login", component: LoginPage },
    { path: "/setup", name: "setup", component: SetupPage },
    { path: "/files/:pathMatch(.*)*", name: "files", component: FilesPage },
    { path: "/edit", name: "edit", component: EditPage },
    { path: "/preview", name: "preview", component: PreviewPage },
    { path: "/preview/session/:id", name: "preview-session", component: PreviewSessionPage },
    { path: "/plugin/:id/:page(.*)", name: "plugin-host", component: PluginHostPage },
    { path: "/trash", name: "trash", component: TrashPage },
    { path: "/favorites", name: "favorites", component: FavoritesPage },
    { path: "/recent", name: "recent", component: RecentPage },
    { path: "/tasks", name: "tasks", component: TasksPage },
    { path: "/shares", name: "shares", component: SharesPage },
    { path: "/s/:sid", name: "share", component: SharePage, props: true, meta: { public: true } },
    { path: "/account", name: "account", component: AccountPage },
    { path: "/settings", name: "settings", component: SettingsPage },
    { path: "/admin/users", name: "users", component: UsersPage },
    { path: "/admin/brand", name: "brand", component: AdminBrandPage },
    { path: "/admin/plugins", name: "plugins", component: AdminPluginsPage },
    { path: "/admin/audit", name: "audit", component: AdminAuditPage },
    { path: "/admin/tasks", name: "admin-tasks", component: AdminTasksPage },
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
});

router.beforeEach((to) => {
  // 服务端在 `/` 直出主题页；客户端再跳到 `/` 会渲染旧 SPA，这里改成整页刷新。
  // `/?spa=1` 是主题文件缺失时的显式兜底，允许进入旧首页。
  if (to.name === "home" && !to.query.spa) {
    window.location.replace("/");
    return false;
  }
  const session = useSession();
  if (session.setupRequired) {
    if (to.name === "setup") return true;
    if (to.name === "login" || !to.meta.public) return { name: "setup" };
  }
  if (session.isLoggedIn && session.user?.mustChangePassword && to.name !== "account" && to.name !== "share") {
    return { name: "account" };
  }
  if (to.meta.public) return true;
  if (to.name === "setup") {
    return { name: session.isLoggedIn ? "files" : "login" };
  }
  if (to.name === "login") {
    return session.isLoggedIn ? { name: "files" } : true;
  }
  if (!session.isLoggedIn) return { name: "login" };
  if (session.user?.mustChangePassword && to.name !== "account") return { name: "account" };
  // 管理端所有页面共用同一道守卫。此前只挡 /admin/brand，其它页面会让
  // 普通用户先看到管理框架再被服务端 403，既慢又容易误以为页面坏掉。
  if (to.path.startsWith("/admin/") && !session.isSuper) return { name: "files" };
  return true;
});
