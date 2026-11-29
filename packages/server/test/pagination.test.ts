import { describe, expect, it } from "vitest";
import { pageSlice, readPage } from "../src/http/pagination.js";

describe("分页参数", () => {
  it("默认第一页、每页 20 条", () => {
    const page = readPage(new URL("http://localhost/api/list"));
    expect(page).toEqual({ page: 1, pageSize: 20, offset: 0 });
  });

  it("接受 page/pageSize 并兼容旧 limit", () => {
    expect(readPage(new URL("http://localhost/?page=3&pageSize=15"))).toEqual({
      page: 3,
      pageSize: 15,
      offset: 30,
    });
    expect(readPage(new URL("http://localhost/?limit=8"))).toEqual({
      page: 1,
      pageSize: 8,
      offset: 0,
    });
  });

  it("非法值与超限值被收敛", () => {
    expect(readPage(new URL("http://localhost/?page=-2&pageSize=9999")).page).toBe(1);
    expect(readPage(new URL("http://localhost/?pageSize=9999")).pageSize).toBe(200);
  });
});

describe("分页切片", () => {
  it("返回当前页数据与总数", () => {
    const items = Array.from({ length: 23 }, (_, index) => index + 1);
    const result = pageSlice(items, { page: 2, pageSize: 10, offset: 10 });
    expect(result.items).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(result.total).toBe(23);
    expect(result.page).toBe(2);
    expect(result.pageSize).toBe(10);
  });

  it("超过末页返回空数组", () => {
    const result = pageSlice([1, 2, 3], { page: 3, pageSize: 2, offset: 4 });
    expect(result.items).toEqual([]);
    expect(result.total).toBe(3);
  });
});
