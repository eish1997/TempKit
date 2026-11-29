# QuickGen 安装版与自动更新执行计划

日期：2026-11-29。唯一台账；使用 agent-dev-loop 连续执行。

## 已确认范围
用户选择：改为安装版，使用 Tauri 官方更新器；后台检查并下载，下载完成提示，由用户点击后正常保存、重启更新。继续使用 com.quickgen.desktop 原数据目录及官方工具包。现有便携程序/旧包和用户数据保留。更新本体，不接管 Arke 上游更新，不做在线插件市场。未授权发布公开 Release、上传签名私钥或自动推送。

当前日常392F0B7988A4/PID32600；前序线宽与图片裁切修复、design改动未提交，不覆盖。Cargo/Tauri当前版本均0.1.0，bundle.active=false，无自动更新依赖或CI。首个安装版拟0.2.0，源版本/安装包/更新索引必须一致。官方依据：https://v2.tauri.app/plugin/updater/ 与 https://v2.tauri.app/distribute/windows-installer/ 。

## 行为与约束
- 安装到当前用户范围，保持原identifier和数据目录，不在安装时清空内容、不自动设置开机启动。NSIS官方安装/更新，更新包强制签名；私钥不进仓库、日志或安装包。
- 宿主管理检查、下载、进度、已校验包和安装状态。界面仅呈现；重复检查/点击合并，迟到响应不能覆盖新状态。检查失败不阻塞主流程，设置中有状态/重试。
- 启动延后检查，长运行有节制复查；隔离实例默认不连生产更新源。用户可关闭后台检查/下载，手动检查仍可用。
- 提示新版本与更新说明；点击“重启更新”必须先完成画板/便签/插件和任务退出保存屏障。保存失败留在原程序，不能直接使用官方安装器自动退出绕过屏障。
- 临时画笔仍按现有退出语义清空，重启按钮旁按实际是否存在笔迹提醒；不能许诺保存临时笔迹。运行中的任务按已有image_shutdown语义处理，不因更新重发未知模型请求。
- 新包必须兼容已有安装插件目录；版本更新不擅自启停/安装插件。为回退保留旧安装包和更新前数据；涉及不兼容数据迁移时不可自动降级旧exe读取新格式。
- GitHub Releases静态latest.json作为首选更新源，网络失败明确可重试；开发测试与正式发布密钥/源隔离。首次真实发布与线上完整升级链必须单独标记，不能拿假服务测试冒充。

## 台账
| ID | 完整可观察结果 | 边界/入口 | 验证 | 状态 |
|---|---|---|---|---|
| U0 | 确定安装版/体验、恢复版本现场 | 本计划、Cargo、tauri配置 | 源码/权威文档核对 | done |
| U1 | 安装包与签名发布物可以独立生成 | NSIS、版本、构建/签名脚本 | 包身份、公钥、无密钥泄露、安装数据目录 | done |
| U2 | 后台检查下载及设置状态/重试贯通 | 宿主updates模块、统一设置页 | 签名、重复/迟到、偏好/写入失败已验；真实线上下载随U5 | implemented / 线上待验 |
| U3 | 点击重启走完整保存屏障才安装 | board_quit_saved、插件/任务退出 | 保存失败恢复/截断包/笔迹提示已验；真实升级及安装失败恢复随U5 | implemented / 端到端待验 |
| U4 | 发布流程和本机安装版交付 | 发布索引、备份、独立产物 | 默认构建、真实窗口、安装/启动身份、546文件及配置保留 | done |
| U5 | 已签名线上更新链验收 | 用户已授权并发布0.1.0正式Release | 公网资产/SHA已验；后续跨版本升级/失败恢复待验 | published / 完整升级待验 |

## 初始检查点（历史）
首次确认用户决策时尚未修改实现；当前现场以下文末尾最新检查点为准。

## 检查点 2026-11-30：U1—U3 实现与第一轮验证
- 已接入 Tauri updater 2.14.1，首版0.2.0/currentUser NSIS；强制签名版本绑定、禁止安装器降级。独立target/auto-update输出，不覆盖在用392F程序。
- 宿主后台延迟30秒检查/6小时复查，下载签名验证，缓存重启后再次核对，设置页显示状态、重试和明确重启；隔离或便携实例不连接正式更新源。偏好写入保留其余配置并校验旧值。
- 重启先走原画板/工具/便签/任务屏障，再导出恢复副本并备份旧exe。保存失败解除更新等待；安装启动失败恢复任务调度；临时笔迹按原退出语义提示清空。不存在静默安装。
- 第一轮安装包8.96MiB已构建，非最终交付：实际NSIS模板确认uninstall.exe位置。签名私钥保留在本机受限QuickGenReleaseKeys目录，不在仓库/日志/包内；仅公钥进配置。
- 已修复复核发现的保存失败状态未回传、缓存ready提前发出、备份失败残片重试、偏好读取失败误开启后台检查。保留host-tests-v2.log参数错误与ui-tests-v2.log沙箱EPERM；正确参数/权限后host-tests-v3.log三项通过（真实安装包的官方签名验证、截断/篡改/版本重标记拒绝、备份重试），ui-tests-v3.log九项通过（含迟到/重复/保存失败重试）。
- 最终源码冻结source-final.json（252项），正在build-installer-final.log/host-regression.log；尚未做最终原生验证和安装切换，日常仍392F。线上Release未发布，不得宣称自动升级已实测。
- 下一步：等待现有构建句柄，核验源码与最终签名；独立原生窗口设置/偏好/正常保存退出；准备发布物与正常退出完整备份后切换安装版。线上升级链待发布授权。


## 最新检查点 2026-11-30：本机安装版交付，线上发布待授权

- 0.2.0已安装并启动，PID5968，路径`C:/Users/ZYF/AppData/Local/QuickGen/quickgen-desktop.exe`。实际安装exe SHA256：`D64C91953BBA598A51FB2BC1C0A6596266C111BA24E396C3003F03D6D413BD4B`。
- 独立发布目录：`desktop/dist/auto-update/v0.2.0-release/`；安装包`QuickGen_0.2.0_x64-setup.exe`，5,326,957字节（5.08MiB），SHA256：`C3F510EBDD7B2B0B10A9966FBC2F83AFBEFD3FFA3E0DF523F902EFDBE94D721B`。含sig、latest.json、发布说明、SHA清单、完整sourceHashes/安装身份。尚未发布或推送。
- 构建目录exe SHA256：`C269A086EAB7ECE4BDD390C359A3883D418E1874685F0A22D1A2B62670BE08C5`。首次安装核对因两者不同停止启动，保留`installation-result.json`失败记录。逐字节核对只有`__TAURI_BUNDLE_TYPE_VAR_UNK`→`__TAURI_BUNDLE_TYPE_VAR_NSS`这3字节；官方bundler会先标记NSIS，再还原松散exe。原始失败不是放宽哈希门槛：生成官方标记预期后全文件相等，发布工具已固定两个SHA。依据：https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle.rs ，本机tauri-utils 2.10.2/platform.rs也确认标记。
- 最终构建`build-installer-delivery.log`退出0，默认特性；NSIS无开发探针，只含主exe/卸载器。原开发探针改为显式developer-probes特性，历史入口脚本已适配。源码`source-delivery.json`252项最终核验一致。`git diff --check`通过（仅已有CRLF警告）。
- `host-regression.log`：Rust保存/资源/任务/插件/恢复回归通过（库121通过、宿主58通过，其余集成通过；原忽略项未冒称通过）。`signature-delivery.log`3项通过，真实最终安装包由官方updater.verify验证；损坏、截断、重标版本与坏签名被拒绝。`ui-tests-v3.log`9项通过，包含重复点击、迟到、失败重试、明确点击安装与临时笔迹提醒。
- 实际安装exe的隔离原生证据：`native-fc8c7aff08e544e780e09587f98ef109`（页面/权限/偏好/截图/正常退出）；`native-4f2d2216e8894756bb1f3cfa9c0ae23b`补验真实config.tmp写入失败不改配置，以及注入退出IPC错误后回传更新失败并解除界面禁用，最后正常重试退出0。全部physicalInputTest=false，不能称用户物理桌面验收。故障夹具首次对只读Tauri invoke覆盖无效导致实际正常退出/响应超时，失败保留`native-f6413632c092488bb660f47a19b9da40`，改用确认有效的fetch响应注入后通过。
- 首次切换时旧日常实例已自行退出，未强杀。完整备份：`desktop/evidence/auto-update/installed-f2a39e99f4a64810b20da6d12713c5b3/`，旧392F exe保留；其下`production-before-migration-93dc1c7787094f8f905db15ff544137a`包含546个已验哈希文件。安装前后546文件相等，启动后config相等，主窗口已观察。成功证据`installed-start-result.json`，原失败证据不覆盖。旧`target/release/quickgen-desktop.exe`仍是392F，日常应从新安装入口启动；没有迁移数据库或改凭据。
- 用户说明及发布/恢复步骤：[安装与自动更新](auto-update.md)。发布私钥不在仓库或发布物；只有公钥。
- 尚未完成：正式Release发布与公网下载/完整旧安装版→新版升级链；真实安装过程中失败/回退和物理操作验收。首次安装成功不等于自动升级链通过；隔离故障注入不等于真实用户数据故障。系统发布者Authenticode未配置，更新器签名已配置。
- 发布权限现场：仓库public，GitHub连接器报告admin/push，但无Release上传工具；本机gh当前viewerPermission=READ。未修改认证或尝试发布。后续需先获得用户对提交推送/正式Release发布的授权，再核对可用发布通道；不可把当前权限摘要当成已发布。
- 下一步：用户确认发布后，提交与此候选一致的桌面源码（保留design个人草稿），tag/Release v0.2.0上传正式物料并验证公网文件。首版与后续更新版本必须各有可核对安装包，完成真实升级链后才能关闭U2/U3/U5。不要为验收伪造已发布/换签名公钥/重置真实配置。


## 检查点 2026-11-30：用户授权改号为0.1.0后发布
- 用户明确正式首发版本0.1.0，并要求改号后发布；本次提交推送与正式Release发布已获授权，不再重复询问。0.2.0是未发布的本机测试版，原包/备份保留。
- 同步应用/宿主/包管理版本与锁文件，签名测试基准改为0.0.0、原生断言从package.json读取版本。沿用原签名公钥及私钥，不换钥。
- 官方更新器不能将本机0.2.0自动降为0.1.0；先验证正式包，再正常保存退出、备份，使用已核对的官方卸载器/S /UPDATE（明确保留数据/快捷键启动项）移除测试安装程序，安装0.1.0。不会更改数据库schema或清理用户素材。
- 发布通道核对：gh里已有eish1997仓库所有者账户，只是当前active为另一账户。发布时使用已有所有者认证，完成后恢复原active账户；不输出令牌、不请求新凭据。GitHub连接器无Release上传能力，发布使用gh。
- 下一步：独立构建0.1.0、验签/原生窗口、切换本机、提交已验证desktop/docs改动（design个人草稿保持），发布tag和完整Release资产，复核公开latest.json及安装包SHA。


### 0.1.0 发布前检查点
- `build-0.1.0.log`构建成功；`source-0.1.0.json`252项源输入一致；`signature-0.1.0.log`实际包的3项签名/篡改回归通过；`ui-0.1.0.log`9项通过；`native-8637479498b1403b8400fbb5e3172681`版本/设置/偏好/磁盘写失败/注入退出失败恢复及正常退出通过（物理操作false）。
- 正式物料`desktop/dist/auto-update/v0.1.0-release/`：安装包SHA256 `17343C888FCAC0060875435298BABD56879EAB30920912F6AE8A2AAD14D89391`；构建exe `F95499CF8741AD65DA158A6D6BF2C30C62235A1463B6BE8B30CD816F3A7E7ED2`；安装exe `7301F5D176A23B500EE13EB7BEBC9091EFB2971D81BFE2F2F31DAFFF8E76E254`。
- 本机0.2.0/PID5968正常退出0；官方卸载器/S /UPDATE与0.1.0安装器均退出0，未删用户数据。备份`desktop/evidence/auto-update/rebased-c65cad33af3f465dbee5bcab098e01a4/production-before-migration-f0195f9b60b74fe282822e531f100f4e`包含547个逐文件核验副本；安装后所有原文件相等。旧测试exe和卸载器保留于同级备份目录。当前0.1.0/PID25784主窗口已观察，详见rebase-0.1.0.log。
- 当前准备提交与签名候选一致的源码，保留design草稿；gh所有者认证ADMIN、无既有Release/标签，远端main与本地原HEAD同步。先草稿上传完整资产再公开，公开后验证latest.json和公网安装包SHA。
- 仍不宣称后续0.1.0→更高版本完整升级通过；本次从未发布测试版重装不是自动升级验收。


## 最新交付检查点：0.1.0 已公开发布（2026-11-30）
- 正式Release：https://github.com/eish1997/TempKit/releases/tag/v0.1.0 。源码提交与v0.1.0标签固定`6464f8e7ceff32409da26a346269467a1d1cc5c7`，main已推送；36个desktop/docs文件包含签名更新、连续笔宽与图片残影修复及回归。个人design草稿和预览图仍未提交。
- 发布先创建草稿并核对5个资产齐全，再公开并设为latest。资产为安装exe、sig、latest.json、SHA256SUMS.txt、release-identity.json。`published-0.1.0.json`记录publishedAt=2026-11-29T17:12:15Z（北京时间11月30日01:12），不是未公开草稿。发布使用既有eish1997账户，已恢复原活动账户fang1776358081-arch。
- 公网无需认证下载`releases/latest/download/latest.json`确认version=0.1.0，目标是v0.1.0正式exe，重新下载5,326,942字节安装包的SHA仍为`17343C888FCAC0060875435298BABD56879EAB30920912F6AE8A2AAD14D89391`，独立sig与feed签名相等。证据`desktop/evidence/auto-update/public-0.1.0/verification.json`；公网字节再由官方updater.verify验证，结果记录`public-signature-0.1.0.log`。
- 本机正式安装版0.1.0/7301F5D176A2，PID25784，旧包和547文件备份保持。此轮切换明确是未发布测试版重装，不当作自动升级成功。
- 本次“改为0.1.0再发布”已完成。后续仍需在真实更高版本出现时验收后台下载→用户确认→保存→安装→自动重启、安装过程中失败恢复，以及物理操作；不为测试发布伪造版本或擅自再升版本号。
