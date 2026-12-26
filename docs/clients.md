# Connect a client over stdio

Run setup from a stable checkout with Node 20 or later. Review the preview first. Add `--apply` to write changes. Add `--skill` to copy the bundled instructions to the client's skill directory.

```sh
node bin/video2skill.mjs setup --agent antigravity --skill
node bin/video2skill.mjs setup --agent antigravity --skill --apply
node bin/video2skill.mjs setup --agent dsh --skill --local --whisper base
node bin/video2skill.mjs setup --agent dsh --skill --local --whisper base --apply
```

| Agent | MCP configuration | Optional skill directory |
| --- | --- | --- |
| antigravity | `~/.gemini/config/mcp_config.json` | `~/.gemini/antigravity-cli/skills/video2skill/` |
| dsh | `~/.dsh/video2skill.patch.yml` | `~/.dsh/skills/video2skill/` |
| codex | `~/.codex/config.toml` | `~/.codex/skills/video2skill/` |
| claude | `~/.claude.json` | `~/.claude/skills/video2skill/` |
| cursor | `~/.cursor/mcp.json` | `~/.cursor/skills/video2skill/` |
| gemini | `~/.gemini/settings.json` | `~/.gemini/skills/video2skill/` |
| windsurf | `~/.codeium/windsurf/mcp_config.json` | `~/.codeium/windsurf/skills/video2skill/` |
| opencode | `~/.config/opencode/opencode.json` | `~/.config/opencode/skills/video2skill/` |

`--agent all` covers the original six clients from Codex through OpenCode. Select Antigravity and DSH individually. Antigravity CLI and Gemini CLI use separate files.

## Local inference

`--local` adds only `VIDEO2SKILL_LEARN_LOCAL=1` and `VIDEO2SKILL_ALLOW_VISION=1`. Optional `--whisper tiny|base|small` requires `--local` and adds `VIDEO2SKILL_WHISPER`. OpenCode uses the `environment` field. Other clients use `env`. Setup never copies shell credentials into a new entry. Each client controls what its child processes inherit at runtime.

Install [the managed model](managed.md) and, if needed, [local speech recognition](speech.md) separately. Setup does not install or download them. The host still receives MCP results and may use a remote model. Review sensitive material and your client's data policy before sending it.

Run setup again with the desired flags to change generated settings. Omitting `--local` removes previously generated local flags on apply. Omitting `--skill` leaves installed instructions untouched.

## DeepSeek Harness

The patch inserts one `@deepseek-ai/dsh-mcp-client` instance named `video2skill`. It uses absolute Node and CLI paths and inherits the host's working directory. Start from the intended workspace. For a submitted **headless** task, the invocation pattern is:

```sh
dsh --profile headless --patch "$HOME/.dsh/video2skill.patch.yml" "<your task>"
```

This command starts a model task and may incur charges. Check the headless profile's provider, model and billing settings independently. Setup leaves model selection untouched. A desktop subscription does not establish the headless route. Avoid sharing full configuration dumps because they may include credentials.

For an Electron-managed **desktop** profile, setup leaves the active profile unchanged. If your installation supports Cordis patch lists, back up its user patch and append the generated `- insert:` item once at the top level. Check for an existing server with the same name first. Reload through the client and look for `mcp__video2skill__` tools. A copied item needs a manual refresh after changes to generated settings.

## Recovery and conflicts

The preview lists the executable, arguments, requested overrides and files to change. An update saves a uniquely named sibling backup before replacing the target. Treat backups as private because they contain the full original file. Restore a backup to its original path to roll back. For a newly created file, remove only the entry or file dedicated to this setup.

Keep the checkout and executable paths stable. Setup rejects symlinks and junctions in target paths. It refuses conflicting server entries, including custom Codex fields or a modified DSH patch. It can migrate an exact generated Codex legacy npx block or the current checkout's generated Node block. Review any conflict manually. Existing unrelated settings are preserved.
