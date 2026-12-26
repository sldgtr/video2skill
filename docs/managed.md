# Run Qwen3-VL 2B locally

Use Node.js 20+ and a recent [llama-server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) with Qwen3-VL and multimodal support. Run these commands from the checkout.

```sh
node bin/video2skill.mjs models pull managed:qwen3-vl-2b
node bin/video2skill.mjs models
node bin/video2skill.mjs examples/workflow-article.md --provider managed --out ./article-review
```

The pull downloads about 1.55 GB from [Qwen on ModelScope](https://modelscope.cn/models/Qwen/Qwen3-VL-2B-Instruct-GGUF). It verifies both GGUF files against pinned sizes and SHA-256 digests before publishing each file. It reuses verified files and leaves existing damaged files untouched. Move a damaged file aside before retrying. The model directory defaults to `~/.video2skill/models`. Set `VIDEO2SKILL_MODEL_HOME` to use another local directory with hard-link support.

The `models` command reports the weights and the runtime separately. The pull installs only the weights and vision projector. To select a trusted runtime, set `VIDEO2SKILL_LLAMA_SERVER` to its absolute executable path. Otherwise video2skill checks the Ollama installation on Windows, then absolute directories on `PATH`. Keep the executable outside the working directory and checkout.

## Read a video

`--vision` requires a video and FFmpeg. Replace `tutorial.mp4` with a local recording and use a fresh output directory.

```sh
node bin/video2skill.mjs tutorial.mp4 --provider managed --vision --frame-count 3 --out ./video-review
```

By default the CPU server runs on a temporary loopback port with a new key for each review. It reads the sampled frames, uses their observations to draft the workflow, then stops. Local inference needs no cloud account or network download. Compare the draft with the original frames before following any instructions.

## Optional Windows acceleration

If the Windows Ollama installation under `%LOCALAPPDATA%` includes its own Vulkan backend and you have confirmed that `Vulkan0` is usable, set `VIDEO2SKILL_OLLAMA_VULKAN=1` for the process launching the CLI, studio or MCP server. Unset it to use the CPU defaults. No driver or backend is installed by video2skill.

The opt-in selects only the matching `vulkan/ggml-vulkan.dll` next to the trusted Ollama runtime. An incompatible runtime or missing library stops the request. The setting cannot come from a tutorial or an MCP tool argument. Different backends may read the same frame differently. Check the actual frame before using a numeric value. See [llama.cpp server options](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) and [backend loading](https://github.com/ggml-org/llama.cpp/blob/master/ggml/src/ggml-backend-reg.cpp).
