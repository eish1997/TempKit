# TempKit

TempKit 是一个贴在 Windows 桌面边缘的临时工作台。把参考图拖到画板上，随时取用；需要处理时，把图片拖到预设上，结果就会出现在原图旁边。

**[下载 Windows x64 安装包](https://github.com/eish1997/TempKit/releases/latest)** · [浏览官方插件](https://github.com/eish1997/TempKit-Tools) · [反馈问题](https://github.com/eish1997/TempKit/issues)

## 第一次使用

1. 在发布页下载名称以 `x64-setup.exe` 结尾的安装包，安装并打开 TempKit。
2. 展开桌面边缘的面板，把一张图片拖进去。你可以继续放入其他参考图，在画板上移动它们，再把需要的图片拖回工作软件。
3. 需要批注、记事或收藏位置时，打开 **资产库**，选择工具并点击 **检查更新**，点击相应工具的 **下载安装**。若显示 **启用**，再点一次即可。

## 工作台能做什么

| 想做的事 | 在 TempKit 里的操作 |
| --- | --- |
| 比较几张参考图 | 把图片拖到同一画板，调整位置与大小，并排查看。 |
| 重复同一种图片处理 | 配置模型服务和预设后，把图片拖到预设上。每张结果放在对应原图旁，可以继续处理或拖出。 |
| 开会时临时标注或记一句话 | 从主面板打开画笔或便签。两款工具都可以按需安装。 |
| 稍后回到一处原文 | 安装桌面收藏，在原文处收藏，再从列表召回。从主面板左键点击图钉取点，右键展开已有收藏。 |

## 从源码运行

Windows 开发环境需要 Node.js、Rust 的 MSVC 工具链、Visual Studio C++ 构建工具和 WebView2。插件通过 Git 子模块固定版本，首次检出时一并下载。

```powershell
git clone --recurse-submodules https://github.com/eish1997/TempKit.git
cd TempKit/desktop
npm.cmd ci
npm.cmd run dev
```

已有检出可在仓库根目录运行 `git submodule update --init --recursive`。在已配置 MSVC 和 Rust 的终端中，进入 `desktop` 运行 `npm.cmd run build` 构建桌面程序。

主面板、窗口行为、数据保存和插件安装属于本仓库。修改插件本身，请从官方工具仓库开始。[架构说明](docs/quickgen/architecture.md) · [项目文档](docs/quickgen/README.md) · [协作约定](AGENTS.md) · [MIT 许可证](LICENSE)
