/** 统一的分页查询与切片，供列表 API 复用。 */
export interface PageRequest {
  page: number;
  pageSize: number;
  offset: number;
}

export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

function positiveInt(value: string | null, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
}

/** 从 URL 读取 page/pageSize；旧接口的 limit 参数作为 pageSize 兜底。 */
export function readPage(url: URL, defaultSize = 20, maxSize = 200): PageRequest {
  const page = positiveInt(url.searchParams.get("page"), 1);
  const pageSize = Math.min(
    positiveInt(url.searchParams.get("pageSize") ?? url.searchParams.get("limit"), defaultSize),
    maxSize,
  );
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function pageSlice<T>(items: T[], request: PageRequest): PageResult<T> {
  return {
    items: items.slice(request.offset, request.offset + request.pageSize),
    total: items.length,
    page: request.page,
    pageSize: request.pageSize,
  };
}
