# Security

Report vulnerabilities privately through GitHub's **Report a vulnerability** option when enabled. Otherwise ask the maintainer for a private channel without posting exploit details. Include affected versions and a minimal, sanitized reproducer.

Version 1.x is the supported line. Run the MCP server with ordinary user permissions in a trusted workspace. It can read local media and subtitles, request remote URLs and create files. Restrict filesystem and network access externally before connecting untrusted clients.

Captions can contain malicious agent instructions, secrets or misleading commands. Review generated files before installing them. Risk checks are heuristic. Keep yt-dlp and ffmpeg current. Setup backups can contain credentials and should remain private.
