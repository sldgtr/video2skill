# Security

Report vulnerabilities privately through GitHub's **Report a vulnerability** option when enabled. Otherwise ask the maintainer for a private channel without posting exploit details. Include affected versions and a minimal, sanitized reproducer.

Version 1.x is the supported line. Run the MCP server with ordinary user permissions in a trusted workspace. It can read supported media, subtitles and documents inside its working directory, request remote URLs and create files. Restrict filesystem and network access externally before connecting untrusted clients.

Captions can contain malicious agent instructions, secrets or misleading commands. Review generated files before installing them. Risk checks are heuristic. Keep yt-dlp and ffmpeg current. Setup backups can contain credentials and should remain private.

## Workflow studio

The studio listens on a random loopback port and checks the host, origin and a per-session token on API requests. Keep the entire launch link private. It may remain in browser history. A new preview supersedes the previous one. The server stores the current result in memory and deletes temporary upload files after processing. Review downloads and exported source material for sensitive data. Local software running as your user may be able to inspect your session.

The hosted static workbench does not accept credentials. In the local studio, enter API keys only for services you trust. Speech and workflow processing are separate approvals. Changing provider or URL clears the corresponding key. Audio fallback sends speech to the selected transcription service if there are no captions. When requesting visual reasoning the provider receives sampled frames and then a compact brief with visual observations. Basic masking does not cover all text or any images. Local inference endpoints can forward traffic if configured to do so.

For public article URLs, the built-in fetcher disallows private and special-use addresses, rechecks redirects, pins each connection and accepts bounded text responses without scripts or login cookies. Optional public DNS shares the hostname with Google. These protections are specific to web articles. Video retrieval delegates network access to yt-dlp or the YouTube fallback. Only supply trusted links and files. Use OS isolation when processing third-party media. Keep Python packages, ffmpeg and local inference runtimes up to date. Download weights only from trusted sources.

Model outputs are suggestions. The verifier checks the internal structure and presence of source references. It cannot establish that a statement follows from its citation. No shell commands, configuration edits or skill installation are part of verification. Do not give untrusted MCP clients access to model settings, paid credentials or private directories.
