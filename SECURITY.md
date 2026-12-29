# Security

Report vulnerabilities privately through GitHub's **Report a vulnerability** option when enabled. Otherwise ask the maintainer for a private channel without posting exploit details. Include affected versions and a minimal, sanitized reproducer.

Version 1.x is the supported line. Run the MCP server with ordinary user permissions in a trusted workspace. It can read supported media, subtitles and documents inside its working directory, request remote URLs and create files. Restrict filesystem and network access externally before connecting untrusted clients.

Captions can contain malicious agent instructions, secrets or misleading commands. Review generated files before installing them. Risk checks are heuristic. Keep yt-dlp and ffmpeg current. Setup backups can contain credentials and should remain private.

## Workflow studio

The studio listens on a random loopback port and checks the host, origin and a per-session token on API requests. Keep the entire launch link private. It may remain in browser history. A new preview supersedes the previous one. The server stores the current result in memory and deletes temporary upload files after processing. Review downloads and exported source material for sensitive data. Local software running as your user may be able to inspect your session.

The hosted static workbench does not accept credentials. In the local studio, enter API keys only for services you trust. Speech and workflow processing are separate approvals. Changing provider or URL clears the corresponding key. Audio fallback sends speech to the selected transcription service if there are no captions. When requesting visual reasoning the provider receives sampled frames and then a compact brief with visual observations. Basic masking does not cover all text or any images. Local inference endpoints can forward traffic if configured to do so.

The built-in article and direct video downloaders reject private and special-use destinations, recheck redirects, pin each connection and send no login cookies. Text input is bounded. Direct videos require a recognized content type and container header with a download limit of 512 MiB and 120 seconds. A container header is no assurance that media is safe to decode. Optional public DNS shares hostnames with Google. A server operator can set `VIDEO2SKILL_PUBLIC_DNS_HOSTS` to a comma-separated list of exact hosts. Redirects are checked independently. Links to video platforms use yt-dlp or the YouTube fallback, with a different network policy. Only supply trusted links and files. Use OS isolation when processing third-party media. Keep Python packages, ffmpeg and local inference runtimes up to date. Download weights only from trusted sources.

Model outputs are suggestions. The verifier checks the internal structure and presence of source references. It cannot establish that a statement follows from its citation. No shell commands, configuration edits or skill installation are part of verification. Do not give untrusted MCP clients access to model settings, paid credentials or private directories.

## Learning and source practice

The host assistant may send selected evidence, model observations and diagnostics to its own provider. A local model does not change that policy. Use a dedicated workspace, never supply private signed URLs, and treat ticket values as session data. Completed results expire after 15 minutes or when the MCP process ends. No background queue survives a disconnect.

Dynamic sampling and segmentation can miss actions. Check the displayed request count before sending images or text to any model. A failed multi-request analysis can still incur charges for earlier requests.

[Public X and Twitter status lookup](docs/learn.md#public-xtwitter-status-links) sends the author and post ID to FxTwitter after opt-in. Use `--x-posts` in the CLI, `VIDEO2SKILL_X_POSTS=1` on the MCP server or the Web article checkbox in Studio. Tracking parameters are removed. The third-party response is untrusted. Never submit private links or login-only posts. Paste the text or use a local file if you do not want this lookup.

The fetcher checks public IPs and pins the connection to a validated address. It refuses provider redirects. On a synthetic-IP network, `VIDEO2SKILL_PUBLIC_DNS_HOSTS=api.fxtwitter.com` opts just that hostname into Google DNS. Known video links and video mode use yt-dlp with its own network policy. Check gallery images, embedded media and silent screen readings against the original before drawing conclusions.

[Source practice](docs/practice.md) implements a small allowlist of operations with private temporary files. It never spawns a shell or evaluates JavaScript. Unsupported operations remain unverified. A checked revision is a distinct copy with a separate source ID. It cannot prove the original workflow, software installation or a model-generated suggestion will succeed.
