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


## 名称整理检查点 2026-11-30（进行中）
- 用户要求将旧显示名改为TempKit，已建插件仓库eish1997/TempKit-Tools。只读核对该仓库public/admin且当前空仓库；登记用于后续官方插件在线目录，不把本次名称修正扩大成在线插件库实现。
- 使用0.1.1独立候选以区别已发布0.1.0，当前未授权替换线上Release，旧包保留。改应用/主窗/设置/托盘/画笔宿主标题、错误说明、导出副本文件名前缀和安装包产品名。旧数据identifier、凭据DPAPI entropy、收据加密绑定、旧包批准哈希、内部Rust包/exe标识不变。
- 已批准画笔包的HTML历史标题不重写包内容；实际原生画笔窗标题由宿主统一TempKit。文档历史记录保留，当前入口与AGENTS说明新名及仓库。
- NSIS兼容hook识别已发布QuickGen 0.1.0，复用旧安装目录，以TempKit写安装显示记录；只有核对快捷方式目标指向本程序才更名。新装默认TempKit目录。改名不卸载/迁移用户数据，不放宽未知旧版本/旧包校验。
- 当前源码改动未提交/推送，design用户草稿保留。接下来构建、验签、隔离窗口和导出兼容回归，完整备份后正常升级重启并核对安装记录/快捷方式/数据。

## 最新检查点 2026-11-30：TempKit 名称整理已交付本机
- 已安装TempKit 0.1.1并正常重启，主窗口标题/应用列表名称为TempKit；旧日常PID25784正常退出0，新PID20400。沿用`C:/Users/ZYF/AppData/Local/QuickGen/quickgen-desktop.exe`以保持数据/启动兼容，内部路径不是遗漏的显示名。安装exe SHA256：`7EB99D65762BF8A0626A92003C607DC78F9122BC4B0A9221A12C7E0280967036`。
- 最终独立物料：`desktop/dist/auto-update/tempkit-v0.1.1-delivery/TempKit_0.1.1_x64-setup.exe`，安装包SHA256 `26D2E3EDE1D2DD3556EF8A01B32CB904A5777A6D76869C3CE49852A22BE1B817`。同目录包含签名、未发布的latest.json及release-identity.json；构建exe SHA256 `82001E1DB4BEC3CC751D0E9DA8FAA944DFF81CD541DD42C9A09AF87256760A9C`，官方NSIS标记差异仍单独固定。`source-tempkit-brand-delivery.json`253项输入构建后核对一致，`build-tempkit-brand-delivery.log`成功。
- 安装兼容检查补齐了旧注册表InstallLocation的成对引号处理，并在改变INSTDIR后同步OUTDIR（官方模板先设置复制目录再调用hook）。实际安装退出0，确认TempKit新登记存在、QuickGen旧登记移除、已有本程序快捷方式改名且目标正确。没有卸载数据/改变凭据或旧插件包哈希。
- 备份`desktop/evidence/auto-update/rebranded-e16c1bd1c00c427e98b842ec5e36e352/`保留旧exe/卸载器/桌面快捷方式；其下`production-before-migration-f3c14490bffa4208a7860e779818e59c`完整备份548个文件。安装后全部原数据哈希不变，重启后config仍一致，只有一个日常实例。证据`installation-result.json`及`post-start-verification.json`。旧0.1.0发布包和前轮候选均保留；如需恢复，先正常退出并再次备份，用受控卸载保留数据后重装保留的0.1.0包，不运行/覆盖正在使用的exe。
- 自动验证：`ui-tempkit.log`9项通过；`host-tempkit.log`库123项、宿主59项及contracts/decode集成通过，新增导出副本测试确认新旧前缀均受安全清理规则保护。全量含忽略测试的首次运行因未设置显式CLI夹具路径失败，原日志保留；补齐`QUICKGEN_COST_RULE_TEST_EXE`后`host-tempkit-cost-fixture.log`目标回归通过。未访问真实模型。
- 最终安装包由官方更新器验签，篡改、截断、版本重标和错误签名拒绝：`signature-tempkit-delivery-v2.log`3项通过。保留首次参数分隔符错误的`signature-tempkit-delivery.log`和签名环境变量错误的`build-tempkit-brand-final.log`；两者是执行夹具错误，已纠正，不冒称原日志成功。
- 实际已安装exe的隔离Windows窗口证据`native-1d18917924fd4dd69c9a318b45010ad5`：截图已复核显示TempKit 0.1.1，偏好保存/过期写拒绝/真实隔离写失败/注入退出IPC失败恢复/最后正常退出0通过；身份见同名.identity.json。physicalInputTest=false，不代表用户物理输入、画板拖放或完整线上自动升级验收。
- 主仓库及插件仓库名称已登记到AGENTS与当前文档。插件仓库`https://github.com/eish1997/TempKit-Tools`已确认存在，在线目录/下载/更新属于后续范围，当前未实现。
- 本次源码未提交推送，个人design改动保持；0.1.1未公开发布，线上0.1.0和标签未覆盖。下一步如用户要求发布，应先核对本候选与源码身份再发布独立0.1.1；完整公网下载→点击重启更新链、真实安装故障恢复和物理操作仍待验收。

## 接续指针 2026-11-30：在线工具库交付到本机0.1.2
后续用户已授权实现在线插件并公开插件仓库首批包，唯一执行记录在[工具插件计划末尾](tool-plugins-plan.md)。本机现为0.1.2/PID26896，安装exe SHA `68CE87CA4050CDD4A851ADA1658C531485AD5CCD3194960B0ADED539B3E97F83`；备份548个原数据文件后正常安装重启，配置不变。插件仓库catalog-1已公开，主程序仓库不提交推送/不发布0.1.2。前述0.1.1是保留的历史包；主程序真实官方自动更新端到端仍待验收，不能用插件更新或本次受控安装替代。

## 2026-11-30：用户授权推送并发布0.1.2
- 用户明确要求“推送并发布”，本次授权包含前序TempKit改名与在线工具库桌面源码提交、main推送、v0.1.2标签及正式Release；不提交design个人草稿。
- 发布前复核远端main与本地HEAD均为1e2e34c，无v0.1.2标签或同名Release。254项源码输入与最终构建清单一致；沿用已验证的EE589EE329CA5安装包，不重新构建或改变本机已运行版本。
- 独立发布物目录`desktop/dist/auto-update/v0.1.2-release`，包含正式安装包、sig、latest.json、SHA256SUMS.txt及release-identity.json。先上传草稿核对完整性再公开设为latest，之后无认证下载核对实际字节与签名。
- 已通过的安装/插件下载/隔离窗口证据沿前序记录；本次公开Release不自动把完整主程序跨版本自动更新或物理操作改为通过。0.1.0旧Release、原程序和备份保留。

### 0.1.2 已推送并公开发布（2026-11-30）
- 产品源码提交`d431ae2a1b5159524d0d0513fa718c76c7a48e3d`，48个产品/测试/文档文件；main与注释标签v0.1.2已原子推送。仅design个人草稿和预览图保留未提交。发布资产的sourceCommit固定此提交，后续发布记录提交不改变标签或安装包。
- 正式Release：https://github.com/eish1997/TempKit/releases/tag/v0.1.2 ，publishedAt=2026-11-30T07:15:54Z（北京时间15:15），isDraft=false，已设为latest。先上传5项草稿资产并逐个核对GitHub服务器digest与大小，再公开。发布结束恢复原GitHub活动账户。
- 无认证下载最新latest.json、安装包、sig、SHA256SUMS.txt、release-identity.json，5项均与本地正式物料完全相等；latest.version=0.1.2，地址指向正式TempKit安装包，feed签名与独立sig相同。证据`desktop/evidence/auto-update/public-0.1.2/verification.json`及`desktop/dist/auto-update/v0.1.2-release/published.json`。
- 安装包5,369,307字节（约5.12MiB），SHA256 `EE589EE329CA54D0F485B42C6F9CFAE3D759D5EEB7D1FB6707DBE58EBC94B6A4`。公网包再次通过官方updater.verify实际签名、篡改/截断/版本重标拒绝测试，日志`public-signature-0.1.2.log`退出0。
- 本机已经运行相同0.1.2安装身份68CE87CA4050，无需为了发布重复安装或重启。旧0.1.0Release、0.1.1包及本机备份均保留。完整主程序跨版本自动升级链/安装过程中故障恢复/物理操作仍待验收；公开发布与公网验签不替代这些验收。
