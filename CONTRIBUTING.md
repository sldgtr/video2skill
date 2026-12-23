# Contributing

Use Node 20 or newer. A checkout needs no dependency installation.

Run `npm test`, `node bin/video2skill.mjs --demo --out demo-skill` and `npm pack --dry-run`. Choose a fresh output directory for each demo. Test both English and Chinese captions when changing extraction.

Use synthetic or redistributable fixtures. Inject fetchImpl, runner or ffmpegExecutor in network and media tests. Keep credentials and private paths out of snapshots. Describe any real-client checks separately from mocks. Read AGENTS.md before changing subprocess or filesystem code.
