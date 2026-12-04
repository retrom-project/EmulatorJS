# Retrom 的 EmulatorJS 4.2.3 分支

维护分支为 `retrom/4.2.3`，基线是上游 `v4.2.3`
（`e150dc0491ae747028919fb82d6598954976ede6`）。`main` 保持上游镜像。
本仓库维护浏览器前端和历史核心产物的独立分发；核心源码仍由各核心仓库维护。

## 迁移范围

Retrom 原来通过 4.3.0-pre 使用的六个核心是 bsnes、genesis_plus_gx_wide、
freeintv、azahar、dosbox_pure 和 supermodel。本分支已补齐它们的系统注册、
线程/WebGL2 要求、状态导出接口、控制器端口、完整归档模式和启动等待。
Mega Drive Wide 卡带沿用原始 ROM，不生成 CD cue。

bsnes、Azahar、DOSBox Pure 和 Supermodel 继续从已有核心 fork 的固定发布获取。
`retrom-imports.json` 冻结其余 34 个历史核心的 data/report、PPSSPP 资源和共享
cores.json，包括已使用的 freeintv、Mega Drive Wide 及 EJS PPSSPP。
Retrom 的 PSP 产品绑定仍使用独立 PPSSPP。

导入清单记录已发布 Provider 的身份、各文件的大小、SHA-256 和原始来源。
`origin` 只用于追溯，打包时不访问它。历史 `.data` 原样保留，拆包不改变
核心二进制或存档格式，也不重新下载 `4.2.3.7z`、`4.3.0-pre.7z`。

## 前端与核心分别构建

需要 Node 24 与 `7z`：

```bash
npm ci
npm test
npm run build
```

默认构建只读取前端源码和锁定的 npm 依赖，不读取核心导入清单、下载种子或安装
`@emulatorjs/cores`。输出 `dist/emulatorjs.7z` 和
`dist/retrom-frontend-release.json`。前端归档含 loader、JavaScript/CSS、
解压组件、本地化资源和前端 LICENSE，没有 `.data`、report 或 PSP 核心资源。

历史产物只在显式核心构建时读取：

```bash
# 单个历史核心；不会额外构建前端、共享元数据或其他核心。
npm run cores:build -- --core freeintv

# 可重复指定；共享 cores.json 由独立组件管理。
npm run cores:build -- --core genesis_plus_gx_wide --core shared-metadata

# 首次迁移全部历史文件时显式选择。
npm run cores:build -- --all
```

每核输出 `emulatorjs-core-<core>.7z` 和 `retrom-core-<core>-release.json`。
归档包含该核的 data、report 和专属资源；`ppsspp-assets.zip` 仅随 ppsspp。
共享组件输出 `emulatorjs-shared-metadata.7z` 和
`retrom-shared-metadata-release.json`，包含 cores.json 及导入来源记录。

所有组件索引形状相同：

```json
{
  "schemaVersion": 1,
  "id": "emulatorjs-core-freeintv",
  "archive": {"name": "emulatorjs-core-freeintv.7z", "format": "7z", "sizeBytes": 123, "sha256": "..."},
  "files": [{"path": "data/cores/freeintv-wasm.data", "sizeBytes": 123, "sha256": "..."}],
  "provenance": {"kind": "historical-import", "sourceCommit": null}
}
```

`files` 列出归档全部成员的原始路径、大小和摘要。runtime 为该索引绑定固定
repository/tag/commit，并映射到 Provider 的最终安装路径。索引不猜测未来 tag
或把打包脚本当前 HEAD 当作历史核心源码提交。

每核 `licenses/cores/<core>/` 保留嵌套 `.data` 中的 core.json、build.json，
以及存在时的 license.txt，另附 PROVENANCE.json。26 个历史核心有嵌套许可，
desmume、desmume2015、fbalpha2012_cps1、handy、opera、smsplus、stella2014、
yabause 的历史包没有许可文件。索引显式记录这些缺失；历史包未记录核心源码
commit，因此 sourceCommit 为 null，保留核心仓库和构建仓库来源。
这次拆分不补造历史源码归档或许可证据。

## 首次迁移的种子

核心构建可显式使用本地已验证的导入目录：

```bash
RETROM_EMULATORJS_IMPORT_ROOT=/absolute/verified/import-root npm run cores:build -- --core freeintv
```

只校验所选组件的输入；本地目录不需要包含其他核心。没有该环境变量时，
核心构建才读取 `.cache/core-imports.7z`，缓存缺失才下载清单固定的种子 URL。
种子必须同时通过整个归档及所用成员的大小、摘要校验。

首次迁移从 `sourceProvider` 指定的已发布 Provider 提取历史成员，以清单摘要
核验后生成种子。种子只是迁移输入，不随后续前端或核心发行重复上传。
初次候选尚未发布种子时，使用本地验证目录构建、验证独立组件；不得把计划中的
种子 URL 当作已经存在的正式资产。种子本身若需提供给 CI，必须另行完成这一次
初始化；普通组件发布工作流不会上传它。

## 只发布变更的组件

`.github/workflows/retrom-release.yml` 由人工触发，输入已存在的不可移动 annotated
tag（`retrom-core-4.2.3-rN`，候选可加 `-rc.N`）及逗号分隔的组件选择。
选择 `frontend` 只发布前端；选择 `freeintv` 只发布该核；`shared-metadata`
单独更新共享元数据。`all` 只用于首次导入。

工作流先验证 tag/HEAD/干净工作树，执行测试并生成精确发布计划，再校验归档、
索引和上传文件的摘要。发布前再次核对远端 tag。只上传所选归档、对应索引和
LICENSE，不使用通配符、不上传种子、其他核心或旧 dist 文件，也不覆盖已有 Release。

前端修改只需一个新前端 tag。修改核心源码时，在该核心的维护 fork 构建并发布
新产物，然后让 runtime 仅更新该组件引用；无需为所有核心创建各自的新 fork，
也无需把所有核心按新 tag 发一遍。历史导入只是固定字节的分发基线，不是源码
构建系统；新源码不能通过修改本清单来代替正常的核心构建。

runtime 的安装清单始终保留完整依赖快照，未变组件继续引用旧 tag 和摘要。
这与发布时只上传变更组件相互独立。Retrom 安装器与 PFB 下载方式的切换由后续
消费者改造处理。
