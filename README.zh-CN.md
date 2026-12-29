# video2skill

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-sldgtr-video2skill-40ffb814/badge.svg)](https://www.tensorblock.co/mcp/servers/github-sldgtr-video2skill-40ffb814)

[![CI](https://github.com/sldgtr/video2skill/actions/workflows/ci.yml/badge.svg)](https://github.com/sldgtr/video2skill/actions/workflows/ci.yml)

[English](./README.md)

**[在线试用](https://sldgtr.github.io/video2skill/)** · 粘贴文章、VTT 或 SRT 字幕，查看精简内容、检查风险提示并下载 SKILL.md。文本只在浏览器本地处理，无需登录或安装。

**[下载 v1.6.0](https://github.com/sldgtr/video2skill/releases/download/v1.6.0/video2skill-1.6.0.zip)** · 解压后用 Node.js 20+ 执行 `node bin/video2skill.mjs studio --open`。

![本机工作台从无声录屏中读取选项和数值](./assets/studio-result.png)

[这段 12 秒实录](https://github.com/sldgtr/video2skill/releases/download/v1.1.0/silent-studio.mp4)没有音轨和字幕。用本地 Qwen3-VL 2B 读取[第 6.18 秒的画面](./assets/silent-input.png)，能读出录屏里的 `Focused` 和 `450`。单张截图不能证明点击顺序，操作步骤还得对照原视频核实。[复测步骤](docs/silent-demo.md)

把教程文章、字幕或视频整理成可复用的工作流，附原文行号或时间戳。基础提取离线可用。需要时可以加上本地 OCR 与画面测量、本地转写和模型推理。1.4 版本新增了不依赖视觉模型的本地读图，以及经用户同意后向当前助手分享图片的能力。

[原始字幕](examples/demo-tutorial.vtt) → [生成的手册](examples/demo-skill/SKILL.md) · [结构化步骤](examples/demo-skill/recipe.json)

## 从源码试用（Node.js 20 以上，无需安装依赖）

~~~sh
git clone --depth 1 https://github.com/sldgtr/video2skill.git
cd video2skill
node bin/video2skill.mjs --demo --out ./demo-skill
~~~


打开 `demo-skill/SKILL.md` 和 `demo-skill/recipe.json`。示例讲的是提交代码前如何检查 Node 模块，以下几行直接取自生成的手册。

```md
3. ` node --check index.mjs ` (3s)
4. ` Fix any syntax errors before continuing. ` (6s)
5. ` Run the tests ` (8s)
6. ` node --test ` (8s)
```

示例完全离线。每次请用新目录，已有文件不会被覆盖。

## 用当前源码学一遍教程

在解压后的 v1.6.0 目录或源码仓库中运行以下命令。前两条从本地文章生成技能并校验，第三条在临时目录核对文件复制结果。

~~~sh
node bin/video2skill.mjs learn examples/workflow-article.md --mode host --out first-lesson
node bin/video2skill.mjs verify first-lesson
node bin/video2skill.mjs learn examples/practice/pass.md --mode host --practice --out copy-check
~~~

`--mode host` 只准备文本。`--mode fast` 用 FFmpeg 抽帧并记录本地 OCR 与近似画面测量，不运行视觉大模型。`--mode local` 会额外用已安装的本地模型复核。命令行在 fast 模式下只有显式传入 `--transcribe` 才加入本地语音。详细说明见[学习指南](docs/learn.md)、[抽帧与本地读数](docs/frames.md)、[按章节整理](docs/segments.md)和[受控验证](docs/practice.md)。受控验证只在临时目录检查支持的文件操作，不运行教程脚本。

离线检查授权规则可运行 `node bin/video2skill.mjs authorization-demo`。它只用内置内存假数据，不发送任何内容，输出 JSON 报告。

### 读取 X 和 Twitter 公开帖

已知是视频时，用带 `/video/1` 的链接或在 MCP 指定 `kind: "video"`，由 yt-dlp 读取视频。普通帖子链接需要允许 FxTwitter 解析，命令行给 `learn` 加 `--x-posts`，MCP 服务端设置 `VIDEO2SKILL_X_POSTS=1`，工作台在“文章网页”下勾选授权。

要在本机读取公开帖配图，配合 `fast`、`auto` 或 `local` 模式使用 `--gallery`。

~~~sh
node bin/video2skill.mjs learn 'https://x.com/USER/status/ID' --x-posts --gallery --mode fast --out x-review
~~~

MCP 还需服务端设置 `VIDEO2SKILL_ALLOW_VISION=1`，调用时传 `gallery: true` 或设置服务端 `VIDEO2SKILL_GALLERY=1`。图片要交给当前助手，需要用户同意、服务端 `VIDEO2SKILL_SHARE_IMAGES=1` 以及单次 `shareImages: true`，默认关闭。就绪的分享任务会返回 `imageAccess`，再用 `learn_images` 按图片页码读取真实 JPEG，图片分页独立于文本章节。用户明确要求时，可以用 `save_visual_skill` 把已取图片页对应的助手笔记保存为新技能包，不写入图片。详见[读取 X 公开帖](docs/learn.md#public-xtwitter-status-links)、[向当前助手分享图片](docs/learn.md#share-images-with-the-current-assistant)和[安全说明](./SECURITY.md)。本地测量只是估计，未读、跳过或读取失败的图片和视频不能当作看过。

[13 秒工作台实录](assets/source-practice.gif)用的是[漏建目录的教程](examples/practice/repair.md)。原版复制失败，修订版先补建目录，再核对两个文件，验证通过后可单独下载。

## 本机工作台

浏览视频时先选帧数，就能预览本地 OCR 与画面测量结果。X 图文帖需要分别勾选正文和配图授权。预览不会自动调用远端视觉模型。

克隆后在项目目录执行 **`npm run studio`** 或 `node bin/video2skill.mjs studio --open`。无需 npm install。点右上角“中文”切换，按 Ctrl+C 停止。自动打开模式在一小时无接口活动后退出。只在本机使用，不要分享终端中的私有链接。教程包含识别到的外发动作时，风险核对里会出现“模拟授权检查”。它只运行内置模拟场景，不发送内容，也不会批准教程。

1. **输入**。粘贴文章或字幕、选本机文件，也可以输入公开文章或视频网址。文章支持 Markdown、HTML、纯文本。动态网页或需要登录的内容请粘贴正文。代理网络可按需启用公共 DNS，域名会发给 Google。默认关闭。
2. **精简**。选择仅要点、均衡或完整。预算按文本字符估算，完整保留的风险段落可能超额。点击编号回看原文和画面。可直接下载，也可把精简内容交给现有智能体。
3. **本地模型**。打开模型设置，下载安装 Whisper Tiny、Base 或 Small 用于转写，需要 uv 或 Python 3.12。图文推理可选独立的 Qwen3-VL 2B（约 1.55 GB，需要 llama-server，Windows 会尝试使用 Ollama 自带版本）。也可用已运行的 Ollama、LM Studio、llama.cpp。
4. **自选服务**。语音和推理各有独立的模型、地址和密钥。可选择预设或填写兼容地址。密钥不会写入配置，换地址需重新输入。云语音会上传提取的音轨。分析时有图会先发一批采样图，再把画面读数与精简文本一起发给模型，纯文本只请求一次。远端服务可能收费，请先核对接收方和内容。
5. **导出和核验**。检查操作、前提、预期结果和不确定项，在风险核对里试生成并读回。导出保留原始步骤，分享前自行检查隐私。演练只验证文档生成与引用关系，不会运行教程命令。

~~~sh
node bin/video2skill.mjs examples/workflow-article.md --focus focused --format brief
node bin/video2skill.mjs models
node bin/video2skill.mjs models pull whisper:small
node bin/video2skill.mjs models pull managed:qwen3-vl-2b
node bin/video2skill.mjs lesson.mp4 --transcribe small --vision --frame-count 2 --provider managed --goal "用中文列出步骤和检查方法" --rehearse --out ./review
node bin/video2skill.mjs verify ./review
~~~

MCP 里给 `compile_transcript_to_skill` 传 `text`、`article: true`、`briefOnly: true` 即可精简后交给当前智能体，无需再配一个模型。网页文章用 `video_to_skill` 的 `source` 和 `article: true`。本机输入输出须在服务工作目录内。模型推理、语音与画面默认关闭，需服务端配置并在调用时选择。[配置说明](docs/workflow.md) · [本地转写](docs/speech.md) · [语音 API](docs/speech-api.md) · [本地视觉](docs/managed.md) · [验证范围](docs/verification.md)

## 命令跨了两条字幕怎么办

`node --check` 和下一条字幕中的相对 JS 文件名相隔不超过一秒时，会标出疑似断行。带空格的路径需要用成对引号包住。点击工作台中的步骤编号，可对照解码后的原始字幕和解析出的文件名，JSON 中对应 `continuation.path`。

部分命令如果引号、反引号未闭合，或末尾有未转义的续行反斜杠，即使停顿超过一秒也会提示。两条字幕分别保留，程序不会拼接或执行命令。[试用样例](examples/split-check.vtt) · [感谢 OBSIDIAN Studio 的建议](https://dev.to/obsidianstudio/comment/41kn6)

![离线命令行演示与实际生成的步骤](./assets/demo.gif)

## 换成自己的教程

```sh
node bin/video2skill.mjs "https://www.youtube.com/watch?v=VIDEO_ID" --skill-dir ./check-module
node bin/video2skill.mjs lesson.vtt --format json
node bin/video2skill.mjs lesson.srt --format json --out recipe.json
node bin/video2skill.mjs clip.mp4 --frames --out ./clip-skill
node bin/video2skill.mjs lesson.vtt --format agents-md > runbook.md
```

- **字幕**支持 WebVTT、SRT、YouTube JSON3 和 B 站 BCC，中英文保留原文。
- **本地视频**支持 MP4、MKV、MOV、WebM。`clip.mp4` 优先读取同目录的 `clip.vtt` 等同名字幕，再尝试带语言或字幕标记的 `clip.en.srt`、`clip.zh-Hans.forced.srt` 等文件。如果还有 `clip.en.mp4`，则 `clip.en.srt` 归它使用。缺少字幕时可选本地语音识别或语音接口。模型权重需另外下载。
- **视频链接**优先从 PATH 调用 yt-dlp，可用于 B 站、Vimeo 等站点。未安装时，YouTube 会自动尝试公开页面和字幕轨，总超时 15 秒。遇到登录或同意页可能失败。能读到元数据但没有字幕时，程序会给出警告。
- **关键帧**需要显式加 `--frames` 并安装 ffmpeg。支持的视频平台由 yt-dlp 下载，平台的纯 HTTP 回退会跳过抽帧。视频文件直链走内置下载器，上限 512 MiB。

默认输出到 `./video-skill`，建议目录名用小写英文和连字符，方便匹配技能名。json 和 agents-md 默认写到标准输出，可用 `--out` 指定文件。审阅后再将片段贴进 AGENTS.md 或 CLAUDE.md。

## 接入智能体

```sh
node bin/video2skill.mjs setup --agent codex
node bin/video2skill.mjs setup --agent codex --apply --skill
```

第一条只预览路径和启动命令。加 `--apply` 会先在原文件旁边备份，再写入配置。`--skill` 同时安装[引导技能](./skills/video2skill/SKILL.md)。`--agent all` 针对下表六个默认位置。JSON 配置需符合严格 JSON 语法，Codex 同名条目冲突时需手动核对。回退时按输出恢复备份，仅移除本次新增的文件或条目。

| 客户端 | 参数 | 用户配置 |
|---|---|---|
| Codex | `codex` | `~/.codex/config.toml` |
| Claude Code | `claude` | `~/.claude.json` |
| Cursor | `cursor` | `~/.cursor/mcp.json` |
| Gemini CLI | `gemini` | `~/.gemini/settings.json` |
| Windsurf | `windsurf` | `~/.codeium/windsurf/mcp_config.json` |
| OpenCode | `opencode` | `~/.config/opencode/opencode.json` |

Antigravity CLI 和 DeepSeek Harness 分别指定 `--agent antigravity` 和 `--agent dsh`。桌面端与命令行的配置差异、本地模型开关及回退方式见[客户端指南](docs/clients.md)。接入后可以直接说 **“学一下 tutorial.mp4，保留每一步的设置、时间和依据，先给我审核。”**

配置记录了 Node 和本仓库的绝对路径，请保留该目录。手动接入时，用 Node 启动 `bin/video2skill-mcp.mjs` 的绝对路径（stdio）。

| 工具 | 参数 | 结果 |
|---|---|---|
| `learn_tutorial` | `source`，可选 `goal`、`kind`、`outDir`、`mode`、`gallery`、`shareImages` | 返回带出处的草稿材料或任务票据。X 解析和配图需要服务端开关，图片分享需服务端启用并在本次调用中明确授权。 |
| `learn_result` | `ticket`，可选 `page`、`waitSeconds` | 在原会话中取回结果、下一章正文或分享任务的 `imageAccess`。 |
| `learn_images` | `ticket`、`page` | 从就绪的分享任务取一页真实 JPEG 图片，每页最多 3 张、2 MiB。 |
| `save_visual_skill` | `ticket`、`outDir`、`items` | 仅在用户明确要求时，把助手对已取图片的解读和出处另存为新技能包。解读待复核，图片不落盘。 |
| `inspect_video_tutorial` | `source` | 只读预览标题、章节、工具和风险。远程 yt-dlp 预览仅检查元数据。 |
| `video_to_skill` | `source`、可选 `outDir` | 手册、结构化步骤和风险清单。写入范围限服务工作目录内。 |
| `compile_transcript_to_skill` | `text`、可选 `title` | 在内存中编译粘贴的笔记或带时间戳的字幕。 |
| `prepare_action` | `actionId` | 预览可信宿主登记的动作，返回 `requestId`、预览或拦截状态。未接执行器时直接拦截。 |
| `validate_action` | `requestId` | 复核当前账号、会话、绑定、目标、内容和权限。只返回快照，不提交。 |
| `consume_authorization` | `requestId` | 复核后通过可信适配器提交一次。可能产生外部操作，不能用于预览或重试结果不明的提交。 |

默认 MCP 服务会暴露这三个工具，但没有宿主提供的可信适配器时一律拦截。动作 ID 只能由宿主提供。`node bin/video2skill.mjs mcp --demo-actions` 只提供固定的模拟动作供审阅。

## 使用前先审阅

**外发前先停下。** 录屏里的群聊、收件人和接口地址只说明当时屏幕上显示了什么。识别到外发动作时，[目标确认规则](docs/destination-confirmation.md)会保留画面出处，要求操作者为本次操作提供并确认目标。新导出的技能包还会记录静态的 `runtimePolicy`。没有接入可信适配器就停下。模型不得用 `confirmed` 或其他标记自行批准。只有持有真实会话和原事件绑定的纯文本回复，在没有附件且不是教程动作时，才按普通回复处理。教程投递永远需要独立的人工确认。模拟、预览或校验结果都不等于批准，提交状态不明也不得自动重试。详见[运行时授权](docs/runtime-authorization.md)。

程序能识别常见中英文外发表述，并给对应动作加上本地必填目标槽位。换一种说法或未被识别的动作仍可能漏掉。要接入真实动作，先校验技能包，再为每个允许的槽位登记宿主自己的动作 ID，并提供能读取实时状态、在提交边界原子核对绑定的适配器。本仓库不包含聊天客户端、微信插件或真实联网发送适配器。演示和示例只使用内存假数据，尚未与任何聊天服务做联合集成或联调。受控验证不会发送任何内容。

编译时不会执行教程里的命令。标题、字幕和写给智能体的指令都可能有问题。风险检查会标记 sudo、管理员提权、下载脚本直接执行、全局安装和删除等常见模式，混淆或跨行命令仍可能漏判。请逐步核对，执行高风险操作前必须得到用户明确确认。

请只处理有权使用的内容。输出可能保留凭据、本地路径和私有链接，分享前请先检查。MCP 服务应限制权限并只连接可信客户端。详见[安全说明](./SECURITY.md)。

[参与贡献](./CONTRIBUTING.md) · [MIT](./LICENSE)
