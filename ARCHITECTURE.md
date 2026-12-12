# IceDay 系统架构与接口文档

> 适用版本：当前工作树（基于 `0.33.0`，含尚未发布的新增功能）。最后整理：2026-12-10。
>
> 这份文档面向后续开发者与 AI 协作者：先讲**系统怎么分层**，再讲**数据长什么样**，然后按**业务链路**把功能串起来，最后给出**完整接口清单**与**开发约定**。
> 不需要先读完全部源码；遇到某个功能时，从「功能链路」找到入口，再回到「接口表」查参数和副作用即可。

---

## 0. 快速索引（AI 协作必读）

| 想做什么 | 先看哪里 |
| --- | --- |
| 加一个前端页面 / 改交互 | §4 前端架构 → §5.9 导航与分页 → `public/app.js` 的 `state` / `render()` / 事件委托 |
| 加一个 HTTP 接口 | §3 后端架构 → §7 接口总表 → `src/api.js` 的 `handle()` |
| 改数据字段 / 默认值 | §2 数据模型 → `src/store.js` 的 `DEFAULT()` / `normalize*()` |
| 改阅读器 / 翻页 / 书签 | §5.7 阅读链路 → `public/app.js` 的 `reader` / `show()` / `animateBookFlip()` / `src/habits.js` |
| 改合集逻辑 | §5.4 合集链路 → `src/store.js#withBundleTags()` / `src/api.js` 的 `createBundle/editBundle/dissolveBundle` |
| 改标签逻辑 | §5.5 标签体系 → `src/store.js#renameTag/suggestTags/purgeIgnored*` / `/api/tags/*` |
| 改抓取 / 反爬 | §5.2 元数据链路 → `src/metadata.js` / `src/fetch-window.js` / `src/browser-cdp.js` / `src/proxy.js` |
| 查某个接口的参数 | §7 按业务域分组的接口表 |
| 避免踩坑 | §8 开发约定与已知边界（尤其是沙箱测试不要写真实数据） |

---

## 1. 系统总览

### 1.1 运行形态

IceDay 是**本地单机**漫画书库与阅读器，无账号、无云端、无内置内容，所有数据只存在用户机器。

两种启动方式：

| 方式 | 入口 | 说明 |
| --- | --- | --- |
| 桌面客户端（默认） | `desktop/main.js` → `server.start(0)` | Electron 窗口，`port=0` 由系统分配空闲端口，避免冲突；窗口启动最大化，关闭时按当前操作弹确认 |
| 浏览器调试 | `server.js` | `http://127.0.0.1:17820`，可用 `PORT=xxxx` 覆盖 |

两者复用同一套 HTTP 服务与前端页面，区别只在 Electron 额外提供原生文件夹选择、资源管理器定位、内置抓取窗口等能力。

### 1.2 启动链路

```
start.bat / npm start
  └─ desktop/main.js
       ├─ 单实例锁 requestSingleInstanceLock()
       ├─ server.start(0)  ── 创建 http 服务，绑定 127.0.0.1:<动态端口>
       │    └─ src/api.js#handle()   ── 所有 /api/* 请求
       ├─ BrowserWindow 加载 http://127.0.0.1:<port>
       ├─ 页面就绪后 applyProxy(store.settings.proxy)（只影响联网抓取，不影响本地页面）
       └─ 关闭窗口时执行 JS 钩子 window.__iceDayExitState() 判断未完成操作
```

服务端在加载 `src/api.js` 时还会做启动自愈：`sanitizeAppRoot()` 防止把程序目录当书库，`adoptOrphans()` 处理检视库孤儿，失败库 `ensureFolder()` 等。

### 1.3 技术栈与约束

- Node.js 18+，零第三方运行时依赖（HTTP 服务手写）。
- 前端：原生 HTML/CSS/JS，无构建步骤；`public/app.js` 单文件状态机。
- Electron 仅用于桌面壳与原生能力；浏览器模式下相关接口返回「仅桌面客户端可用」。
- 所有图片从本地磁盘读取；列表用 `/thumb` 缩略图，详情阅读用 `/media` 原图。
- 本地 HTTP 服务虽然只绑 `127.0.0.1`，仍会被任意网页经 CSRF / DNS rebinding 打到本地端口；`server.js` 统一校验 `Host` 必须是回环、`Origin` 必须是回环且不接受 `null`、`Sec-Fetch-Site` 不接受 `cross-site`。桌面端与浏览器模式都是同源访问，主进程 Node fetch 不带这些头，不受影响。
- 数据文件：`data/library.json`；缩略图缓存：`data/thumbs/`；回收站：`delete/`；重复检视库：`duplicates/`；失败库：`failed/`（具体以 `src/failed.js` 的 `FAILED_DIR` 为准）。

### 1.4 分层数据流

```
磁盘文件夹 ──scanRoot()──> entry ──comicFromEntry()/enrich()──> comic 记录 ──> library.json
                                                                    │
                                                          withBundleTags() 读时派生
                                                                    ↓
                                HTTP /api/*  ──publicComic()──> JSON ──> app.js state ──> view*() ──> DOM
                                                                    ↑
用户操作 ──事件委托──> api() POST ──> store.upsertComic() / 业务模块 ──┘
```

关键原则：**磁盘是真相源，library.json 是索引与用户数据；合集标签、失败库状态、失联状态都是派生物理状态或标记，不复制文件。**

---

## 2. 核心数据模型

### 2.1 `data/library.json` 顶层结构

定义于 `src/store.js#DEFAULT()`：

```js
{
  version: 1,
  comics: [],          // 所有作品记录（含合集、失败件、检视库件、失联件）
  folders: [],         // 已添加书库：{ path, name, level, isDuplicates?, isFailed? }
  collections: [],     // 收藏夹，内置 default
  shelfTags: [],       // 左栏「我的标签」
  ignoredTags: [],     // 无效标签库：[{ field, name, createdAt }]
  readerThemes: [],    // 阅读背景方案：[{ id, name, color, createdAt }]
  bookmarks: [],       // [{ id, comicId, page, reason, createdAt, updatedAt }]
  user: { name, avatar },
  settings: { ... },   // 见 2.4
  createdAt
}
```

### 2.2 comic 记录字段

一条 `comics[]` 记录大致包含：

| 字段 | 含义 |
| --- | --- |
| `id` | 由文件夹路径/名称派生的稳定 ID；改名时尽量保留，避免引用失效 |
| `title` / `folderName` / `path` / `folderRoot` | 展示名、磁盘文件夹名、绝对路径、所属书库根 |
| `altTitle` / `fullTitle`（接口派生） | 双语名用 `splitBilingualTitle()` 在 `publicComic()` 读时拆：竖线分隔且恰有一段含假名时，中文名作 `title`、日文原名作 `altTitle`，`fullTitle` 保留完整原名；磁盘 `title` 与文件夹名一律不改。卡片/详情标题下多一行日文原名 |
| `harmonyExempt`（接口派生） | `publicComic()` 按 `harmonyExemptTags` 在四类元数据字段上派生；和谐模式下带豁免标记的作品封面/名称/标签不模糊 |
| `code` | 禁漫号（支持 `JM123456` / 纯数字 / 下划线约定） |
| `cover` / `pageCount` / `chapters` | 封面文件路径、页数、章节分组（由 `scanRoot()/collectPages()` 派生） |
| `coverRotate` / `coverMirror` | 封面方向：旋转 0/90/180/270 与左右镜像；所有封面展示处统一套用 |
| `coverW` | 编辑模式里调整的封面宽度（160–1200px），按作品保存；详情封面列按此值等比缩放，列表/推荐卡片不受影响 |
| `tags` / `authors` / `characters` / `works` | 四类元数据；无效标签与排除表按字段精确作用 |
| `description` / `uploader` / `publishDate` | 抓取/粘贴导入的文本字段 |
| `metaSource` | `local`（文件夹解析）/ `online` / `html` / `manual` / `bundle` |
| `metaFetchedAt` / `metaUpdatedAt` | 抓取与手工编辑时间；批量抓取据此跳过 |
| `excludedMeta` | `{ tags: [], authors: [], ... }`，用户手动删过的字段值，抓取时不再写回 |
| `favorite` / `collectionId` | 是否收藏、所属收藏夹（缺省 `default`） |
| `rating` / `reviews[]` | 评分与书评；界面已去掉星级，新书评 `score=0` 且不再继承旧评分；旧评分保留用于高分榜/统计，只有已发表书评的评分进高分榜 |
| `progress` / `lastRead` | 阅读进度（0-based 页索引）与最后阅读时间；阅读历史据此生成 |
| `habitId` | 本部作品单独设置的阅读习惯；未偏离默认时不存 |
| `shelfTags` | 作品级自建标签字段 |
| `lost` / `lostAt` | 磁盘文件夹消失后的失联标记 |
| `inFailed` / `failedReason` | 抓取失败库标记与原因；文件仍在原书库 |
| `inDuplicates` / `duplicateOf` / `duplicateHandled` | 检视库标记、正主 ID、已处理标记 |
| `isBundle` / `bundleIds[]` / `inBundleId` | 合集标记、成员 ID 列表、成员所属合集 ID |
| `archiveImported` | 压缩包导入件，失败库重抓成功后据此把文件夹改名为正确作品名 |

### 2.3 合集的派生规则

- 合集是一条 `isBundle=true` 的虚拟 comic；成员原样保留，只设 `inBundleId=合集.id`，磁盘文件不动。
- `store.withBundleTags(c)` 在**读取时**把成员的 `tags/authors/characters/works` 取并集，并注入内置标签 `合集`，写时不落盘。
- 因此合集标签、作者、人物、原作会随成员元数据/成员增减实时变化；详情页展示、标签云、筛选、搜索、相似推荐都调用它。
- 合集标签可编辑：`POST /api/comics/:id/bundleMeta` 把增删改同步到**该合集内每一部分册**：
  - `add`：没有的补上；
  - `remove`：有的删掉，并登记 `excludedMeta` 防抓取写回；
  - `rename`：有旧值的换成新值，**没有旧值的也补上新值**，并去重；
  - `set`：把完整清单写入**每一部分册**；删掉的登记 `excludedMeta`，无效标签直接忽略（接口保留，供整字段替换场景使用）。
- 解散合集只清标记与合集记录，成员回到书库。

### 2.4 settings 关键字段

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `perRow` | 8 | 每行本数 2–12，决定分页容量与封面大小 |
| `historyLimit` | 50 | 阅读历史条数，前后端同规则钳到 1–500，非法值回 50 |
| `readerBg` / `readerBgEnabled` / `readerThemeId` | `#1c1c1c` / false / '' | 阅读背景与当前方案 |
| `defaultHabitId` | `1-ltr` | 默认阅读习惯，指向 `src/habits.js` 的 6 种组合 |
| `autoReadInterval` / `autoReadHotkey` | 5 / `Ctrl+Shift+KeyA` | 自动阅读间隔与快捷键 |
| `hotkey*` | 见 `DEFAULT()` | 导入元数据、抓取、全屏、返回等快捷键，按 `e.code` 组合校验 |
| `bookMode` | false | 书卷模式开关 |
| `browserFetch` | true | 站点拦截时是否借软件内抓取窗口 |
| `jmUser` / `jmPass` | '' / '' | 禁漫账号。填了就**以登录为前提抓取**（登录失败直接报错，不退回匿名抓）；密码存本机 `data/library.json`，`publicSettings()`/bootstrap 仍不下发、只回 `jmPassSet`，设置页改用 `GET /api/jm/account` 单独回填（输入框默认明文 + 小眼睛切换掩码） |
| `harmonyDefaultOn` / `harmonyPass` / `harmonyPassType` | false / '' / 'pin' | 和谐模式默认开关、密码（`pin` 4–12 位数字；`gesture` 九宫格连线 `1-2-5-6`）；密码不下发 bootstrap，只回 `harmonyPassSet` / `harmonyPassType` |
| `harmonySecurityAnswers` / `harmonyExemptTags` | ['','',''] / [] | 三道预留密保答案（答对任一题才能设置/改密码，留空=保留原答案）；豁免标签命中任一元数据字段时该作品不模糊，接口派生 `harmonyExempt` |

| `onlineMetadata` / `metadataProvider` / `metadataBaseUrl` / `metadataSearchPath` | 见 `DEFAULT()` | 在线元数据配置，站点地址可填多个 |
| `proxy` | '' | `off` / `auto` / `system` / `http://host:port` |

### 2.5 状态标记之间的关系

```
visibleComics() = !inBundleId && !inFailed
queryComics 有 q/tag 时 = !inBundleId（仍排除 lost，包含失败件）
失联 lost：文件夹不在磁盘，隐藏于正常视图，数据保留，可从回收站还原
失败 inFailed：文件夹还在原书库，只从书库视图移到失败栏，搜索/标签仍可命中
检视 inDuplicates：实体文件夹在 duplicates/，正主并行展示，可还原/删除/替换/成集
```

---

## 3. 后端架构（`src/api.js`）

### 3.1 请求分发

`server.js` 的统一入口：

```
/api/*  → api.handle(req, res, url)
/media  → api.serveMedia(res, url)      原图，按 id 找 path，受 allowedRoots() 白名单保护
/thumb  → api.serveThumb(res, url)      220px 缩略图，缺失时按需生成
其它 GET → public/ 静态文件
异常 → sendJson(res, 500, { error: e.message })
```

`api.handle()` 内是**平铺的顺序匹配**，没有中间件框架。匹配顺序有意义：静态路径（如 `/api/comics/move`）必须放在动态 `/api/comics/:id` 之前。

### 3.2 响应约定

- 成功：`sendJson(res, 200, body)`；业务失败多为 `400 { error }`，缺失 `404`，批量冲突 `409`。
- 前端 `api()` 把 `!r.ok` 转成 `throw new Error(j.error || '请求失败 <status>')`，所以后端只要给 `error` 就能在界面上显示。
- 无鉴权；服务只绑定 `127.0.0.1`。

### 3.3 性能与缓存设计

| 机制 | 位置 | 说明 |
| --- | --- | --- |
| `store.comic(id)` 惰性 Map 索引 | `src/store.js` | 约 20x 查找提速；`upsertComic()` 失效索引 |
| `facets/stats` 按 `_rev` 缓存 | `src/store.js` | 数据不变不重算标签云与统计 |
| `queryCache` 按 `_rev + 查询条件` 缓存 | `src/api.js` | 翻页/切视图不重排 2500+ 条 |
| `saveSoon()` 节流写盘 | `src/store.js` | 阅读进度高频写只改内存，1.2s 后合并落盘；关 reader 时 `/api/flush` 立即落盘 |
| `alignedRanges()` 整行分页 | `src/api.js` | 页码按「列数 × 行数」切，除末页外都是整行 |
| `queueThumbs()` 缩略图异步队列 | `src/thumbs.js` | 当前页优先生成，不阻塞列表响应；`/thumb` 缺缓存时只排高优队列并回退原图，**绝不在请求里同步 `makeThumb()` 解码大图**（一屏几十张会打满主进程） |
| Fisher–Yates 随机洗牌 | `src/api.js#sortComics` | 换一批等概率；旧的 `sort(() => Math.random()-0.5)` 比较器不一致，分布偏向原顺序 |
| `compactExcludedMeta()` 一次性瘦身 | `src/store.js` | 旧版把全局无效标签抄进每部作品的 `excludedMeta`（本机 258851/258863 条、约 4.7MB）；启动时只删「同字段同名且与 `ignoredTags` 重合」的登记，保留用户单独删过的值，改动前留 `.excluded-compact.bak` |
| 批量抓取合并落盘 | `src/api.js#runBatchFetch` | 每 1.5s 写一次，结束强写；失败名单收尾统一重写 |

---

## 4. 前端架构（`public/app.js`）

### 4.1 全局状态 `state`

单文件状态机，核心字段：

- 视图：`view / comicId / tag / tagField / q / sort / folderPath / collectionId`
- 数据：`boot / home / comics / detail / profile / recycle / bookmarks / recommend / failed`
- 分页：`page / pages / total / pageMemory / pendingResume / restoreScroll`
- 导航：`backStack[] / recReading / recLast / recReturn`
- 交互：`selectMode / selectKind / selected / bundleDraft / showAllTags / sidebar`
- 阅读器：独立在 `reader` 对象与 `readerZoom / autoRead / seqMode` 等模块级变量中。

### 4.2 视图与路由

`location.hash` 支持：

```
#home  #library  #favorites  #bookmarks  #profile  #settings
#tag/<field>|<tag>       （field 省略按 tags）
#detail/<comicId>
#folder/<encodedPath>
#collection/<collectionId>
#recycle  #failed
```

- 搜索词**不写 hash**，刷新后不会恢复关键词，避免误判。
- `go(view, extra, noHistory)` 是唯一导航入口：重复导航不压栈；历史里绕回的界面直接截断中间栈；离开详情前拦截未发表书评；分页前后保留页码与滚动位置。
- 书评草稿按作品归属：`state.reviewDraftFor` 标记当前 DOM 的 textarea 属于哪部作品，`render()` / `refreshDetail()` 只从匹配的作品收拢草稿；换作品、发表成功、确认离开都走 `discardDetailDraft()` 连 DOM 一起清空，避免草稿串到下一部作品或已发表仍提示未发表。
- `render()` 用 `renderToken` 丢弃过期异步结果；按 `state.view` 分支取数据并 `content.innerHTML = viewXxx()`；末尾统一恢复滚动、插入分页/返回/进度恢复提示、重绘左栏标签。
- **列表/首页滚动性能**：`card()` 封面只写 `data-src` + `decoding="async"`，`setupCoverLoading()` 用 IntersectionObserver（`root=#content`、上下左右各提前 400px，横向轮播也预载）把进入视口附近的图排进低并发队列（`COVER_MAX_ACTIVE=3`），避免原生 `loading="lazy"` 一次放出几十个 `/thumb` 请求、在主进程里同步解码大图生成缩略图导致下滑掉帧；滚动期间 `body.is-scrolling` 关掉卡片 hover 的阴影/位移/按钮淡入过渡，停稳 100ms 恢复。**凡是重建 `#content` 的路径（`render()`、`refreshDetail()`、首页增量追加）都必须再调一次 `setupCoverLoading()`**，否则新卡片停在 `data-src` 上全是空白封面。在途项由 `coverInFlight` Set 跟踪：节点被重绘摘掉或 20s 超时即释放名额，避免 3 个并发位被永久占住。

### 4.3 事件模型

- 全局 `document.addEventListener('click', ...)` 事件委托，`e.target.closest(...)` 匹配带 `data-*` 的元素。
- 按钮、chip、导航项等可点控件统一 `user-select:none`，点击时清掉残留文字选区；只有键盘 `:focus-visible` 保留轮廓，避免鼠标点完出现灰底“已选中”假象。
- **新增可点元素必须把其 `data-*` 加进 selector**，否则会误命中父元素（例如合集标签的 `data-bundledel` / `data-bundleedit` 必须优先于父级 `data-searchtag`）。
- 弹窗统一走 `modal()/closeModal()/askConfirm()/promptModal()`，`#overlay` 承载。
- 快捷键在全局 keydown 处理，`hotkey*` 设置按 `e.code` 组合匹配。

### 4.4 阅读器状态机

`openReader(id, page = null, opts = {})`：

- 不传 `page` 时从 `comic.progress` 续读；显式 `0` / `-1` / 书签不受影响。
- `reader = { comic, index, ... }`；`show(i)` 负责重排与页码更新；`maybeProgress()` 上报 `/api/comics/:id/progress`。
- 阅读习惯来自 `src/habits.js` 的 6 种组合（`1/2` 页 × `ltr/rtl/down`），作品 `habitId` 优先于 `settings.defaultHabitId`。
- 两种舞台：
  - 普通模式：`#rPages` 纵向胶片 / 双页排布，`animateTo()` 平滑滚动，`down` 方向连续滚动。
  - 书卷模式：`bookMode`，`renderBookStage()` / `animateBookFlip()` 用 6 段关键帧 + `translateZ` 做 3D 翻页；收尾顺序必须是 `done() → remove → cancel`，末段保持 `translateZ(7px)` 防 z-fighting。
- 自动阅读：`autoRead.on` + 定时器；任何用户操作走 `onAnyUserAction()` 立即停止。
- 合集顺序播放：`startBundlePlay()` / `seqGo()`，读到末页自动接下一部，退出时回到合集详情。

---

## 5. 功能链路（端到端）

### 5.1 书库添加与刷新

1. 顶栏「+ 添加」→ `openAddMenu()` → 原生对话框 `/api/fs/pick-folder|pick-file` → `importPath()`。
2. `/api/library/preview` 先扫描给预览与重复冲突清单；用户确认后 `/api/library/add`：
   - 压缩包先 `archive.extractArchive()` → 抓号 → 抓名 → 重命名 → 入库；抓取成功必须把 `title` 写成「作品名_禁漫号」并重命名磁盘文件夹（`titledFolderName()` 已有后缀不重复追加，长度超限先截作品名再留编号后缀），**禁止以纯禁漫号当作品名入库**；解压并入库成功后 `deleteImportedArchive()` 直接 `unlink` 原包，抓取失败与否都删，`nocode / duplicate / error` 保留；
   - 普通目录 `scanRoot()` → `comicFromEntry()` → 可选 `enrich()` → `store.upsertComic()`；
   - 回收站同路径回来时恢复原记录；重复按 `skipDuplicates` 跳过或覆盖；入库后清一次无效标签。
3. `/api/library/refresh`：先对所有书库根 `listArchives()` 并 `importArchive()`（自动解压新丢进来的压缩包、抓取改名、入库/归入失败库，原包按添加时规则删除）；再预建 `byId/byPath/byKey` 索引；认领改名文件夹（`byPath` 防重复记录）；同步页数/封面/章节；磁盘消失的标 `lost`；顺带 `healDuplicates()`；整批只写一次盘。
4. 增量扫描：`data/library.json` 的 `scanIndex` 按目录路径存 `{stamp}`；`folderStamp()` 用目录自身 + 一层章节子目录的 `mtimeMs` 做签名，只 `stat` 不读图片。签名与缓存一致且记录仍在时，`scanRoot()` 直接复用已有 `cover/pageCount/chapters`（`entries[].cached=true`），跳过 `collectPages()` 的逐页 readdir + 自然排序；图片增删改会改变目录 mtime 触发重扫。刷新结果 `cached` 即略过数，前端提示「略过未变化 N 部」。缓存按库根隔离替换，某库扫描失败只保留该库旧签名。
5. 耗时交互：前端 `withBusy(promise, text)` 包住「添加」的 `preview/add/bootstrap` 与「刷新」的 `refresh/bootstrap`。超过 400ms 才显示 `#busyOverlay`（整页 `backdrop-filter: blur(6px)` + 屏幕中心 CSS 转圈），小库瞬时完成不闪动画；并发时用 `busyDepth` 计数，短任务先结束不提前收起遮罩，全部结束后隐藏。

### 5.2 元数据抓取与失败库

1. 单部：`/api/comics/:id/fetch-metadata` → `fetchOnline(code, settings, {strict,force,retry})`。抓取成功后除写标签/作者/人物/简介外，还走一遍重命名：`displayTitleOf()` 把站点标题清洗为「仅作品名」（剥掉末尾禁漫号、站点名不采信）写进 `c.title` 供界面显示，`renameComicFolderToTitle()` 再把本地文件夹改成「作品名_禁漫号」（ID 不变、书签/合集/书评引用不受影响），返回 `renameNote` 供前端提示；合集不改名。批量重抓与详情编辑改名的展示名也统一按此约定（显示仅作品名，文件夹才带编号）。
2. 批量：`/api/metadata/batch-fetch` 按 `scope` 分三路 → `startBatch(batchPending())`（待抓取）、`startFailedRetry()`（失败库）、`startBatch(batchAllTargets(includeManual), 'all')`（重抓全库，合集成员逐个抓、失败不进失败库、不改文件夹名）；前端轮询 `/api/metadata/batch-status`。`batchPending()` 对 `metaSource=online` 但 `title` 仍是纯禁漫号的压缩包导入件开例外，允许重抓补作品名；`applyMetadata()` 只覆盖「看起来像禁漫号」的标题（不碰用户自定义名），`renameComicFolderToTitle()` 不再因 `inBundleId` 跳过改名。
3. `src/metadata.js` 的 `fetchOnline()`：
   - 站点地址多候选，成功过的本次运行内优先；
   - `/album/<code>` 直连 → 失败则站内搜索严格匹配禁漫号 → 再取详情；
   - 严格校验页面身份：首页冒充详情页、Cloudflare 验证页、站点错误页都不能串名；
   - 403/429 走 `browserHtml()`：优先软件内 `fetch-window`，回退外部 CDP；
   - **直连第一次失败就并行启动本地 jmcomic 兜底**（`startJmcomicFallback()`）：Node 只维护**一个常驻 worker**（`python jmcomic_fetch.py --serve`，stdin/stdout 逐行 JSON 收发），域名探测与登录各做一次，之后每部只发一个 API 请求（1~2 秒）；直连先拿到数据时 `cancel()` 只让 worker 丢弃还没开始的请求（`discard`），不杀进程、不丢登录态。**绝不用 `spawnSync`**——站点被墙时一次调用要几十秒，会把整个 Node 事件循环（含页面请求）堵住。worker 空闲 3 分钟自动退出，账号改了自动重启，同账号登录失败/环境不可用后不再每部都白等一分钟。Python 解释器按 `python → py → python3` 逐个尝试并记住能用的（桌面端 PATH 与终端不同，`python` 可能是 Microsoft Store 空壳）。脚本内部先并发探测 API 域名、按可达和快慢重排、关掉 jmcomic 的自动换域名（换来的列表常含失效地址），并给每个请求加 10 秒硬超时；stdin/stdout 两端都显式 UTF-8（Windows 管道默认 cp936 会让中文标题变乱码）；无 Python/jmcomic 时静默跳过；
   - **登录态抓取**：设置里存了禁漫账号就把凭据通过环境变量（`ICEDAY_JM_USER/PASS`，不走命令行参数以免出现在进程列表）传给脚本，worker 启动时 `login_with_option_auth()` 登录一次，登录态 cookie 常驻在这个进程的客户端里，后续每部直接复用——以前每部单起进程要重新登录，几百部下来既慢又容易被站点当成异常。**登录失败不降级成匿名抓**：直接抛「禁漫登录失败：…」并在直连还没跑完时就短路，否则用户会拿到一份看起来成功、实际缺标签的数据。批量抓取与失败库重抓在开跑前用 `testJmLogin(settings, { reuse: true })` 预检：worker 已登录就复用，失败直接拦下整批。设置页「测试登录」走 `POST /api/jm/login-test`，会清掉上次结论、强制重登一次；
   - **浏览器通道登录态**（不依赖 Python）：`testJmLogin()` 先查软件内抓取窗口——`fetch-window.loginState()` 用页面上的登出入口（`sign/out`、`<a>登出</a>`）判定；读不到可靠页面痕迹时才看本机 session 的 **IPB 登录凭据 `ipb_member_id`（非 0）**（`judgeLoginCookie()`），`ipb_pass_hash` 只作佐证（登出后可能残留为 0）。**`igneous` / `avs` 是站点反爬签名 Cookie，匿名访问也会下发，绝不能当登录凭据**——早期把它们算进白名单，导致窗口未登录也报「登录态可用：已通过 Cookie 确认」。判定为已登录时返回 `{ ok, via:'browser', note }`，`note` 说明依据（页面/ Cookie），不再因为 `No module named 'jmcomic'` 报「登录失败」。直连是匿名的、站点不给未登录用户显示作者/人物/原作：直连结果缺作者且抓取窗口开着并已登录时，`browserDetailFor()` 用窗口再取一次详情页并 `mergeMeta()` 合并。Python 侧「没有 jmcomic / 没有 Python」归类为环境不可用（`code:'no_jmcomic'`），与「账号密码错」区分，提示用户改走抓取窗口登录；批量预检在浏览器登录态可用时不再被 Python 账号问题拦下；
   - **登录测试必须有上界**：`testJmLogin()` 整体 40 秒封顶（浏览器通道读页面 ≈15s + Python 首次启动最长 60s，两条串起来原本能让人等到以为卡死）；`fetch-window.js` 里所有页面读取走 `jsEval(w, code, ms)`，因为站点被墙/卡在验证页时 Electron 的 `executeJavaScript` 会永不 resolve——`loginState()`、`peek()`、`fetchHtml()` 的轮询全部套上硬超时，`loadURL` 也用 `Promise.race` 封顶，否则一次网络卡死会把测试登录和整批抓取一起挂住；前端「测试登录」另有 45 秒 `AbortController` 兜底，并按秒显示已等时间、锁住按钮；
   - **字段完整度合并**：直连是静态 HTML，字段可能不全（典型是少作者、少人物/原作）。直连先返回时用 `isRichMeta()` 判一下（有作者且标签 ≥ 5 才算够全），不够就再等兜底最多 9 秒，用 `mergeMeta()` 取数组字段并集；不会让「先到但缺字段的那份」把更完整的 API 结果挡掉；
   - `cleanList()` 字符校验扩展为「中日文汉字 + 假名 + 拉丁字母」都算有效，避免纯平/片假名作者（如 `かろちー`）或日文汉字名字被当纯符号误过滤；
   - 作者/登场人物/原作除 `data-type` 外，再用 `labelledLinks()` 按「作者：/登場人物：/原作：」这类中文标签抓其后紧跟的链接文本——站点改版后常去掉 `data-type`，只留标签文字，导致页面上明明有作者、抓下来 `authors` 为空；`dataTypeTexts()` 同时兼容 `data-type` 直接挂在 `<a>` 上的写法；
   - `softError` = 作品确实不存在，`siteError` = 站点整体故障（批量据此熔断）。
4. 批量状态机：`runBatchFetch()` 记录 `done/updated/failed/markedFailed/bundled/manualSkipped/purged/ignoredStripped/refreshMissed` 等；连续失败用库里近期成功作品探针复核；断网只撤销「未确认」的失败标记；失败库重抓中断按原原因回滚。三种范围（`scope`）：
   - `pending`：只抓没抓过的，跳过失败库、合集成员与用户手动标注件；
   - `failed`：只抓失败库，先清标记，成功即移出；
   - `all`：**重抓全库**（`batchAllTargets()`），用于修「以前抓少了标签/作者」的部。有禁漫号、未失联、不在失败库/检视库的都要抓，**合集成员按个体单独抓**（合集只是合并显示的虚拟记录，不解散、不改成员文件夹、不重建合集，`renameComicFolderToTitle` 在此范围显式跳过）；用户手动标注件默认跳过，勾选 `includeManual` 才覆写。此范围抓失败**不进失败库**（`refreshMissed` 只计数），保留原数据，避免一次站点抖动把整库打成失败。
5. 失败件：`src/failed.js` 只打标记 + 写名单，文件夹留在原库；左栏「抓取失败库」可重抓、查看名单、还原。
6. 无效标签当场清理：所有抓取结果都经 `applyFetched()` 落库（内部 `applyMetadata()` + `store.stripIgnoredFrom(comic)`），抓回来的标签/作者/人物/原作只要在无效标签库里就**当场删掉**，并把原名登记进该作品的 `excludedMeta`，下次抓取也不会写回；扫描入库（`enrich` 之后）同样过一遍。批量收尾仍跑 `purgeIgnoredAll()` 兜底。

### 5.3 重复检视库

1. `sameWork()` 判同名/同号；`sequelInfo()/isSequelPair()` 识别明确分册（第一部/第二部、1/2、第X卷…），分册不判重。
2. `/api/duplicates` 返回待处理清单与检视库条目；`/api/duplicates/move` 把重复件**移动**到 `duplicates/`（实体文件夹）。
3. 列表渲染：左栏检视库是真实文件夹，前端走 `view=folder&folder=<duplicates 目录>` + `/api/comics`。`queryComics()` 平时把 `inDuplicates` 排除在书库之外（防影子记录泄漏成「无封面」空卡），但 **`folder` 命中 `store.folders` 里的 `isDuplicates` 文件夹时必须改池为 `comics.filter(c => c.inDuplicates)`**，且该视图不按 `lost`、不走 `inFolder` 过滤——否则会把检视库自己的记录全筛掉，表现为「徽标有数、点进去一部都不显示」。
3. `/api/duplicates/compare` 给出两侧图片数、体积、修改时间、封面、路径等事实；内嵌预览走阅读器同一套逻辑。
4. 处理动作：
   - `restore` 移回原书库；
   - `delete` 确认重复 → 进回收站；**无实体（纯影子记录 / 文件夹已不在）时只 `removeComics()` 移除软件内记录并进 `removed` 清单回报，不动磁盘**；返回 `{ deleted, removed, failed }`。前端三个入口都能删：卡片常显 `×`（`data-dupdelete`）、顶部「删除」选择模式（检视库卡片带 `data-sel`，`deleteSelected()` 命中 `isDupFolder()` 时走 `/api/duplicates/delete`）、比对弹窗「确认重复，删除移出件」；正主已失联（`keeperGone`）也允许删，确认文案按「唯一实体 / 无实体」分别说明后果，**绝不自动删除或静默跳过**；
   - `replace` 反向替换：正主进回收站，移出件接管，用户数据迁移，失败回滚；
   - `to-bundle` 先转正再与正主成集，正主已在合集则追加为下一分册；
   - `edit` 改作品名/禁漫号/文件夹名，同步重命名磁盘目录但保留 ID。

### 5.4 合集

- 入口：详情「制作合集」、书库多选「做成合集」、检视库分册转正成集。两个入口都只是打 `inBundleId`，不动磁盘文件。
- `createBundle()/editBundle()` 校验至少 2 部、最多 100 部、不能套合集/在检视库/失联；加入失败件先 `releaseFailedMembers()` 移出失败库。
- 不做「抓取后自动成集」：标题尾部的卷/话号极易误判（如 `作品名 1-6` 会被当成「作品名 1」的第 6 卷），一律由用户手动建集。
- 详情三栏：封面 / 信息 / 分册横向大卡；成员从任何外部入口点击都会重定向到合集主作品页（带 `fromBundle` 豁免）。
- 标签等元数据读时派生；编辑走 `/api/comics/:id/bundleMeta`，见 §2.3。

### 5.5 标签体系

| 能力 | 入口 | 实现 |
| --- | --- | --- |
| 左栏「我的标签」快速添加 | `openTagPicker()` | `/api/shelf-tags`，5×10 网格、搜索；先按分类标签/作者/登场人物/原作切换类型（facets 四类），再搜索；默认单选，「批量选择」进入多选，「全选」按当前筛选结果全选/取消；大小写变体按原文精确区分 |
| 一键改名 | 标签库「一键修改」 | `/api/tags/rename` → `store.renameTag()`，全库按字段改名、大小写不敏感去重、保留目标写法，同步 shelfTags |
| 无效标签库 | 标签库「无效标签」/ 设置页 / 详情删除标签时勾选 | `/api/ignored-tags` 支持 `names[]`，全库清理；写回拦截统一由全局 `ignoredTags` 负责（抓取收尾 `stripIgnoredFrom()`、手工/合集 `isIgnoredTag()`），**不再给每部作品抄一份 `excludedMeta`**；启动时 `compactExcludedMeta()` 清掉旧版冗余登记。详情/卡片/标签库/我的标签统一隐藏；`releaseIgnoredTag()` 解除。详情单颗 × / 合集 × / 编辑模式「删除选中」统一走 `askDeleteTagOptions()` 弹窗，勾选「标记为无效标签，并应用到全库其他作品」时改调 `markTagsIgnored()`；登记/解除/全库重清后都跑 `refreshBundleSnapshots()` 同步合集快照 |
| 相关推荐 | 详情标签字段 `+` 弹窗 | `/api/tags/suggest` → `store.suggestTags()`，以本作其它字段为线索找相似作品，推荐目标字段值；点一下即添加 |
| 详情编辑模式 | 详情标题栏「✎ 编辑模式」 | 单部作品可在编辑框改作品名，「完成编辑」时 `/meta {renameFolder:true}` 同步重命名磁盘文件夹（ID 不变）；拖拽封面右下角 / 滑块调整详情封面宽度（`--cov-w`，按作品存 `coverW`，「完成编辑」保存）；四类标签保持原 chip 外观、整颗可勾选，勾选后「删除选中」即时落库（普通作品 `/meta` 整体写回、合集逐字段 `/bundleMeta remove`），支持全选四类/清空选择；无 textarea、禁漫号不在编辑态修改；放弃则连作品名/封面草稿一起丢弃 |
| 连续添加 | 同上 | 弹窗内点推荐/回车即串行落库，不关闭；普通作品写自身 meta，合集写 bundleMeta |
| 合集标签编辑 | 合集详情 chip 上 ✎ / × / + | 见 §2.3，同步到所有分册 |
| 详情静默刷新 | 顶栏「刷新」（详情页仅刷新本作）/ 关闭阅读器 / 窗口回焦 | 详情页不再有独立刷新键，右上角全局刷新在详情页只调 `refreshDetail({manual:true})`，其他界面仍整库重扫；`refreshDetail()` 只重拉 `/api/comics/:id` 并重绘详情区，保留滚动位置、不动导航栈/页码/推荐批次；重绘后必须 `setupCoverLoading()` 重新登记相似推荐卡片的 `data-src` 封面（漏了就是阅读返回后推荐全空白）；编辑态、输入中、弹窗打开、阅读器打开时跳过自动刷新；关闭阅读器先等 `flushProgress()` 落盘再刷新，窗口回焦 1.5s 节流 |
| 书评 | 详情「我的书评」 | 只有输入框 + 发表按钮，不再有星级选择（详情与列表均无星星）；草稿按 `reviewDraftFor` 归属到当前作品，确认离开/发表成功后连 DOM 一起清空 |
| 标签筛选 | 左栏标签 / 搜索 | `/api/comics?tag=..&tagField=..`，支持 tags/authors/characters/works/shelfTags |

### 5.6 收藏、删除与回收站

- 收藏：`/api/comics/:id/favorite` 切换；多收藏夹时弹菜单；批量移动 `/api/comics/move`；卡片拖拽到侧栏收藏夹。
- 删除决策：`askRemove()` 按收藏/非收藏/失联给不同操作；`unfavorite` 只清标记，`recycle` 把文件夹移到 `delete/` 并标失联，`purge-lost` 只移除磁盘已不存在的记录。
- 回收站：`/api/recycle` 列出条目与孤儿文件夹；`restore` 移回原路径并重扫；`purge` 真删文件与记录，不可撤销。

### 5.7 阅读链路

- 列表卡片点封面 → `openReader()`；详情页「开始阅读 / 继续阅读」按 `progress` 续读；「从头开始」传 `0`；「清空进度」走 `/api/comics/:id/progress {clear:true}`。
- `/api/comics/:id` 带 `withPages=true` 返回 `pageUrls`；阅读器按习惯分组、渲染、绑定点击/滚轮/按键/缩放/进度条。
- 阅读器是覆盖层，退出时底层详情不会重绘：`closeReader()` 在 `flushProgress()` 落盘后调 `refreshDetail()` 静默重拉详情，进度/上次阅读时间即时可见；窗口回焦同样触发（节流）。顶栏「刷新」在详情页也只走 `refreshDetail({manual:true})`，不重扫整个书库。
- 书签：`/api/bookmarks` 按作品+页码唯一，写原因；左栏列表可跳转/编辑/删除。
- 阅读历史：`/api/history` 按 `lastRead` 倒序，排除失联/合集成员，数量由 `historyLimit` 控制；详情页可清空进度，清后自动离开历史。
- 推荐阅读链：`/api/comics/:id/recommendations` 按共同标签排序；从推荐进阅读，退出时返回刚才那本详情，并提供一次性「返回刚才阅读」提示。

### 5.8 设置与个人中心

- 设置页：Windows 风格左侧分类导航（**安全设置 / 个性化设置 / 通用设置**）+ 右侧卡片分组，点分类只显示对应 `data-setcat` 的卡片；分类导航做成无边框、无阴影的页面内轻量子栏（仅一条细分隔线 + 选中态左侧细条），不做悬浮卡片以免喧宾夺主；保存按钮在顶部 `.settings-savebar` 常驻条。安全组含和谐模式（默认开关、数字/九宫格密码、三道密保、豁免标签）与无效标签库；个性化组含阅读习惯、背景；通用组含常规、快捷键、剪贴板导入、自动抓取、批量抓取、重复、失联、书库。无效标签清单默认折叠在 `<details class="ign-details">` 里，只显示条数，展开后才逐条显示与解除。
- 保存设置走 `/api/settings`，校验 `defaultHabitId`、`autoReadInterval`、`historyLimit` 与所有 `hotkey*`；保存后 `bootstrap(true)` 保持滚动位置。
- 个人中心：`/api/profile` 汇总收藏、书评、统计；统计只算可见作品，但书评保留失联作品的。

### 5.9 导航、分页与返回

- 所有列表页（本地库/收藏夹/收藏夹子项/书库/标签/搜索/书签/回收站/失败库/历史）统一分页。
- 容量：`列数 × floor(100 / 列数)`；后端 `alignedRanges()` 保证除末页外整行；前端 `pager()` 居中显示「上一页 / 第 x/y 页 / 跳转 / 下一页」。
- `pageMemory` 按视图键记住页码；主动切页询问是否恢复，返回（含浏览器后退）直接恢复。
- `backStack` 记录视图、查询词、分组、页码与滚动位置；重复导航与绕圈导航会去重/截断，避免「返回」来回跳。
- **连点两次左栏「首页」＝清空所有浏览页**：`navHome()` 第一次点击仍走 `go('home')` 正常压栈，已在首页时的第二次点击调 `clearBrowsePages()` 清掉 `backStack / pageMemory / pendingResume / recReturn`，重绘后顶部「返回上一页」条消失并保留当前滚动位置；只清界面浏览状态，不动作品数据、阅读历史（阅读记录）与磁盘文件。

---

## 6. 非 API 路由

| 路径 | 处理 | 说明 |
| --- | --- | --- |
| `/` 与静态资源 | `server.js#serveStatic` | 先解码路径、`isUnder(file, PUBLIC)` 判白名单，再从 `public/` 读 `index.html` / `app.js` / `styles.css` / `icon.png`；同前缀兄弟目录与 `..%2f` 穿越一律 404 |
| `/media?p=<绝对路径>` | `api.serveMedia` | 原图；`allowedRoots()` 限制在已添加书库与已入库作品目录内 |
| `/thumb?id=<comicId>` | `api.serveThumb` | 缩略图；无缓存时排进高优队列后台生成 220px jpg，**本次直接回退原图**（流式发送），下次请求命中缓存 |

---

## 7. HTTP 接口总表

约定：所有接口前缀 `/api`；`GET` 参数在 query，`POST` 参数为 JSON body（除特别说明）；返回 `sendJson` 的 JSON。

### 7.1 启动、首页与设置

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/bootstrap` | — | 书库树、收藏夹、shelfTags、ignoredTags、facets、user、settings、readerThemes、bookmarks、readerHabits、stats |
| POST | `/api/flush` | — | 节流中的进度立即落盘；`{flushed}` |
| GET | `/api/home` | `pool=<id,id,...>`、`recent=<条数>`、`random=<条数>` 可选 | `topRated / newlyAdded / favorites / random / recentTotal`；每行 `perRow` 本，`newlyAdded` 默认 4 行、`random` 默认 1 行（其余 1 行）；`recent` 按前端 `homeRecentRows` 行数请求，钳到 `recentTotal=可见未失联作品总数`，始终按 `addedAt` 降序；随机池缓存，仅刷新/换一批时换。首页「最近添加」右下角显示最后一部作品的入库时间（`YYYY-MM.DD`，本地时区）与「查看更多」，点击 `homeRecentRows += 2` 后**只把新增两行的卡片追加到 `#homeRecentGrid`、刷新 `#homeRecentFoot`**（不整页重绘，保留已解码封面/滚动位置/`content-visibility` 状态）；**返回前把本次显示作品与合集前 5 张成员封面排进高优缩略图预热队列**，避免滚动到附近时 `/thumb` 同步解码大图 |
| GET | `/api/profile` | — | `user / favorites / reviews / stats` |
| POST | `/api/settings` | 任意 `settings` 字段 | 校验后 `Object.assign(store.settings, body)` 并保存；和谐模式字段另行校验密码格式、密保答案与豁免标签，密码/答案不下发 |
| POST | `/api/harmony/verify` | `pass` | 校验和谐模式密码；没设密码回 `{ok:true,noPass:true}`，密码只在服务端比对 |
| POST | `/api/harmony/security-check` | `answers[3]` | 三道预留密保答对任一题即 `{ok:true}`；未设置答案回 `notSet:true` |
| POST | `/api/user` | `name / avatar` | 更新本地用户资料并保存 |
| GET | `/api/reader-themes` | — | `{themes}` |
| POST | `/api/reader-themes` | `name, color(#RRGGBB)` | 同名覆盖，返回 `{themes, theme}` |
| DELETE | `/api/reader-themes?id=` | `id` | 删除方案；若正在用则清空 `readerThemeId` |
| POST | `/api/reader-themes/apply` | `id` | 写入 `readerBg/readerBgEnabled/readerThemeId` |

### 7.2 作品列表与详情

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/comics` | `q, tag, tagField, tagMode, author, favorite, collection, folder, sort, page, limit, cols` | 过滤排序；无 `page` 返回全量；有 `page` 按整行分页并返回 `page/pages/limit/total/failedCount/items`，当前页优先生成缩略图 |
| GET | `/api/comics/:id` | — | 详情；合集附 `bundleItems`，成员附 `bundleInfo`；`withPages=true` 内部才带 `pageUrls` |
| DELETE | `/api/comics/:id` | — | 移除记录（含合集/引用清理），不删磁盘 |
| GET | `/api/comics/:id/recommendations` | `limit` | 按共同分类标签推荐；无共同标签时 `fallback:true` 并随机抽可见作品；返回 `sharedCount/sharedTags/similarity/fallback` |
| POST | `/api/comics/move` | `ids[], collectionId` | 批量移动到收藏夹，仅已收藏且未失联 |
| POST | `/api/comics/batch-delete` | `ids[]` | 批量移除记录 |
| POST | `/api/comics/unfavorite` | `ids[]` | 批量取消收藏 |
| POST | `/api/comics/recycle` | `ids[]` | 批量移入回收站（实体文件夹移动到 `delete/`） |
| POST | `/api/comics/reveal` | `id` | 系统文件管理器定位作品文件夹（仅桌面） |
| POST | `/api/comics/purge-lost` | `ids[]` 或 `all=true` | 只清「磁盘已消失」的失联记录 |

#### 作品子操作：`POST /api/comics/:id/<what>`

| `what` | body | 作用 |
| --- | --- | --- |
| `rate` | `score` | 0–5 星，界面已不再提供星级入口；仍用于清掉无书评的旧分数 |
| `review` | `text, score?` | 新增书评；`score` 缺省 0（不继承旧评分），带 score 时同步评分 |
| `favorite` | `value?, collectionId?` | 切换/设置收藏与收藏夹；失联不可收藏 |
| `like` | `value?` | 喜欢标记 |
| `meta` | `tags/authors/characters/works[]`, `title/code/description/uploader`, `excludedMeta`, `renameFolder?` | 手工编辑元数据；删掉的值登记排除，加回则解除；`metaSource='manual'`；带 `renameFolder:true` 时作品名必填并同步重命名磁盘文件夹（仅单部作品，目录为「作品名_禁漫号」、界面显示仅作品名），返回 `renamedFolder` |
| `bundleMeta` | `field, op(add/remove/rename/set), value / from,to / values[]` | **仅合集**：同步修改所有分册，见 §2.3；`set` 用于编辑模式整字段写入 |
| `progress` | `page` 或 `clear=true` | 0-based 页索引 + `lastRead`；节流写盘 |
| `cover` | `rotate?`, `mirror?`, `width?` | 封面方向（0/90/180/270 + 镜像）与编辑模式宽度（160–1200px，`null` 恢复默认）；前端所有封面处统一套用方向，宽度仅作用于详情封面 |
| `refresh` | — | 重扫页数/章节/封面 |
| `shelfTag` | `tag, remove?` | 作品级 shelfTags 增删 |
| `habit` | `habitId` | 本部阅读习惯；空串恢复默认 |
| `fetch-metadata` | — | 单部抓取；成功后一键按作品名重命名本地文件夹（显示仅名称、目录为「作品名_禁漫号」），返回 `renameNote/codeNote/renamedFolder` |

`DELETE /api/comics/:id/review/:reviewId`：删除书评；删完最后一条时评分归零（历史评分仍可被此接口清理）。

### 7.3 合集

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| POST | `/api/bundles` | `ids[], title?` | 新建合集；失败件自动移出失败库，`message` 说明数量 |
| POST | `/api/bundles/edit` | `id, ids[], title?` | 编辑成员/标题，重建标签快照 |
| POST | `/api/bundles/dissolve` | `id` | 解散，成员回书库 |
| GET | `/api/bundles/:id/members` | — | 成员列表带 `order` |
| GET | `/api/bundles/candidates` | `q, except, self, limit` | 可加入合集的候选；排除失联/检视库/其它合集成员 |

关键词匹配统一走 `normSearch()` + `matchQuery()`（书库查询与合集候选共用）：先 NFKC 归一（全角「？」→半角 `?`、全角英数字/片假名→半角），去标点与符号（「」、[]、_ 等），折叠空白并小写，再按空格分词做 AND 包含匹配。同系列分册标题常混用全/半角问号、有无引号与副标题，逐字匹配会让「搜完整标题」只命中其中一部。纯标点关键词归一后为空时退回字面匹配，不会突然放开成全库。双语标题先把中文主名与日文原名拆开、用空格并进检索池，两个名字（含片段）都能检索，且不会因归一化去掉竖线而产生跨段误命中；也认记录里显式存的 `altTitle`。

### 7.4 书签、回收站、阅读历史

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/bookmarks` | — | `{items}`，按创建时间倒序，附作品快照 |
| POST | `/api/bookmarks` | `comicId, page, reason` 或 `id, reason` | 新增/覆盖（同作品同页唯一）或改原因 |
| DELETE | `/api/bookmarks?id=` | `id` | 删除书签 |
| GET | `/api/recycle` | — | 回收站条目 + 孤儿文件夹 |
| POST | `/api/recycle/restore` | `ids[]` | 还原文件夹并重扫，清除失联 |
| POST | `/api/recycle/purge` | `ids[]`（空=全部） | 彻底删除，不可撤销 |
| GET | `/api/history` | — | 最近阅读，排除 `lastRead` 空/失联/合集成员，`limit` 来自设置 |

### 7.5 抓取失败库

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/failed/list` | — | 失败件列表与原因 |
| GET | `/api/failed/status` | — | 计数状态 |
| POST | `/api/failed/restore` | `ids[]` | 清失败标记，回到待抓取 |
| POST | `/api/failed/open` | — | 在系统文件管理器定位失败名单（仅桌面） |
| POST | `/api/failed/open-list` | — | 打开失败名单文件（仅桌面） |
| POST | `/api/failed/retry` | `ids?[]` | 只重抓失败库；中断原样回滚 |

### 7.6 书库与文件系统

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| POST | `/api/fs/browse` | `path` | 目录浏览 |
| POST | `/api/fs/pick-folder` / `/api/fs/pick-file` | — | Electron 原生选择对话框 |
| POST | `/api/library/preview` | `path` | 扫描预览、重复冲突、压缩包列表 |
| POST | `/api/library/add` | `path, skipDuplicates?, overwrite?, onlineMetadata?, extractArchives?, html?` | 压缩包解压 + 扫描入库 + 恢复失联 + 清无效标签 |
| POST | `/api/library/refresh` | — | 自动解压书库内新增压缩包 + 增量重扫所有书库（签名未变的作品跳过逐页读取），返回 `archives/scanned/added/updated/restored/lost/skipped/cached/healedCovers/promoted/purged/errors` |
| POST | `/api/library/reorder` | `items[{path,level}]` 或 `paths[]` | 侧栏顺序与层级持久化 |
| POST | `/api/library/rename` | `path, name` | 只改显示名 |
| POST | `/api/library/level` | `path, level` | 一级/二级切换 |
| POST | `/api/library/info` | `path` | 占用空间、真实名、作品数、层级 |
| POST | `/api/library/reveal` | `path` | 资源管理器定位书库（仅桌面） |
| POST | `/api/library/move` | `path, parent` | 实体移动书库并同步所有作品路径，失败回滚 |
| POST | `/api/library/remove` | `path` | 移除书库与记录，不碰磁盘 |
| POST | `/api/library/remove-missing` | — | 一键清磁盘已消失的书库与记录 |

### 7.7 重复检视库

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/duplicates` | — | `pending/pendingCount/items/count/duplicatesDir` |
| GET | `/api/duplicates/status` | — | 纯内存计数，不扫描 |
| GET | `/api/duplicates/list` | — | 轻量清单（比对弹窗秒开） |
| GET | `/api/duplicates/compare?id=` | `id` | 两文件夹事实对比 |
| POST | `/api/duplicates/fetch` | `code` 或 `html` | 只查询正确作品名，不写库 |
| POST | `/api/duplicates/edit` | `id, title?, code?, folderName?` | 改元数据并同步重命名磁盘目录 |
| POST | `/api/duplicates/heal` | — | 自愈检视库（修裂图、孤儿转正、清理失联记录） |
| POST | `/api/duplicates/delete` | `ids[]` | 确认重复 → 进回收站 |
| POST | `/api/duplicates/move` | `ids[]` | 移入检视库 |
| POST | `/api/duplicates/restore` | `ids[]` | 误判纠正，移回原书库 |
| POST | `/api/duplicates/to-bundle` | `id, title?` | 转正后与正主成集/追加分册 |
| POST | `/api/duplicates/replace` | `id` | 反向替换正主，用户数据迁移，失败回滚 |
| POST | `/api/duplicates/open` | — | 打开检视库文件夹（仅桌面） |

### 7.8 收藏夹与标签

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| POST | `/api/collections` | `name` | 新建收藏夹 |
| POST | `/api/collections/rename` | `id, name` | 重命名 |
| DELETE | `/api/collections?id=` | `id` | 删除；其中作品回默认夹 |
| POST | `/api/shelf-tags` | `tag` | 新增左栏自建标签 |
| DELETE | `/api/shelf-tags?tag=` | `tag` | 删除 |
| POST | `/api/ignored-tags` | `field, name` 或 `names[]` | 登记无效标签 + 全库清理；写回由全局 `ignoredTags` 拦截，不再逐部抄 `excludedMeta` |
| DELETE | `/api/ignored-tags?field=&name=` | `field, name` | 解除无效，并清掉旧版残留的同名 `excludedMeta` 登记 |
| POST | `/api/ignored-tags/purge` | — | 全库再清一遍无效标签 |
| POST | `/api/tags/rename` | `field, from[], to` | 全库按字段改名、去重、同步 shelfTags |
| POST | `/api/tags/suggest` | `comicId, field, limit` | 相关标签推荐，最多 30 |

### 7.9 代理、抓取任务与浏览器窗口

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/proxy/status` | — | 当前代理与系统探测结果 |
| POST | `/api/proxy/apply` | `proxy` | 校验并应用到 Electron 网络栈，保存设置 |
| POST | `/api/proxy/test` | `url?, timeout?` | 连通性探测 |
| POST | `/api/jm/login-test` | `jmUser?, jmPass?`（缺省用已存密码） | 实际登录一次，返回 `{ ok, loginError?, user? }` |
| GET | `/api/jm/account` | — | 设置页回填用：返回 `{ user, pass }`（密码明文，供输入框显示；bootstrap 仍不下发） |
| GET | `/api/browser/status` | — | 内置抓取窗口优先，回退外部 CDP；附 `enabled` |
| POST | `/api/browser/open` | `url?` | 打开软件内抓取窗口 |
| POST | `/api/browser/close` | — | 关闭抓取窗口 |
| GET | `/api/metadata/batch-status` | — | 批量状态、速度、ETA、失败数、跳过数 |
| POST | `/api/metadata/batch-fetch` | `scope?=pending\|failed\|all, ids?, includeManual?` | 启动批量抓取（all=重抓全库，合集成员按个体抓）；重复启动 409 |
| POST | `/api/metadata/batch-cancel` | — | 请求取消，当前这部完成后停 |
| POST | `/api/metadata/clipboard` | 见 `importFromClipboard()` | 读剪贴板 HTML，识别作品并写回 |
| POST | `/api/metadata/import` | `id, html` | 粘贴页面 HTML 离线导入到指定作品 |

---

## 8. 开发约定与已知边界

### 8.1 版本与发布

- 当前 `package.json` 仍是 `0.33.0`；**只有用户明确说「升版本」时才升**。
- 日常改代码/修 bug：不改版本号、不写 CHANGELOG、不提交、不推送。
- 升版本时统一同步 5 处版本串：`package.json`、`package-lock.json`（顶层与 `packages.""`）、`server.js` 启动日志、`public/app.js` 文件头与设置页、`README.md`；补 CHANGELOG → 跑相关专项验证 → 提交/打 tag/Release → 同步 GitHub。

### 8.2 测试纪律

- 开发阶段不启动客户端、不跑历史测试集；验证用 `node --check`、CSS 括号平衡、纯 Node 沙箱。
- 升版本时只跑「改动模块 → 对应专项脚本」+ 一次关键冒烟；旧断言被新需求推翻就直接改断言。
- **重要教训**：沙箱验证不要 `require('./src/store.js')` 后调用 `upsertComic()/save()` 等真实方法——`upsertComic()` 内部会 `store.save()` 覆盖 `data/library.json`。要用纯假对象，或先备份数据文件。2026-12-10 曾因此误写 4 条测试数据，已从运行中的客户端内存导出 2536 条恢复。
- 沙箱里的作品数据必须带 `metaSource`（如 `'online'`），否则 `normalizeLocalTags()` 会清空 tags，造成假失败。

### 8.3 接口/前端改动检查清单

1. 新增 `data-*` 可点元素 → 同步更新 `app.js` 全局 click 的 selector。
2. 新增后端 action（如 `bundleMeta`）→ 同步更新 `api.js` 的正则白名单，否则分支永远不可达。
3. 新增视图 → 同步 `applyHash()` 白名单、`render()` 分支、`PAGED_VIEWS`、`renderNav()` 计数。
4. 涉及排序字段 → 先 `String(v ?? '')` 再 `localeCompare`，避免历史数据缺字段导致整页 500。
5. 涉及合集元数据 → 记住标签是读时派生，写要落到分册或 `bundleMeta`。
6. 涉及文件移动/删除 → 先确认目标不在程序目录，失败要回滚，用户数据按 ID 迁移。

### 8.4 已知边界

- 在线元数据适配器依赖站点结构，站点改版可能失效；建议配合手动录入/HTML 导入。
- 章节子目录会展平成一条阅读序列，暂无独立卷管理。
- `cbz/cbr/cb7` 未做内部页解析，压缩包入库依赖外部解压工具。
- 单用户本地 JSON，无云同步与账号体系；尚未打包单文件 exe。
- 浏览器模式下原生对话框、资源管理器定位、抓取窗口不可用，相关接口会返回明确错误。
- 本地 HTTP 没有用户账号体系，靠回环 Host / Origin / Sec-Fetch-Site 校验挡住网页跨站调用；同一台机器上的其他本地程序仍可直接请求，别把服务端口暴露到局域网。
