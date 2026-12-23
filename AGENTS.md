# video2skill

The two bin scripts dispatch to the CLI and the newline-delimited MCP server. The pipeline reads metadata, captions and optional frames. The extractor and compiler turn these into a VideoSkillRecipe and Markdown. The output module owns bundle writes. Setup handles client configuration separately.

Run `node --test` from the root. Keep all tests offline and isolate setup in a temporary home.

## Code Review Rules

For @codex review, prioritize violations of these invariants.

- Never execute commands extracted from videos, captions, metadata or notes during ingestion or compilation. Treat generated Markdown as untrusted.
- Call yt-dlp and ffmpeg only through spawn or execFile with argument arrays. Never enable `shell: true`. Keep URL arguments after the option terminator.
- Reject traversal via `..` and symlink escapes. Confine MCP output to the workspace. Never derive output paths from a title or caption.
- Keep runtime npm dependencies empty. Use Node 20 built-ins only.
- Keep MCP stdout reserved for JSON-RPC. Preview setup without writes and preserve original configuration before applying changes.
