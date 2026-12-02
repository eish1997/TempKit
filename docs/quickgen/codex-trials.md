# 用 Codex 试跑图片并保存预设

解压整个候选目录，保留 quickgen-desktop.exe 和 tempkit-mcp.exe 相邻。首次演练请使用空目录启动隔离画板。以下 PowerShell 命令应在解包目录执行。

```powershell
$boardData = Join-Path $env:LOCALAPPDATA 'TempKit-G5-IsolatedBoard'
$clientData = Join-Path $env:LOCALAPPDATA 'TempKit-G5-CodexClient'
./quickgen-desktop.exe --isolated-data $boardData
codex mcp add tempkit -- (Resolve-Path ./tempkit-mcp.exe).Path --client-state $clientData
```

注册命令修改当前用户的 Codex MCP 配置。先记录已有同名注册的路径和参数。使用支持 stdio 与图像工具响应的 Codex 客户端，在新对话中让 Codex 读取所选图。配套适配器会自动发现本机画板。只有一个画板有选图时直接读取；有多个候选时，通过聊天中的预览选择。也可以点画板工具栏「用 Codex 处理选图」，把选图指令粘贴到聊天并补充处理要求。每个独立客户端使用自己的专用目录，重查之前的任务须沿用原目录。

在画板选中一张图片后，可以说「请看我选中的图，描述左下角」。多选会得到有序清单，指定其中一项即可查看。素材引用有效期五分钟。超过 1 MiB 的图片返回带原始尺寸及预览尺寸的缩图。原图由 TempKit 保存。

试跑前在「模型连接」完成连接验证。告诉 Codex 用哪条连接、哪个模型、哪张图和什么提示词。有多个同名模型时指定连接。一次明确的新试跑使用一个新操作号；保留每轮的操作号，以便说「用第二轮的指令换这张图」或「把第一轮存为平铺纹理」。Codex 可以查询原任务并查看结果，画板把结果放到原图旁。

存卡时选择成功的操作号并命名。卡片保存该次任务的连接、能力版本、提示词和生效参数。关闭 Codex 后，拖入卡片的新图成为本次输入。主面板卡片右键的模型设置可调整未来执行。操作回执丢失时，重连后用原操作号查状态。结果待保存时沿用画板上的保存重试。受理未知时先核对账单。

取消注册前保存原配置，执行 `codex mcp remove tempkit`。需要回退时，先通过托盘正常退出 TempKit，保留新候选和客户端专用目录，恢复之前的客户端注册及与旧构建配套的数据备份。独立演练目录可以保留供复核。
Seedream 4.0 单图试跑使用已验证连接中的 doubao-seedream-4-0-250828 或 seedream-4-0-250828。指定 size 和提示词，省略 quality。TempKit 将画板原图作为参考图发送到该网关的 /v1/images/generations，限制输出一张；网关渠道须支持带参考图的 JSON 转发。
Gemini 3.1 Flash Image 的图生图走认证服务器的 /v1/chat/completions，消息中包含当前原图和提示词。该协议使用模型默认图像尺寸，省略 size、quality 与 response_format；仅取回文档约定的单张图片。

连接后可用 put_board_image 将已有 PNG、JPEG 或 WebP 内容送入画板（最多 20 MiB）。提供完整图片 data URI。放图只收纳，不触发生图。

调用费用按所选网关计费。TempKit 不预留本地额度。此前明确在受理前被拒的试跑重新发起时使用新操作号；受理不明时查询原操作号。
