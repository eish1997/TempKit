# 安装与自动更新

项目从0.1.0起提供 Windows x64 当前用户安装包（首发名称QuickGen），0.1.1起显示名称为TempKit。用户运行安装包一次，以后从桌面/开始菜单入口启动。原免安装 exe 可以保留，但它不会自动变成安装版。数据仍在原 `com.quickgen.desktop` 目录，首次安装不迁移或删除原数据。已有0.1.0安装升级时沿用原QuickGen安装文件夹，并将本程序的快捷方式和应用列表名称改为TempKit；新安装默认使用TempKit文件夹。

## 使用

设置 → 版本与更新。默认启动约30秒后检查，长时间运行每6小时复查；发现新版本后台下载并验签。下载完成后主面板提示“新版本已下载”，设置页提供“重启更新”。点击后先保存便签、画板、工具和任务状态，导出恢复副本、保留旧exe，再交由官方安装器升级并重启。临时画笔按既有语义在退出时清空，有笔迹时页面明确提醒。

可关闭“后台检查并下载更新”；手动检查仍可用。检查/下载失败可以重试，已完成的缓存重新启动后会重新核对签名。保存失败留在当前应用；安装程序无法启动时恢复任务调度并保留重试。安装程序启动后若被系统/磁盘问题阻止完成，需要使用保留的安装包和恢复副本人工恢复，当前不承诺自动回滚操作系统安装失败。

隔离测试实例与便携exe不会连接正式更新源。工具页中的 Arke 更新仍由上游负责。

## 发布者流程

唯一执行台账：[自动更新计划](auto-update-plan.md)。权威接口：[Tauri Updater](https://v2.tauri.app/plugin/updater/)、[Windows installer](https://v2.tauri.app/distribute/windows-installer/)。

1. 同步 `desktop/package.json`、锁文件根版本、`desktop/src-tauri/Cargo.toml`、Cargo.lock根包版本与 `tauri.conf.json` 的稳定版本。构建使用独立 `CARGO_TARGET_DIR`，先冻结源码哈希。
2. 首次签名私钥已存本机 `%LOCALAPPDATA%\QuickGenReleaseKeys\quickgen-updater.key`，目录仅当前用户/SYSTEM可读写。私钥由发布负责人安全备份，不上传仓库、Release、日志或聊天。公钥固定在配置；不可随版本随意换钥，现有安装依赖该公钥验证后续包。
3. PowerShell 中设置签名私钥的**文件路径**及密码环境变量，再执行 `desktop/scripts/desktop.cmd build:installer`。当前本机密钥无额外口令，依赖目录ACL。不得输出私钥内容。首发没有购买Windows Authenticode证书，更新器签名不等于系统发布者证书。
4. 校验默认特性、NSIS仅含正式主程序、版本与源清单；使用 `QUICKGEN_SIGNED_INSTALLER` 指向安装包运行 `desktop/scripts/desktop.cmd test -- --bin quickgen-desktop updates::tests -- --include-ignored`，实际调用官方更新器验证正确包及损坏/重标版本拒绝。
5. 用 `desktop/scripts/prepare-update-release.ps1 -Installer <exe> -ExecutablePath <构建exe> -SourceManifest <冻结清单> -OutputDirectory <新目录>` 生成exe、sig、latest.json、SHA256SUMS、release-identity和说明。脚本记录构建版UNK与安装版NSS标记对应的不同SHA（Tauri打包后还原构建exe）；不得直接用松散exe的SHA要求安装exe相等。该脚本准备文件，不发布；密码学验签必须先完成第4步。
6. 在明确授权后，提交/推送与安装包一致的源代码，创建相同版本tag和GitHub稳定Release，上传exe、sig、latest.json及说明。更新地址为 `https://github.com/eish1997/TempKit/releases/latest/download/latest.json`；该仓库的最新稳定Release必须包含正确清单，不能让无清单的其他Release占据latest。
7. 下载公开发布文件重新比对SHA/签名，真实旧安装版完成“后台下载→用户点击→保存→安装→重启”，并核对便签、图片、插件与未知受理任务未重发。首次线上验收没通过前保持待验收，不将本地假源/单测当作真实升级通过。

建议环境变量示例（不输出值）：

```powershell
$env:CARGO_TARGET_DIR = Join-Path $PWD 'desktop/src-tauri/target/update-release'
$env:TAURI_SIGNING_PRIVATE_KEY = Join-Path $env:LOCALAPPDATA 'QuickGenReleaseKeys/quickgen-updater.key'
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
& desktop/scripts/desktop.cmd build:installer
```

## 恢复边界

自动更新前的宿主备份保存在数据目录 `update-cache/previous-*.exe`；完整恢复副本沿用设置“存储与恢复”的现有恢复目录。当前首次从便携版切换的完整数据备份和旧exe路径写入计划与 `installation-result.json`。先正常退出，再按[恢复说明](recovery.md)恢复副本；涉及不兼容数据格式时，必须同时恢复匹配的数据，不能直接用旧exe覆盖新安装目录。正式安装包禁止降级。

默认安装包不携带开发探针。历史探针入口脚本已显式启用 `developer-probes`；正常 `build:installer` 不启用该特性。`desktop-diagnostics` 也不得用于正式交付。
