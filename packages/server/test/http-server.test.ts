import { describe, expect, it, vi } from "vitest";
import type { App } from "../src/app.js";
import { createHttpServer } from "../src/http/server.js";
import type { Logger } from "../src/logger.js";

function fakeLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child() {
      return this;
    },
  } as unknown as Logger;
}

function fakeSocket() {
  return {
    writable: true,
    destroyed: false,
    end: vi.fn(),
    destroy: vi.fn(),
  };
}

const app = {} as App;

describe("HTTP clientError 处理", () => {
  it("浏览器取消连接时只记 debug，并直接销毁 socket", () => {
    const log = fakeLogger();
    const server = createHttpServer(app, log, "/tmp");
    const socket = fakeSocket();
    const err = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });

    server.emit("clientError", err, socket as never);

    expect(log.warn).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenCalledTimes(1);
    expect(socket.destroy).toHaveBeenCalledTimes(1);
    expect(socket.end).not.toHaveBeenCalled();
    server.close();
  });

  it("真正的解析错误仍记录 warn 并返回 400", () => {
    const log = fakeLogger();
    const server = createHttpServer(app, log, "/tmp");
    const socket = fakeSocket();
    const err = Object.assign(new Error("Parse Error"), { code: "HPE_INVALID_METHOD" });

    server.emit("clientError", err, socket as never);

    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.debug).not.toHaveBeenCalled();
    expect(socket.end).toHaveBeenCalledWith("HTTP/1.1 400 Bad Request\r\n\r\n");
    expect(socket.destroy).not.toHaveBeenCalled();
    server.close();
  });

  it("socket 已销毁时不再写响应", () => {
    const log = fakeLogger();
    const server = createHttpServer(app, log, "/tmp");
    const socket = { ...fakeSocket(), writable: false, destroyed: true };

    server.emit("clientError", Object.assign(new Error("boom"), { code: "HPE_HEADER_OVERFLOW" }), socket as never);

    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(socket.end).not.toHaveBeenCalled();
    server.close();
  });
});
