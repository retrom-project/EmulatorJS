# Retrom 的 EmulatorJS 前端分支

维护分支为 `retrom/4.2.3`，基线是上游 `v4.2.3`
（`e150dc0491ae747028919fb82d6598954976ede6`）。`main` 保持上游镜像。
功能分支从维护分支创建，前端源码和打包逻辑都在本仓库维护。

## 迁移范围

Retrom 原来通过 4.3.0-pre 前端使用的六个核心是 bsnes、
genesis_plus_gx_wide、freeintv、azahar、dosbox_pure 和 supermodel。
本分支补齐这些核心的系统注册、线程/WebGL2 要求、状态导出接口、控制器端口设置、
完整归档模式和启动等待。
Mega Drive Wide 的卡带沿用原始 ROM 文件，不生成 CD cue。
运行时仍分别从已有核心 fork 获取 bsnes、Azahar、DOSBox Pure 和 Supermodel 的
固定产物。本仓库不重新编译这些核心。

`retrom-imports.json` 冻结其余发行包成员，包括 freeintv 和 Mega Drive Wide
已经使用的二进制及 EJS PPSSPP 文件。EJS PPSSPP 继续保留在 Provider 中；
Retrom 的 PSP 产品绑定仍使用独立的 PPSSPP。
清单记录迁移时已发布 Provider 的身份、每个文件的大小、SHA-256 和上游来源。
`origin` 仅用于追溯，不参与下载。此次迁移不改变核心二进制或存档格式。

## 构建

需要 Node 24 与 `7z`：

```bash
npm ci
npm test
npm run build
```

构建只读取源码、锁定的 npm 依赖和本 fork 的固定 `core-imports.7z`，不下载上游
`4.2.3.7z`、`4.3.0-pre.7z`，也不安装浮动的 `@emulatorjs/cores`。
导入包与每个成员都必须通过清单中的大小和摘要校验。输出为
`dist/emulatorjs.7z` 与 `dist/retrom-frontend-release.json`。

首次创建导入种子时，从 `retrom-imports.json.sourceProvider` 指定的已验证
Provider 按 `origin.tag` 对应的旧目录提取清单成员至 `data/cores/`；逐文件校验
后使用下列选项打包。该操作仅用于首次迁移，不属于常规构建。

```bash
7z a -t7z -mx=1 -mmt=1 -mtm=off -mtc=off -mta=off /absolute/output/core-imports.7z .
```

候选验证可显式使用同一清单验证过的本地导入目录：

```bash
RETROM_EMULATORJS_IMPORT_ROOT=/absolute/verified/import-root npm run build
```

首次发行必须在同一个不可移动的 fork tag 上同时提供清单固定的导入种子和
构建产物；先完成本地候选验收，再发布。后续前端发行继续引用该种子的固定
URL 与摘要，无需重复发布导入种子。只有实际替换导入成员时才更新其清单。

## 与 retrom-runtime 配对

fork tag 使用 `retrom-core-4.2.3-rN`，候选可使用 `-rc.N` 后缀。
retrom-runtime 的 `src/providers/emulatorjs/source-catalog.ts` 固定 repository、
tag、commit、资产名、大小、SHA-256 和 adapter ABI。候选包先在命名 PFB 中验收，
随后才更新正式发布引用。

这一阶段仍输出包含前端和未单独维护核心的完整 EmulatorJS 包；runtime 仍按
现有 Provider Bundle 与 chunk 发布、下载，不引入新的部署清单或下载服务。
修改已有独立 fork 的核心时，只更新对应 fork 的固定产物引用。

验收需要真实 Retrom Review Preview 和 Product Launch，六个核心均进入实际游戏，
验证标准手柄方向、开始/确认和主要动作，以及旧存档在新 Launch 恢复后继续输入。
另外使用空目录验证打包和首次 Provider 安装的请求中不存在旧 pre 发行包。
