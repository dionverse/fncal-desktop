# 第三方组件与许可说明

FnCal Desktop 以 MIT 许可证发布，源代码与 Windows 安装包中包含以下第三方组件。各组件仍适用其原始许可证。

| 组件 | 用途 | 许可证 | 版权与许可文件 |
| --- | --- | --- | --- |
| [FnCal](https://github.com/PaulCAI1593/FnCal) | FnCal 服务端（原作者 PaulCAI1593）；CalDAV 数据模型、重复规则约定与农历核心 | MIT | Copyright (c) 2026 PaulCAI1593；见 [src/renderer/vendor/FnCal-LICENSE.txt](src/renderer/vendor/FnCal-LICENSE.txt) |
| [ical.js (Puter fork)](https://github.com/HeyPuter/everything) | iCalendar / vCard 解析与重复展开 | MIT | Copyright (c) 2026 Puter Technologies Inc.；见 [src/main/vendor/ical/LICENSE](src/main/vendor/ical/LICENSE) 与 [src/main/vendor/ical/VERSION](src/main/vendor/ical/VERSION) |
| [Electron](https://www.electronjs.org/) | Windows 桌面运行时 | MIT | 发行包内附 `LICENSE` |
| Chromium 及随附组件 | Electron 内置渲染引擎 | BSD 风格及各自许可证 | 发行包内附 `LICENSES.chromium.html` |

MIT 许可证允许使用、复制、修改、合并、发布、分发、再许可和销售，但要求在软件副本中保留上述版权声明与许可声明。完整许可证文本见仓库中的 `LICENSE`、`src/renderer/vendor/FnCal-LICENSE.txt` 与 `src/main/vendor/ical/LICENSE`，以及发布包内的对应文件。
