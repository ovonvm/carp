# 文件整理助手（file-organizer）

把某个目录第一层的文件按扩展名移进「图片 / 视频 / 音频 / 文档 / 压缩包 / 代码与配置 / 其他」分类文件夹。只移动，不删除；目标重名自动加 `(1)`。

## 使用

1. 在管理页「插件」里重新扫描并启用本插件；
2. 左侧导航打开「文件整理助手」；
3. 输入要整理的目录（相对“我的文件”根目录，留空表示根目录），点「分析」；
4. 取消不想移动的分类，点「开始整理」。整理完会显示移动数量与失败项。

## 分类

| 文件夹 | 典型扩展名 |
|---|---|
| 图片 | jpg/jpeg/png/gif/webp/bmp/svg/heic/avif/tif/raw 等 |
| 视频 | mp4/mkv/avi/mov/wmv/flv/webm/m4v/ts 等 |
| 音频 | mp3/flac/wav/aac/ogg/m4a/wma/ape/opus |
| 文档 | pdf/doc/docx/xls/xlsx/ppt/pptx/txt/md/csv/epub 等 |
| 压缩包 | zip/rar/7z/tar/gz/bz2/xz/zst/iso 等 |
| 代码与配置 | js/ts/json/yaml/html/css/py/java/go/rs/sh/ps1 等 |
| 其他 | 未匹配到以上扩展名，或无扩展名 |

## 配置

| 键 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `maxFiles` | number | 500 | 单次最多处理的文件数，范围 20–2000 |
| `includeHidden` | boolean | false | 是否包含以 `.` 开头的隐藏文件 |

## 权限

- `http:route`：注册 `GET /plan`、`POST /apply`；
- `fs:read`：列目录、判断目标是否重名；
- `fs:write`：建分类文件夹、移动文件。

文件操作全部经宿主 `ctx.fs`，路径被限制在当前登录用户的根目录内；插件进程本身不能直接访问用户目录。

## 行为与限制

- 只处理所选目录的第一层文件，子目录原样保留；
- 不覆盖已有文件：目标同名时追加 ` (1)`、` (2)`…，最多 99 次；
- 不删除任何文件，失败项会在结果里列出（例如源文件在分析后被移走）；
- 没有自动撤销：需要还原时在文件页手动移回；
- `.carp2-recycle` 回收站目录不会被扫描或写入；
- 单次最多处理 `maxFiles` 个文件，超出部分会提示“本次只处理前 N 个”。

## 开发

```bash
export PATH='D:\dshwork\tools\node:'"$PATH"
cd /d/dshwork/carp2
pnpm exec vitest run packages/server/test/file-organizer.test.ts --pool=threads --maxWorkers=1
pnpm plugin:pack file-organizer
```

测试覆盖：分类与隐藏文件过滤、CSRF 拒绝、只移动选中分类并处理重名、拒绝越界路径。
