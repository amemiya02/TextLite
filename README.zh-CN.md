<div align="center">

<img src="app-icon.svg" width="112" height="112" alt="TextLite 图标">

# TextLite

**轻量、快速的桌面文本与代码编辑器。**

安装包只有 4.5 MB，不到一秒即可打开窗口，日常编辑需要的功能一应俱全。

[![Release](https://img.shields.io/github/v/release/amemiya02/TextLite?style=flat-square&color=5B5FEA&label=release)](https://github.com/amemiya02/TextLite/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/amemiya02/TextLite/total?style=flat-square&color=5B5FEA)](https://github.com/amemiya02/TextLite/releases)
[![Stars](https://img.shields.io/github/stars/amemiya02/TextLite?style=flat-square&color=FFB02E)](https://github.com/amemiya02/TextLite/stargazers)
[![Installers](https://img.shields.io/badge/installers-Windows%20%7C%20macOS-0078D4?style=flat-square)](#安装)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-backend-B7410E?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-UI-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![CodeMirror](https://img.shields.io/badge/CodeMirror-6-D30707?style=flat-square)](https://codemirror.net)
[![License](https://img.shields.io/badge/license-MIT-5B5FEA?style=flat-square)](LICENSE)

[English](README.md) · **简体中文**

[安装](#安装) · [功能](#功能) · [比较](#与其他编辑器的比较) · [快捷键](#快捷键) · [从源码构建](#从源码构建) · [路线图](#路线图)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-light.png">
  <img src="docs/screenshot-dark.png" width="880" alt="TextLite 正在编辑 Rust 文件，左侧为文件夹浏览器，右侧为缩略图">
</picture>

</div>

## 为什么选择 TextLite

TextLite 是原生桌面应用：后端用 Rust 编写（[Tauri 2](https://tauri.app)），界面使用操作系统自带的
WebView，编辑器核心是 [CodeMirror 6](https://codemirror.net)。应用不捆绑浏览器内核，所以体积很小；
文件读写、编码转换、全项目搜索等耗时操作都在 Rust 中完成，不会阻塞界面。

| | |
| --- | --- |
| 安装包 | 4.5 MB（setup `.exe`）· 6.1 MB（`.msi`） |
| 安装后的可执行文件 | 约 16 MB |
| 冷启动到窗口可用 | 0.6–0.8 秒 |
| 打开 60 MB、80 万行的日志文件 | 约 0.7 秒 |

<sub>以上数据为 v0.1.1 在一台 Windows 11 笔记本上的实测结果，不同机器会有差异。</sub>

## 安装

请到 [**Releases 页面**](https://github.com/amemiya02/TextLite/releases/latest) 下载最新安装包。

| 平台 | 安装包 | 状态 |
| --- | --- | --- |
| Windows 10 / 11（x64） | `TextLite_x.y.z_x64-setup.exe` 或 `TextLite_x.y.z_x64_en-US.msi` | 已构建并测试 |
| macOS（Apple Silicon 与 Intel） | `TextLite_x.y.z_universal.dmg` | 在 GitHub 的 macOS 运行器上构建，仅验证过可以启动 |
| Linux | [从源码构建](#从源码构建) | 尚未测试 |

Windows 用户请注意：

- 安装包暂未进行代码签名，首次运行时 SmartScreen 会弹出警告，选择 **更多信息 → 仍要运行** 即可。
- TextLite 依赖 WebView2 运行时。Windows 11 已自带；在 Windows 10 上如果缺少，安装程序会自动下载。

macOS 用户请注意：

- 打开 `.dmg`，把 TextLite 拖到“应用程序”文件夹。
- 应用尚未经过 Apple 公证，首次启动会被 macOS 拦截。请打开 **系统设置 → 隐私与安全性**，选择 **仍要打开**；或者执行一次 `xattr -dr com.apple.quarantine /Applications/TextLite.app`。
- 应用内更新目前仅支持 Windows。在 macOS 上请到 Releases 页面下载新版本。

## 功能

### 编辑

- 支持 140 多种语言的语法高亮。语法文件按需加载，只为实际打开的语言付出开销。
- 多光标：`Ctrl+D`、`Ctrl+Shift+L`、`Ctrl+Alt+↑/↓`，按住 `Alt` 拖动可进行列选择。
- 查找与替换：支持正则表达式、全词匹配、区分大小写，并实时显示匹配数量。可以只在选中的文本内查找或替换，也可以列出文件中的全部匹配项并跳转。
- **分屏编辑**：左右或上下并排编辑两个文件，也可以同时查看同一文件的两处位置；两侧共享文本和撤销历史。
- **宏**：录制你的输入和操作（`Ctrl+Shift+R`），然后回放一次、指定次数，或一直执行到文件末尾。撤销一次即可还原整次回放。
- 书签：给行做标记、在标记之间循环跳转，重启后书签仍然保留。
- 代码折叠、括号匹配、自动补全括号、缩进参考线、缩略图。
- 格式化或压缩 JSON，不改变其中数字和字符串的写法。
- 单词补全、注释切换，以及行操作：移动、复制、合并、排序、去重、大小写转换。
- 按文件自动检测缩进，可在制表符与空格之间转换。
- **EditorConfig**：按 `.editorconfig` 设置缩进、行尾空白和文件末尾换行；新文件还会采用其中的编码和换行符，已有文件不会被转换。可通过 `"editorConfig": false` 关闭。

### 文件

- 自动检测编码：UTF-8、UTF-16、GBK、Shift JIS、Windows-125x 等。可在状态栏中用其他编码重新打开或保存文件。
- 保留原有换行符（LF、CRLF、CR），也可在状态栏中切换；文件混用换行符时，状态栏会提示。
- 原子化保存；在 Windows 上会保留文件的属性、权限和备用数据流。如果目标编码无法表示某些字符，保存会被拒绝，而不是写出损坏的文件。
- 文件被其他程序修改后会自动重新加载；如果有未保存的修改，会先询问。只替换发生变化的部分；光标位于末尾时，视图会跟随不断增长的日志。
- 大文件以精简模式打开（不做高亮），保持流畅。

### 工作流

- **热退出**：随时关闭程序，未保存的内容会在下次启动时恢复，即使会话文件丢失也一样。
- **会话恢复**：标签页按需加载，标签再多也不会拖慢启动。
- **转到文件**（`Ctrl+P`）：模糊匹配，支持 `文件:行号` 跳转。
- **转到符号**（`Ctrl+R`，或在面板中输入 `@`）：列出当前文件中的函数、类、标题和配置节，支持约 60 种语言，在列表中移动时编辑器会实时预览。
- **后退与前进**（`Alt+←/→`，或鼠标侧键）：跨文件回到之前所在的位置。
- **Markdown 预览**（`Ctrl+Shift+V`）：显示在编辑器旁边，随输入更新、随编辑器滚动，支持表格、任务列表、代码高亮和本地图片。不执行脚本，也不加载任何网络内容。双击段落可跳转到对应的源文本。
- **在文件中查找 / 替换**：多线程、遵循 `.gitignore`、结果流式返回，支持包含与排除的 glob 模式。
- **命令面板**（`Ctrl+Shift+P`）：所有操作都可以从这里执行。
- 文件夹浏览器：新建、重命名、删除（移入回收站）。侧边栏可一键（或按 `Ctrl+B`）折叠成一条窄图标栏。
- 文件类型图标：显示在文件浏览器、标签页、转到文件和搜索结果中，覆盖约 790 种扩展名和 920 个常见文件名。
- 标签页可拖动排序，可重新打开已关闭的标签页。
- 十四套配色主题：TextLite Dark、TextLite Light、Monokai、Nord、Dracula、One Dark、Tokyo Night、Catppuccin Mocha、Catppuccin Latte、Gruvbox Dark、GitHub Dark、GitHub Light、Solarized Light、Rosé Pine Dawn，另有跟随系统明暗的自动模式。
- 内置更新：启动时检查新版本，经你确认后下载、校验签名并安装。可通过 `"checkForUpdates": false` 关闭自动检查。
- 单实例：从资源管理器打开文件时复用已有窗口。
- 设置（`Ctrl+,`）：可搜索的对话框，修改立即生效；也可以通过 **Preferences: Edit Settings as JSON** 直接编辑 JSON 文件。
- 所有操作都可以用键盘完成，包括菜单（`Alt` 或 `F10`）、标签页和搜索结果。
- 自定义快捷键：通过 **Preferences: Keyboard Shortcuts** 为任意命令录制新的按键组合，或者直接编辑设置文件中的 `"keybindings"`。

<div align="center">
<img src="docs/screenshot-palette.png" width="720" alt="在编辑器上方打开的命令面板">
</div>

## 与其他编辑器的比较

TextLite 并不打算取代 IDE，它也比下面每一款编辑器都年轻。

| | TextLite | Sublime Text | Notepad++ | VS Code |
| --- | --- | --- | --- | --- |
| 价格 | 免费 | 个人许可证 99 美元 | 免费 | 免费 |
| 许可证 | MIT | 专有软件 | GPL | 源码为 MIT；官方构建版使用微软许可证 |
| 平台 | Windows、macOS（Linux 需从源码构建） | Windows、macOS、Linux | 仅 Windows | Windows、macOS、Linux |
| Windows x64 安装包 | 4.5 MB | 约 22 MB | 约 7 MB | 约 289 MB |
| 命令面板 | 有 | 有 | 无 | 有 |
| 技术基础 | Rust + 系统 WebView | 原生，闭源 | C++ / Win32 / Scintilla | Electron |

<sub>安装包大小于 2026-11-29 测得：Sublime Text build 4215、Notepad++ 8.9.9.1、VS Code 1.148.0（系统安装版）。</sub>

## 快捷键

下表为 Windows 和 Linux 上的快捷键。在 macOS 上一般用 `Cmd` 代替 `Ctrl`（替换为 `Cmd+Alt+F`）；macOS 上的快捷键尚未经过测试。

| 操作 | 快捷键 |
| --- | --- |
| 命令面板 | `Ctrl+Shift+P` 或 `F1` |
| 转到文件 / 符号 / 行 | `Ctrl+P` / `Ctrl+R` / `Ctrl+G` |
| 新建 / 打开文件 / 打开文件夹 | `Ctrl+N` / `Ctrl+O` / `Ctrl+Shift+O` |
| 保存 / 另存为 | `Ctrl+S` / `Ctrl+Shift+S` |
| 关闭标签页 / 重新打开已关闭的标签页 | `Ctrl+W` / `Ctrl+Shift+T` |
| 下一个 / 上一个标签页 | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| 分屏 / 切换到另一窗格 | `Ctrl+\` / `F6` |
| 后退 / 前进 | `Alt+←` / `Alt+→` |
| Markdown 预览 | `Ctrl+Shift+V` |
| 开始或停止录制宏 / 回放宏 | `Ctrl+Shift+R` / `Ctrl+Shift+M` |
| 跳到第 1–9 个标签页 | `Alt+1` … `Alt+9` |
| 查找 / 替换 | `Ctrl+F` / `Ctrl+H` |
| 在选区内查找 / 列出全部匹配项（在查找栏中） | `Alt+L` / `Alt+A` |
| 在文件中查找 | `Ctrl+Shift+F` |
| 切换书签 / 下一个 / 上一个 | `Ctrl+F2` / `F2` / `Shift+F2` |
| 选中下一个相同内容 / 选中全部相同内容 | `Ctrl+D` / `Ctrl+Shift+L` |
| 在上方 / 下方添加光标 | `Ctrl+Alt+↑` / `Ctrl+Alt+↓` |
| 切换注释 | `Ctrl+/` |
| 移动行 / 复制行 | `Alt+↑/↓` / `Ctrl+Shift+D` |
| 删除行 / 合并行 | `Ctrl+Shift+K` / `Ctrl+J` |
| 切换侧边栏 / 自动换行 | `Ctrl+B` / `Alt+Z` |
| 缩放 | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` |
| 菜单栏 | `Alt` 或 `F10` |
| 设置 | `Ctrl+,` |

以上是默认快捷键。要修改某一个，可以在命令面板中运行 **Preferences: Keyboard Shortcuts**，或者写进设置文件：

```json
"keybindings": {
  "edit.duplicateLine": "Ctrl+D",
  "selection.nextOccurrence": ""
}
```

空字符串表示移除该快捷键。编辑器内置的按键（撤销、移动行等）不受影响，会与你为同一命令新增的快捷键同时生效。

## 从源码构建

环境要求：[Rust](https://rustup.rs)、[Node.js](https://nodejs.org) 20.19 及以上，以及对应平台的
[Tauri 依赖](https://tauri.app/start/prerequisites/)（Windows 需要 WebView2，Linux 需要
WebKitGTK，macOS 无需额外安装）。

```sh
git clone https://github.com/amemiya02/TextLite.git
cd TextLite
npm install
npm run app:dev      # 以热重载方式运行桌面应用
npm run app:build    # 优化构建，安装包输出到 src-tauri/target/release/bundle
```

`npx tauri build --no-bundle` 只生成可执行文件（`src-tauri/target/release/textlite`）。

`npm run app:release` 还会生成内置更新功能所需的签名安装包。它需要通过 `TAURI_SIGNING_PRIVATE_KEY`
提供私钥，而私钥不在本仓库中。如果你要发布自己的构建，请用 `npx tauri signer generate` 生成密钥，
并替换 `src-tauri/tauri.conf.json` 中的 `pubkey` 和 `endpoints`。之后运行 `node scripts/make-latest-json.mjs`
生成随每个版本一起上传的 `latest.json` 清单。

macOS 磁盘映像由 `.github/workflows/macos.yml` 中的 **macOS build** 工作流构建。

### 测试

```sh
npm test                            # 编辑器、工作区与界面的测试
cd src-tauri && cargo test          # 编码、搜索与文件的单元测试
node scripts/smoke-native.mjs       # Windows：对已构建应用的端到端测试
node scripts/bench-ui.mjs           # 已构建界面的耗时测量（先运行 npm run build）
```

冒烟测试会启动真实的可执行文件，依次验证文件读写、编码、搜索、替换、分屏、宏、Markdown 预览、热退出和会话恢复。
它会清空被测应用已保存的会话。如果不想影响已安装的 TextLite，请用另一个标识符构建
（`npx tauri build --no-bundle --config <文件>`，文件内容为 `{"identifier": "dev.textlite.editor.test"}`），
并把 `TEXTLITE_APP_ID` 设为相同的值。

`npm run dev` 会在浏览器中单独运行界面，并使用内存中的模拟文件系统，适合调试界面。

`npm run icons` 会重新生成 `src/ui/fileIcons.data.ts`；要包含哪些图标，由 `scripts/gen-file-icons.mjs`
开头的列表决定。

## 项目结构

```
src/                 界面（TypeScript，未使用框架）
  core/              后端桥接、命令、设置、状态文件、路径、模糊匹配、语言识别、EditorConfig、后退/前进历史
  ui/                基础组件：元素、菜单、对话框、选择器、虚拟列表、文件类型图标
  editor/            CodeMirror 配置、查找栏、缩略图、书签、符号、宏、Markdown 渲染、文本命令
  workspace/         打开的文档、窗格、会话、备份、项目文件
  views/             窗口：菜单栏、标签页、文件浏览器、搜索、编辑区、命令面板、设置、状态栏
  app/               所有命令、菜单、更新程序
  styles/            应用外观与配色主题（CSS 变量）
src-tauri/src/       Rust 后端
  main.rs            文件读写、原子化写入、状态存储、单实例、启动参数
  text.rs            编码检测、解码与编码
  search.rs          文件索引、在文件中查找、在文件中替换
```

`src/` 下的文件夹自下而上分层：模块只能引用本层及其下各层，由 `tests/architecture.test.ts` 检查。

## 路线图

尚未包含：

- 插件系统
- 语言服务器功能（转到定义、诊断信息）
- 打包好的 Linux 版本；macOS 上的应用内更新；经过代码签名和公证的安装包

已知取舍：TextLite 运行在系统 WebView 之上，内存占用（Windows 上为几百 MB）高于 Notepad++ 和
Sublime Text。

## 参与贡献

欢迎提交问题报告和 Pull Request。较大的改动请先开一个
[issue](https://github.com/amemiya02/TextLite/issues) 讨论；提交前请运行 `npx tsc --noEmit`、
`npm test`、`cargo clippy` 和 `cargo test`。

## 致谢

TextLite 的实现离不开 [Tauri](https://tauri.app)、[CodeMirror](https://codemirror.net)，负责编码处理的
[encoding_rs](https://github.com/hsivonen/encoding_rs) 与
[chardetng](https://github.com/hsivonen/chardetng)，以及负责搜索的
[ignore](https://github.com/BurntSushi/ripgrep/tree/master/crates/ignore) 和
[regex](https://github.com/rust-lang/regex)。文件类型图标来自
[Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme)（MIT 许可），详见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 许可证

TextLite 基于 [MIT 许可证](LICENSE) 发布。
