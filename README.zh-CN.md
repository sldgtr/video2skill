# video2skill

[![CI](https://github.com/sldgtr/video2skill/actions/workflows/ci.yml/badge.svg)](https://github.com/sldgtr/video2skill/actions/workflows/ci.yml)

[English](./README.md)

![video2skill 终端与 MCP 实录演示](./assets/demo.gif)

把视频教程里的字幕、章节和简介整理成一份 SKILL.md 和一份结构化配方，保留时间戳，把需要确认的高风险操作单独列出来。只用 Node.js 20+ 内置模块，无需 API 密钥。

## 从源码试用（Node.js 20 以上，无需安装依赖）

~~~sh
git clone --depth 1 https://github.com/sldgtr/video2skill.git
cd video2skill
node bin/video2skill.mjs --demo --out ./demo-skill
~~~

## 通过 npm 体验（请使用新的输出目录）

```sh
npx @sldgtr/video2skill --demo --out ./demo-skill
```

打开 `demo-skill/SKILL.md` 和 `demo-skill/recipe.json`。示例讲的是提交代码前如何检查 Node 模块，以下几行直接取自生成的手册。

```md
3. ` node --check index.mjs ` (3s)
4. ` Fix any syntax errors before continuing. ` (6s)
5. ` Run the tests ` (8s)
6. ` node --test ` (8s)
```

首次使用 npx 需要获取包，包就绪后示例全程离线。从源码目录运行 `node bin/video2skill.mjs --demo --out ./demo-skill` 无需安装依赖。每次请用新目录，已有文件不会被覆盖。

## 换成自己的教程

```sh
npx @sldgtr/video2skill "https://www.youtube.com/watch?v=VIDEO_ID" --skill-dir ./check-module
npx @sldgtr/video2skill lesson.vtt --format json
npx @sldgtr/video2skill lesson.srt --format json --out recipe.json
npx @sldgtr/video2skill clip.mp4 --frames --out ./clip-skill
npx @sldgtr/video2skill lesson.vtt --format agents-md > runbook.md
```

- **字幕**支持 WebVTT、SRT、YouTube JSON3 和 B 站 BCC，中英文保留原文。
- **本地视频**支持 MP4、MKV、MOV、WebM。把 `clip.vtt` 或 `clip.en.srt` 放到 `clip.mp4` 旁边。没有内置语音识别和 OCR。
- **视频链接**优先从 PATH 调用 yt-dlp，可用于 B 站、Vimeo 等站点。未安装时，YouTube 会自动尝试公开页面和字幕轨，总超时 15 秒。遇到登录或同意页可能失败。能读到元数据但没有字幕时，程序会给出警告。
- **关键帧**需要显式加 `--frames` 并安装 ffmpeg。远程视频由 yt-dlp 下载低清副本，纯 HTTP 回退会跳过抽帧。

默认输出到 `./video-skill`，建议目录名用小写英文和连字符，方便匹配技能名。json 和 agents-md 默认写到标准输出，可用 `--out` 指定文件。审阅后再将片段贴进 AGENTS.md 或 CLAUDE.md。

## 接入智能体

```sh
npx @sldgtr/video2skill setup --agent codex
npx @sldgtr/video2skill setup --agent codex --apply --skill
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

自定义客户端可用 `npx -y @sldgtr/video2skill@1.0.0 mcp` 或安装后的 `video2skill-mcp`。源码入口为 `node bin/video2skill-mcp.mjs`，使用 MCP 2024-11-05 stdio。

| 工具 | 参数 | 结果 |
|---|---|---|
| `inspect_video_tutorial` | `source` | 只读预览标题、章节、工具和风险。远程 yt-dlp 预览仅检查元数据。 |
| `video_to_skill` | `source`、可选 `outDir` | 手册、结构化步骤和风险清单。写入范围限服务工作目录内。 |
| `compile_transcript_to_skill` | `text`、可选 `title` | 在内存中编译粘贴的笔记或带时间戳的字幕。 |

## 使用前先审阅

编译时不会执行教程里的命令。标题、字幕和写给智能体的指令都可能有问题。风险检查会标记 sudo、管理员提权、下载脚本直接执行、全局安装和删除等常见模式，混淆或跨行命令仍可能漏判。请逐步核对，执行高风险操作前必须得到用户明确确认。

请只处理有权使用的内容。输出可能保留凭据、本地路径和私有链接，分享前请先检查。MCP 服务应限制权限并只连接可信客户端。详见[安全说明](./SECURITY.md)。

[参与贡献](./CONTRIBUTING.md) · [MIT](./LICENSE)
