# FnCal Desktop

Windows 桌面月历与任务小组件，当前版本 **0.7.3**。

![Version](https://img.shields.io/badge/version-0.7.3-2f70ef)
![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078d4)
![License](https://img.shields.io/badge/license-MIT-green)

## 项目简介

FnCal Desktop 是一个轻量、常驻 Windows 桌面的月历与每日任务清单小组件，用来连接已有的 [FnCal](https://github.com/PaulCAI1593/FnCal) 服务（服务端原作者：PaulCAI1593）。它只读取和写入 FnCal 已有的 CalDAV 日历与任务数据，不包含也不修改服务端，适合把自建在 Windows 或飞牛 NAS 上的 FnCal 日程直接放到桌面。本项目是独立的第三方 Windows 客户端，并非 FnCal 服务端官方仓库。

- **技术栈**：Electron 39 + 原生 HTML / CSS / JavaScript；C# 原生启动器与系统托盘助手。
- **同步方式**：通过 CalDAV 与 FnCal 双向同步；任务写入采用本地优先队列，离线或重启后可继续同步。
- **交互方式**：月历、当日清单、快速添加、重复任务、拖拽改期、深浅色主题和系统托盘。
- **数据位置**：程序与用户数据分离，升级或替换程序目录不会覆盖已有配置、缓存和待同步队列。

## 界面截图

以下截图均由 0.7.3 程序连接本地模拟 CalDAV 数据实际截取，示例账号、日历和事项均为演示数据。

### 主界面

默认以紧凑月历铺满小部件，显示农历、ISO 周次、日程与任务色条；点击日期可临时打开当日清单。

![主界面](docs/screenshots/01-main-light.png)

### 当日清单与快速添加

点击日期、`+N` 或右键「查看当日事项」打开当日清单浮层；顶部输入框可快速添加任务，列表按「待办 / 已完成」分组。

![当日清单与快速添加](docs/screenshots/02-day-agenda.png)

### 重复任务编辑器

新建或编辑任务时可设置每天、每周、工作日、每月、每年或自定义重复规则，并按次数或截止日期结束。

![重复任务编辑器](docs/screenshots/03-repeat-task-editor.png)

### 连接、外观与启动设置

设置页集中管理 FnCal 连接、主题、界面不透明度、一周开始、开机启动、周次与右侧当日清单开关。

![设置浅色主题](docs/screenshots/04-settings-light.png)

![设置深色主题](docs/screenshots/05-settings-dark.png)

### 深色主题与右侧当日清单

开启「显示右侧当日清单」后，月历与当日清单并排常驻；深色主题与 70%–100% 背景不透明度即时生效并持久化。

![深色主题两栏布局](docs/screenshots/06-dark-agenda-pane.png)

### 事项详情

点击事项查看详情，可编辑、标记完成 / 恢复待办、删除，或在 FnCal 中打开。

![事项详情](docs/screenshots/07-item-detail.png)

### 拖拽改期

按住任务或日程拖动到其它日期即可改期，拖动时显示目标日期浮层并高亮目标格；松开后先保存本地，再在后台同步。

![拖拽改期](docs/screenshots/08-drag-reschedule.png)

## 特色功能

### 1. 桌面月历与窗口行为

- **无边框桌面小组件**：透明背景、可自由拖动和缩放，默认尺寸 880×640，最小尺寸 380×460；窗口位置、尺寸和停靠边会被记住。
- **贴边吸附与留白**：靠近当前显示器工作区边缘时自动吸附，可见卡片与工作区边缘保留 10 DIP 留白；支持多显示器和不同 DPI 缩放，平局时保持当前停靠边。
- **月历信息**：显示农历和节日，月首日期带月份标签；可切换周一 / 周日起始，ISO 周次可随时开关，开启后显示为 `W49` 等小号标签。
- **日期导航**：顶栏支持上个月、今天、下个月；日期按钮支持方向键移动、`Home` / `End` 跳到一周首尾；`F5` 或顶部刷新按钮手动同步。
- **日期右键菜单**：在日期格上右键可「新建日程或任务」「查看当日事项」「立即同步」「在 FnCal 中打开这一天」。
- **菜单与设置入口**：右上角 `⋯` 菜单包含「窗口置顶」「隐藏到托盘」「连接与设置…」；仅当托盘助手注册成功后才允许隐藏到托盘，避免窗口藏丢。

### 2. 当日清单与快速添加

- **临时浮层与常驻面板**：默认关闭右侧当日清单，月历铺满整个小部件；点击日期、`+N` 或右键「查看当日事项」弹出当日清单浮层。可在设置 → 日历与启动中开启「显示右侧当日清单」，开启后右侧常驻显示。
- **分组与操作**：当日清单区分「待办 / 已完成」，任务带圆形勾选框，日程显示时间段与所属日历；底部提供「＋ 新建日程或任务」和「在 FnCal 中打开」。
- **快速添加任务**：在当日清单顶部的输入框输入标题，按回车或点「添加」，即按所选日期创建全天任务（使用默认任务列表）；先本地落盘并入队，界面立即出现新任务，后台再写入 FnCal，失败自动重试。提交期间输入框和按钮会锁定，关闭后立刻重开也不会重复创建。
- **自适应窄窗**：窗口宽度小于 720px 且开启右侧当日清单时，自动切换为「迷你点阵月历 + 下方当日清单」；未开启右侧面板时，窄窗仍保持普通月历布局。
- **完成排序**：任务勾选完成后立即沉到「已完成」区域，取消完成后回到未完成区域；已完成事项在浅色主题下淡化显示。

### 3. 新建、编辑与删除事项

- **日程与任务**：点击顶栏 `＋` 新建事项，可在「日程 / 任务」之间切换；支持标题（必填）、所属列表、颜色（跟随列表默认色或手动选择 9 种颜色）、全天 / 定时、开始 / 结束日期时间、地点、备注。
- **任务到期与重复**：任务支持全天到期或具体到期时间，并可设置重复规则；表单校验必填项与范围，错误用中文就近提示。
- **详情管理**：点击月历中的事项查看详情，可编辑、标记完成 / 恢复待办、删除；删除前有确认提示，删除后立即从界面移除并后台同步。
- **重复实例**：重复事项的某一次可以单独编辑、删除或改期，只影响当前实例，系列中其它日期保持不变。
- **在 FnCal 中打开**：事项详情、当日清单、设置页和日期右键菜单均可跳转到 FnCal 网页对应位置。

### 4. 重复任务（RRULE）

- **预设与自定义**：支持单次、每天、每周、每个工作日（周一至周五）、每月（按日期或第几个星期几，含「最后一个」）、每年，以及自定义间隔。
- **自定义范围**：可设置每 N 天 / 周 / 月 / 年（N 为 1–999）、每周多选星期、每月按日期或星期几、以及不限 / 按次数 / 按截止日期结束。
- **与 FnCal 一致**：保存的 RRULE 与 FnCal 网页端使用相同的公历重复规则与 `X-FNCAL-REPEAT-ANCHOR` 约定，保存后网页端和其他客户端可读。
- **循环任务完成**：v0.7.3 起，完成循环任务时桌面端发送标准 CalDAV 完成（`STATUS:COMPLETED`），由 FnCal 服务端归档原日期实例并生成下一期；桌面端随后刷新快照，原日期显示已完成记录，下一期继续待办。

### 5. 拖拽改期

- **拖动交互**：在月历中按住任务或日程，移动超过 7 像素后进入拖拽；原位置淡出，跟随指针的浮层显示目标日期，目标格高亮。松开即改期；拖到原日期、日历外或按 `Esc` / 失去焦点则取消。
- **保留时间信息**：全天任务和日程移动到目标日期；定时任务保留原时、分，定时日程保留原开始时间和持续时长；跨多日全天日程保持占用天数。
- **重复实例例外**：重复日程的单个实例改期只新增或更新该实例的 `RECURRENCE-ID` 例外，原 `RRULE`、系列起点和其它实例不动。
- **本地优先同步**：改期先原子更新本地缓存并持久入队，界面立即显示待同步状态；后台以原资源 URL 和 `If-Match` 条件更新，离线、失败或重启后自动重试并对账，不会重复创建第二条日程或任务。

### 6. 本地优先、离线队列与同步策略

- **启动缓存**：应用启动并配置账号后全量拉取当前账号的日程与任务并缓存；此后切换上一月、下一月、返回今天、点击日期都只读本地数据，不发起同步，也不出现加载闪烁。
- **手动刷新**：没有定时自动全量刷新；顶栏刷新按钮、`F5`、托盘菜单「立即刷新」或日期右键「立即同步」才会拉取服务端最新数据。保存连接设置后会重新同步。
- **任务离线队列**：任务的新建、编辑、完成 / 取消完成、删除和拖拽改期先更新内存与本地缓存并持久入队（`outbox-<账号摘要>.json`），重启或崩溃后可恢复；上传失败按退避策略自动重试。
- **幂等与冲突处理**：新建任务使用幂等客户端 UID 与 `If-None-Match`，网络重试不会重复创建；更新 / 完成 / 删除使用 ETag 与 `If-Match` 条件请求，服务端冲突时对账而不是静默覆盖。
- **删除墓碑**：任务删除在本地立即移出日历与清单，离线期间保留墓碑，恢复网络后继续 `DELETE`；服务端已不存在（404）按幂等成功处理，不会把任务重新带回界面。
- **日程写入**：日程支持查看、新建、编辑、删除和拖拽改期，变更写回 CalDAV；定时或全天日程的编辑会保留不相关的标题、备注、地点、颜色、提醒和重复信息。

### 7. 外观与主题

- **主题**：设置 → 外观支持跟随系统、浅色、深色三种模式；跟随系统会随 Windows 浅色 / 深色模式自动切换。
- **不透明度**：背景不透明度可在 70%–100% 之间调整，即时预览并写入本地配置；不透明度只作用于背景纸面，文字、图标、按钮和弹窗保持清晰可读。
- **周次与周起始**：ISO 周次可开关；一周可从周一或周日开始；两项设置即时生效并持久化。
- **开机自动启动**：设置 → 日历与启动可开启「开机自动启动」，登录 Windows 后自动显示桌面小部件。

### 8. Windows 系统托盘

- **原生托盘助手**：`tray-host.exe` 负责托盘图标和右键菜单，声明 PerMonitorV2 DPI 感知，菜单字体、图标边距、行高和勾选框随光标所在显示器 DPI 缩放，支持 100%–200% 及混合 DPI 多显示器。
- **托盘操作**：左键单击托盘图标切换显示 / 隐藏；右键菜单提供显示 / 隐藏、立即刷新、连接与设置…、窗口置顶、开机自动启动、打开 FnCal 网页、退出。
- **可靠性**：托盘助手每次注册检查 `Shell_NotifyIcon` 结果，Explorer 重启后响应 `TaskbarCreated` 重新注册，异常退出时主进程自动拉起；托盘图标会被标记为用户级提升显示，不使用全局自动隐藏开关。
- **受限目录回退**：从带低完整性标签的目录启动时，启动器会自动转交到 `%LOCALAPPDATA%\Programs\FnCal Desktop` 的已安装副本，确保托盘图标和 `%APPDATA%` 写入正常。

### 9. 连接、安全与数据分离

- **连接 FnCal**：在设置中填写 FnCal 首页地址（如 `http://192.168.1.20:5288` 或 HTTPS 域名）、用户名和 CalDAV 密码 / 应用专用密码；「测试连接」只验证连接和发现日历，不保存设置。
- **HTTPS 与自签名证书**：使用 `http://` 时会显示明文传输警告；使用自签名或自定义 HTTPS 证书时，可手动勾选「信任自签名或自定义 HTTPS 证书」，开启后会跳过 TLS 证书校验，请仅在可信局域网使用。
- **密码存储**：密码通过 Electron `safeStorage` 使用当前 Windows 用户的凭据密钥加密后保存在本机 `config.json`；仅当系统安全存储不可用时才回退为本地编码存储。更换 Windows 用户或复制配置后无法解密时，需要重新输入密码。
- **数据与程序分离**：默认用户数据目录为 `%APPDATA%\FnCal Desktop`（不可用时回退到 Local / Temp / 便携目录旁的 `data`），可用环境变量 `FNCAL_WIDGET_USER_DATA` 指定独立目录。配置、缓存和离线队列都在数据目录中，升级或卸载程序不会删除这些数据。
- **发布包不含用户数据**：便携版 ZIP 与安装包只包含程序文件，不包含本机配置、缓存、待同步队列、日志或凭据。

## 下载安装

最新版本 **0.7.3** 的发布页：

<https://github.com/dionverse/fncal-desktop/releases/tag/v0.7.3>

| 文件 | 大小 | 说明 |
| --- | --- | --- |
| `FnCal-Desktop-0.7.3-win32-x64-Setup.exe` | 92.2 MiB（96,677,528 字节） | 推荐。NSIS 安装包，按当前用户安装到 `%LOCALAPPDATA%\Programs\FnCal Desktop`，不需要管理员权限，创建桌面与开始菜单快捷方式，并注册卸载程序。 |
| `FnCal-Desktop-0.7.3-win32-x64.zip` | 130.6 MiB（136,931,452 字节） | 免安装便携版。完整解压到一个新文件夹后运行 `FnCal Desktop.exe`。 |
| `SHA256SUMS.txt` | — | 以上两个文件的 SHA-256 校验值。 |

**SHA-256：**

```text
6f0c0db2d04dd12739d5c266f81743981e7f3c6c5e85bb690755422b73d95937  FnCal-Desktop-0.7.3-win32-x64-Setup.exe
bbd8a1003dc43262fd197b3d538923c82434fe440dc3cbe48059fa6325ec2f6e  FnCal-Desktop-0.7.3-win32-x64.zip
```

**校验下载文件（PowerShell）：**

```powershell
Get-FileHash .\FnCal-Desktop-0.7.3-win32-x64-Setup.exe -Algorithm SHA256
Get-FileHash .\FnCal-Desktop-0.7.3-win32-x64.zip -Algorithm SHA256
```

**安装与卸载：**

1. 运行 `FnCal-Desktop-0.7.3-win32-x64-Setup.exe`，按向导选择安装目录并完成安装；安装完成后可勾选「运行 FnCal Desktop」。
2. 首次启动会显示连接引导，填写 FnCal 服务器地址、用户名和 CalDAV 密码，点击「测试连接」确认后保存并连接。
3. 卸载可通过「设置 → 应用 → 已安装的应用」中的 FnCal Desktop，或开始菜单中的「卸载 FnCal Desktop」。卸载只移除程序文件与快捷方式，**不会删除 `%APPDATA%\FnCal Desktop` 中的配置、缓存和待同步队列**。

**系统要求：**

- Windows 10 / 11 x64（win32-x64）。
- 安装包当前未做代码签名，首次运行可能看到 Windows SmartScreen 提示；请先核对上方 SHA-256 后再选择运行。
- 便携版请完整解压后再运行；在部分受限目录中启动时，启动器会优先转交到已安装副本。

## 从源码构建

### 环境要求

- Windows 10 / 11 x64。
- Node.js 22 或更高版本（本次 0.7.3 发布使用 Node.js 24 验证）。
- pnpm（仓库提供 `pnpm-lock.yaml`）或 npm。
- .NET Framework 4.x 自带的 C# 编译器 `csc.exe`（Windows 默认提供，用于构建原生启动器和托盘助手）。
- NSIS 3.x（仅构建安装包时需要；确保 `makensis.exe` 在 `PATH` 中，或通过环境变量 `MAKENSIS` / `NSIS_DIR` 指定）。

### 安装依赖与开发运行

```powershell
pnpm install
npm start          # 开发运行
npm test           # 运行全部自动化测试
```

`npm start` 会从项目内的 Electron 运行时启动应用；首次启动未配置账号时会进入连接引导。开发数据目录同样可通过 `FNCAL_WIDGET_USER_DATA` 指定为独立目录。

### 构建便携版 ZIP

```powershell
npm run pack
```

生成：

- `dist/FnCal-Desktop-0.7.3-win32-x64.zip`
- `dist/SHA256SUMS.txt`

`npm run pack` 默认还会把不带用户数据的程序复制到 `%LOCALAPPDATA%\Programs\FnCal Desktop`，创建桌面快捷方式，并在便携目录存在已配置账号时迁移数据。发布构建或本机已有安装时，可设置以下环境变量跳过部署与迁移：

```powershell
$env:FNCAL_SKIP_DEPLOY = '1'
$env:FNCAL_SKIP_DATA_MIGRATION = '1'
$env:FNCAL_SKIP_SHORTCUT = '1'
npm run pack
```

### 构建 NSIS 安装包

```powershell
npm run pack:installer
```

该命令使用 `dist/FnCal Desktop-win32-x64/` 中已构建的程序，调用 NSIS 生成：

- `dist/FnCal-Desktop-0.7.3-win32-x64-Setup.exe`
- 更新 `dist/SHA256SUMS.txt`

如果 `makensis.exe` 不在 `PATH` 中：

```powershell
$env:MAKENSIS = 'C:\Program Files (x86)\NSIS\makensis.exe'
npm run pack:installer
```

也可以一次完成便携版与安装包：

```powershell
npm run pack:all
```

> 安装包只打包程序运行文件，会自动排除 `data/` 目录和 `*.log`，不会把本地用户数据带入安装包。

### 自动化测试覆盖

`npm test` 使用 Node 内置测试运行器，覆盖 CalDAV 发现与拉取、ICS 解析与编辑、重复规则、任务离线队列、幂等与冲突对账、拖拽改期、窗口吸附、外观设置、托盘助手与界面结构等。真实 FnCal 服务器不参与自动化测试。

## 目录结构

```text
.
├─ assets/                     # 应用图标与托盘图标
├─ launcher/                   # C# 原生启动器（--no-sandbox、低完整性目录转交）
├─ scripts/
│  ├─ start-dev.cjs            # 开发启动脚本
│  ├─ build-portable.cjs       # 便携版 ZIP 与已安装副本部署
│  ├─ build-installer.cjs      # NSIS 安装包构建脚本
│  └─ installer.nsi            # NSIS 安装 / 卸载脚本
├─ src/
│  ├─ main/                    # Electron 主进程
│  │  ├─ main.cjs              # 窗口、IPC、托盘、配置与同步主流程
│  │  ├─ caldav.cjs            # CalDAV 发现、拉取与写入
│  │  ├─ ics.cjs / ics-edit.cjs# iCalendar 解析与字段编辑
│  │  ├─ mutations.cjs         # 新建、编辑、完成、删除等写操作
│  │  ├─ task-outbox.cjs       # 任务离线队列与幂等重试
│  │  ├─ appearance.cjs        # 主题、不透明度、周次、当日清单开关
│  │  ├─ preferences.cjs       # 周起始、开机启动等偏好
│  │  ├─ storage.cjs           # 数据目录与旧版数据迁移
│  │  ├─ window-dock.cjs       # 贴边吸附与多显示器定位
│  │  ├─ tray-runtime.cjs      # 原生托盘助手暂存与启动
│  │  ├─ tray-promotion.cjs    # 托盘图标用户级提升
│  │  └─ vendor/ical/          # ical.js（Puter fork，MIT）
│  ├─ renderer/                # 无框架渲染层
│  │  ├─ index.html            # 页面结构
│  │  ├─ app.js                # 月历、清单、拖拽、弹窗、交互逻辑
│  │  ├─ styles.css            # 主题、透明度、响应式与组件样式
│  │  └─ vendor/               # 农历核心与 FnCal 许可说明
│  ├─ shared/                  # 重复规则与日历辅助函数
│  └─ preload.cjs              # contextBridge 安全 IPC 接口
├─ test/                       # node:test 自动化测试
├─ tools/
│  ├─ TrayHost.cs              # 原生 WinForms 托盘助手（PerMonitorV2 DPI）
│  └─ tray-host.manifest       # 托盘助手清单
├─ docs/screenshots/           # README 使用的真实界面截图
├─ package.json
├─ pnpm-lock.yaml
├─ LICENSE
├─ THIRD_PARTY_NOTICES.md
└─ README.md
```

以下目录仅用于本地开发或构建，已在 `.gitignore` 中排除：`node_modules/`、`dist/`、`.artifacts/`、`build/`、日志文件、内部验证资料 `docs/verification-*/` 以及本地数据目录。

## 版本说明

### v0.7.3

- **修复循环任务完成未保留历史实例**：完成循环任务时改为发送标准 CalDAV 完成（`STATUS:COMPLETED`），不再在本地直接推进 `DUE`；由 FnCal 服务端归档原日期实例并重建下一期，上传成功后自动刷新快照显示归档与下一期。此前全天任务本地推进 `DUE;VALUE=DATE` 与服务端按 `X-FNCAL-REPEAT-ANCHOR` 计算的下一次时刻相差 8 小时，导致服务端未写归档。

### v0.7.2

- 修复托盘图标右键菜单在高 DPI 缩放下模糊：托盘助手声明 PerMonitorV2 DPI 感知，按光标所在显示器 DPI 缩放菜单，并处理 `WM_DPICHANGED` 适配混合 DPI。

### v0.7.1

- 修复右上角 `⋯` 菜单三项点击无效；移除标题栏齿轮按钮，设置统一从 `⋯` 菜单与托盘菜单进入。
- 右侧「当日清单」改为可选、默认隐藏；关闭时点击日期弹出当日清单浮层，开启后在右侧常驻显示。
- 吸附/停靠增加 10 DIP 留白，并修复缩放或工作区变化后的重锚定。
- 循环任务完成改由 FnCal 服务端归档，旧版本地历史副本自动清理。

## 许可证与贡献

### 许可证

本项目以 [MIT License](LICENSE) 发布。第三方组件（FnCal 农历核心、ical.js、Electron、Chromium 等）的版权与许可说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；仓库中同时保留了 vendor 目录内的原始许可文件。

### 致谢

- 感谢 [PaulCAI1593/FnCal](https://github.com/PaulCAI1593/FnCal) 原作者 PaulCAI1593 开源 FnCal 服务端，以及提供 CalDAV 数据模型、重复规则约定与农历核心。
- 感谢 [ical.js (Puter fork)](https://github.com/HeyPuter/everything)、[Electron](https://www.electronjs.org/) 与 Chromium 等开源项目。

### 贡献

欢迎通过 Issue 反馈问题或提交 Pull Request：

1. 提交前运行 `npm test`，确保自动化测试全部通过；涉及界面的改动请附上实际运行截图或操作说明。
2. 保持改动聚焦，不顺便重构无关代码；新增功能请补充对应测试或验证说明。
3. 请勿提交 `node_modules/`、`dist/`、`.artifacts/`、`build/`、日志、截图临时文件，以及任何真实服务器地址、账号、密码、Token 或用户配置文件。
4. 提交截图或复现资料前，请使用合成数据和本地模拟服务，移除个人日历内容与凭据。
5. 发现安全问题时，请避免在公开 Issue 中粘贴真实账号、密码或服务器地址。
