import type { IncomingMessage, ServerResponse } from "node:http";
import { readJsonBody } from "./body.js";

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  method: string;
  pathname: string;
  params: Record<string, string>;
  ip: string;
  /** 仅当请求带 application/json 时由 dispatch 解析。 */
  body?: unknown;
}

export type RouteHandler = (ctx: RequestContext) => Promise<void> | void;

interface Route {
  method: string;
  segments: string[];
  handler: RouteHandler;
}

export type RouteMatch = { handler: RouteHandler; params: Record<string, string> };

/**
 * 极简路由：`/api/users/:id` 形式的路径参数，不支持正则、不支持通配。
 * 够 M1 用；将来要中间件时在这里加。
 */
export class Router {
  private readonly routes: Route[] = [];

  add(method: string, pattern: string, handler: RouteHandler): this {
    this.routes.push({
      method: method.toUpperCase(),
      segments: split(pattern),
      handler,
    });
    return this;
  }

  get(pattern: string, handler: RouteHandler): this {
    return this.add("GET", pattern, handler);
  }

  post(pattern: string, handler: RouteHandler): this {
    return this.add("POST", pattern, handler);
  }

  put(pattern: string, handler: RouteHandler): this {
    return this.add("PUT", pattern, handler);
  }

  patch(pattern: string, handler: RouteHandler): this {
    return this.add("PATCH", pattern, handler);
  }

  delete(pattern: string, handler: RouteHandler): this {
    return this.add("DELETE", pattern, handler);
  }

  match(method: string, pathname: string): RouteMatch | null {
    const parts = split(pathname);
    // HTTP 语义：HEAD 复用 GET 的处理器，响应体由 Node 丢弃（媒体播放器会先用 HEAD 探测源）。
    const upper = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
    for (const route of this.routes) {
      if (route.method !== upper) continue;
      if (route.segments.length !== parts.length) continue;

      const params: Record<string, string> = {};
      let matched = true;
      for (let i = 0; i < route.segments.length; i += 1) {
        const expected = route.segments[i]!;
        const actual = parts[i]!;
        if (expected.startsWith(":")) {
          params[expected.slice(1)] = decodeURIComponent(actual);
        } else if (expected !== actual) {
          matched = false;
          break;
        }
      }
      if (matched) return { handler: route.handler, params };
    }
    return null;
  }

  /** 命中则执行 handler；未命中返回 false（由外层决定 404 或静态资源）。 */
  async dispatch(ctx: RequestContext): Promise<boolean> {
    const route = this.match(ctx.method, ctx.pathname);
    if (!route) return false;

    ctx.params = route.params;
    const contentType = ctx.req.headers["content-type"] ?? "";
    if (contentType.toLowerCase().startsWith("application/json")) {
      ctx.body = await readJsonBody(ctx.req);
    }
    await route.handler(ctx);
    return true;
  }
}

function split(pathname: string): string[] {
  return pathname.split("/").filter((segment) => segment.length > 0);
}
