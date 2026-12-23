import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSubtitle,
  extractTutorialElements,
  extractLinks,
  extractUrlEntries,
  classifyUrl,
  detectElevation,
} from '../src/index.mjs';
import { bilibiliTutorial } from './fixtures.mjs';

test('真实 B站 ComfyUI 教程：正确分类 GitHub 仓库、模型链接与 ComfyUI 工作流', () => {
  const cues = parseSubtitle(bilibiliTutorial.subtitlesVtt);
  const extraction = extractTutorialElements({
    title: bilibiliTutorial.title,
    description: bilibiliTutorial.description,
    chapters: bilibiliTutorial.chapters,
    subtitles: cues,
    platform: 'bilibili',
  });

  const repoUrls = extraction.links.githubRepos.map((item) => item.url);
  assert.ok(repoUrls.includes('https://github.com/comfyanonymous/ComfyUI'));
  assert.ok(repoUrls.includes('https://github.com/ltdrdata/ComfyUI-Manager'));
  assert.equal(extraction.links.githubRepos[0].name, 'comfyanonymous/ComfyUI');
  assert.equal(extraction.links.githubRepos[0].source, 'description');

  const modelUrls = extraction.links.modelDownloads.map((item) => item.url);
  assert.ok(modelUrls.includes('https://huggingface.co/black-forest-labs/FLUX.1-dev'));
  assert.ok(modelUrls.includes('https://hf-mirror.com/black-forest-labs/FLUX.1-dev'));
  assert.ok(modelUrls.includes('https://civitai.com/models/123456/flux-detail-lora'));
  assert.ok(modelUrls.includes('https://pan.baidu.com/s/1abcDEF'));

  const workflowUrls = extraction.links.comfyWorkflowUrls.map((item) => item.url);
  assert.ok(workflowUrls.includes('https://comfyworkflows.com/workflows/flux-basic'));
  assert.ok(workflowUrls.includes('https://raw.githubusercontent.com/example/comfy-workflows/main/flux_workflow.json'));

  assert.deepEqual(extraction.links.docsUrls.map((item) => item.url), ['https://docs.comfy.org/get_started/introduction']);
  assert.deepEqual(extraction.links.otherUrls.map((item) => item.url), ['https://example.com/blog/flux-notes']);

  // 顶层 assets 与 links 一致
  assert.equal(extraction.assets.githubRepos.length, 2);
  assert.equal(extraction.assets.comfyWorkflowUrls.length, 2);
  assert.equal(extraction.assets.modelDownloads.length, 4);
});

test('真实 B站 ComfyUI 教程：提取命令、去重并标记提权步骤', () => {
  const cues = parseSubtitle(bilibiliTutorial.subtitlesVtt);
  const extraction = extractTutorialElements({
    title: bilibiliTutorial.title,
    description: bilibiliTutorial.description,
    chapters: bilibiliTutorial.chapters,
    subtitles: cues,
    platform: 'bilibili',
  });
  const commands = extraction.commands.map((record) => record.command);

  // 简介中的代码块命令
  assert.ok(commands.includes('git clone https://github.com/comfyanonymous/ComfyUI.git'));
  assert.ok(commands.includes('cd ComfyUI'));
  assert.ok(commands.includes('pip install -r requirements.txt'));
  assert.ok(commands.includes('winget install --id Git.Git -e'));
  assert.ok(commands.includes('Set-ExecutionPolicy RemoteSigned -Scope CurrentUser'));
  assert.ok(commands.includes('npm install -g comfyui-cli'));
  assert.ok(commands.includes('python -c "import torch; print(torch.__version__)"'));
  assert.ok(commands.some((cmd) => cmd.startsWith('huggingface-cli download black-forest-labs/FLUX.1-dev')));
  assert.ok(commands.includes('python main.py --listen 127.0.0.1 --port 8188'));

  // 字幕中口播的命令被抽出来并带上时间戳（同时去掉中文口播）
  const pipUpgrade = extraction.commands.find((record) => record.command === 'python -m pip install --upgrade pip');
  assert.ok(pipUpgrade);
  assert.equal(pipUpgrade.source, 'subtitle');
  assert.equal(pipUpgrade.timestampSec, 100);
  assert.equal(pipUpgrade.requiresElevation, false);

  const batStart = extraction.commands.find((record) => record.command === 'run_nvidia_gpu.bat');
  assert.ok(batStart);
  assert.equal(batStart.timestampSec, 270);

  // 重复的字幕行（Set-ExecutionPolicy）与简介重复的 git clone 只保留一条
  assert.equal(commands.filter((cmd) => cmd.startsWith('Set-ExecutionPolicy')).length, 1);
  assert.equal(commands.filter((cmd) => cmd.startsWith('git clone')).length, 1);
  assert.equal(new Set(commands.map((cmd) => cmd.toLowerCase())).size, commands.length);

  // 提权标记
  const elevated = extraction.commands.filter((record) => record.requiresElevation);
  assert.equal(elevated.length, 3);
  assert.deepEqual(
    elevated.map((record) => (record.command.startsWith('Set-ExecutionPolicy') ? 'Set-ExecutionPolicy' : record.command.split(' ')[0])).sort(),
    ['Set-ExecutionPolicy', 'npm', 'winget'],
  );
  for (const record of elevated) {
    assert.ok(record.elevationSummary.length > 10, '提权步骤must explain privileges');
    assert.match(record.elevationSummary, /administrator/);
  }

  // 非提权命令不应误标
  const gitClone = extraction.commands.find((record) => record.command.startsWith('git clone'));
  assert.equal(gitClone.requiresElevation, false);
  assert.equal(gitClone.elevationSummary, null);

  assert.equal(extraction.stats.elevationCommandCount, 3);
  assert.equal(extraction.stats.commandCount, commands.length);
});

test('真实 B站 ComfyUI 教程：自动抽出参数槽位（模型目录、ComfyUI 路径、HF_TOKEN、API_KEY）', () => {
  const cues = parseSubtitle(bilibiliTutorial.subtitlesVtt);
  const extraction = extractTutorialElements({
    title: bilibiliTutorial.title,
    description: bilibiliTutorial.description,
    chapters: bilibiliTutorial.chapters,
    subtitles: cues,
    platform: 'bilibili',
  });
  const byName = new Map(extraction.parameters.map((item) => [item.name, item]));

  assert.ok(byName.has('model_dir'));
  assert.equal(byName.get('model_dir').kind, 'path');
  assert.equal(byName.get('model_dir').sensitive, false);
  assert.match(byName.get('model_dir').label, /模型.*目录/);

  assert.ok(byName.has('comfyui_path'));
  assert.equal(byName.get('comfyui_path').kind, 'path');
  assert.match(byName.get('comfyui_path').label, /ComfyUI/);

  assert.ok(byName.has('HF_TOKEN'));
  assert.equal(byName.get('HF_TOKEN').kind, 'secret');
  assert.equal(byName.get('HF_TOKEN').sensitive, true);

  assert.ok(byName.has('API_KEY'));
  assert.equal(byName.get('API_KEY').kind, 'secret');

  // 不应产生多余的 TOKEN 槽位（--token $env:HF_TOKEN 归并到 HF_TOKEN）
  assert.equal(byName.has('TOKEN'), false);
  // 每个槽位字段完整
  for (const parameter of extraction.parameters) {
    assert.ok(parameter.name);
    assert.ok(parameter.label);
    assert.ok(parameter.description);
    assert.ok(['secret', 'path', 'text'].includes(parameter.kind));
    assert.equal(typeof parameter.sensitive, 'boolean');
    assert.equal(typeof parameter.required, 'boolean');
  }
});

test('管理员提权识别规则覆盖常见场景', () => {
  const elevatedCommands = [
    'winget install --id Git.Git -e',
    'choco install ffmpeg -y',
    'Set-ExecutionPolicy RemoteSigned -Scope CurrentUser',
    'sc create video2skillDaemon binPath= "C:\\video2skill\\daemon.exe"',
    'schtasks /create /tn video2skill /tr C:\\video2skill\\run.bat /sc onlogon',
    'Copy-Item .\\app.exe "C:\\Program Files\\video2skill\\app.exe"',
    'reg add HKLM\\Software\\video2skill /v Run /d 1',
    'npm install -g @anthropic-ai/claude-code',
    'pnpm add -g pm2',
    'netsh advfirewall firewall add rule name="video2skill" dir=in action=allow protocol=TCP localport=7311',
    '[Environment]::SetEnvironmentVariable("VIDEO2SKILL_HOME", "D:\\video2skill", "Machine")',
    'Start-Process powershell -Verb RunAs -ArgumentList "-File install.ps1"',
    'msiexec /i comfyui.msi /quiet',
    'setx VIDEO2SKILL_HOME D:\\video2skill /M',
  ];
  for (const command of elevatedCommands) {
    const result = detectElevation(command);
    assert.equal(result.requiresElevation, true, `应标记提权：${command}`);
    assert.ok(result.elevationSummary && result.elevationSummary.length > 8, `应有大白话说明：${command}`);
    assert.ok(result.elevationCategory);
  }

  const normalCommands = [
    'git clone https://github.com/comfyanonymous/ComfyUI.git',
    'pip install -r requirements.txt',
    'python -m pip install --upgrade pip',
    'python main.py --listen 127.0.0.1 --port 8188',
    'npm install',
    'npm run dev',
    'cd ComfyUI',
    'huggingface-cli download black-forest-labs/FLUX.1-dev --local-dir D:\\ComfyUI\\models\\checkpoints',
    '$env:HF_TOKEN="hf_xxx"',
  ];
  for (const command of normalCommands) {
    const result = detectElevation(command);
    assert.equal(result.requiresElevation, false, `不应标记提权：${command}`);
    assert.equal(result.elevationSummary, null);
  }
});

test('链接提取与分类的边界情况', () => {
  const entries = extractUrlEntries('看这里 [ComfyUI 仓库](https://github.com/comfyanonymous/ComfyUI)。还有 https://www.bilibili.com/video/BV1xx411c7mD，重复 https://github.com/comfyanonymous/ComfyUI/tree/main/custom_nodes。');
  assert.equal(entries[0].url, 'https://github.com/comfyanonymous/ComfyUI');
  assert.equal(entries[0].label, 'ComfyUI 仓库');
  assert.ok(entries.some((entry) => entry.url === 'https://www.bilibili.com/video/BV1xx411c7mD'));

  const classified = {
    repo: classifyUrl('https://github.com/comfyanonymous/ComfyUI/blob/master/README.md'),
    repoGit: classifyUrl('https://github.com/comfyanonymous/ComfyUI.git'),
    reserved: classifyUrl('https://github.com/topics/comfyui'),
    hf: classifyUrl('https://huggingface.co/black-forest-labs/FLUX.1-schnell'),
    hfDocs: classifyUrl('https://huggingface.co/docs/diffusers/index'),
    hfFile: classifyUrl('https://huggingface.co/black-forest-labs/FLUX.1-dev/resolve/main/flux1-dev.safetensors'),
    workflow: classifyUrl('https://openart.ai/workflows/video2skill/flux-basic'),
    docs: classifyUrl('https://docs.comfy.org/installation'),
    other: classifyUrl('https://example.com/about'),
  };
  assert.equal(classified.repo.category, 'githubRepos');
  assert.equal(classified.repo.url, 'https://github.com/comfyanonymous/ComfyUI');
  assert.equal(classified.repoGit.url, 'https://github.com/comfyanonymous/ComfyUI');
  assert.equal(classified.reserved.category, 'docsUrls');
  assert.equal(classified.hf.category, 'modelDownloads');
  assert.equal(classified.hf.name, 'black-forest-labs/FLUX.1-schnell');
  assert.equal(classified.hfDocs.category, 'docsUrls');
  assert.equal(classified.hfFile.category, 'modelDownloads');
  assert.equal(classified.hfFile.name, 'flux1-dev.safetensors');
  assert.equal(classified.workflow.category, 'comfyWorkflowUrls');
  assert.equal(classified.docs.category, 'docsUrls');
  assert.equal(classified.other.category, 'otherUrls');

  const links = extractLinks({
    primeDescription: '资源：https://github.com/a/b',
    chapters: [{ title: '见 https://comfyworkflows.com/workflows/abc', startSec: 12 }],
    subtitles: [
      { startSec: 30, endSec: 33, text: '模型去 huggingface.co/owner/model 下载' },
      { startSec: 40, endSec: 44, text: '再看 https://github.com/a/b' },
    ],
  });
  assert.equal(links.githubRepos.length, 1);
  assert.equal(links.githubRepos[0].timestampSec, null);
  assert.equal(links.comfyWorkflowUrls[0].timestampSec, 12);
});

test('简介中的占位符与命令行参数生成参数槽位', () => {
  const extraction = extractTutorialElements({
    platform: 'youtube',
    title: 'CLI 教程',
    description: [
      '运行命令前先设置环境变量：',
      'export OPENAI_API_KEY=YOUR_OPENAI_API_KEY',
      'huggingface-cli download org/model --local-dir <模型目录> --hf-token <YOUR_HF_TOKEN>',
      'python train.py --output_dir <输出目录> --api-key <API_KEY>',
      '把文件放到 ComfyUI 安装目录，并准备你的访问令牌。',
    ].join('\n'),
    subtitles: [],
    chapters: [],
  });
  const names = extraction.parameters.map((item) => item.name);
  assert.ok(names.includes('OPENAI_API_KEY'));
  assert.ok(names.includes('model_dir'));
  assert.ok(names.includes('output_dir'));
  assert.ok(names.includes('HF_TOKEN'));
  assert.ok(names.includes('API_KEY'));
  assert.ok(names.includes('comfyui_path'));
  assert.equal(extraction.parameters.find((item) => item.name === 'OPENAI_API_KEY').kind, 'secret');

  // 口令式字幕抽命令
  const spoken = extractTutorialElements({
    title: '口播',
    description: '',
    subtitles: [
      { startSec: 5, endSec: 8, text: '打开终端输入 pip install diffusers transformers 然后按回车。' },
      { startSec: 9, endSec: 12, text: '接着执行 git clone https://github.com/huggingface/diffusers.git 并等待完成。' },
      { startSec: 13, endSec: 16, text: '如果失败就运行 choco install python -y。' },
      { startSec: 17, endSec: 20, text: '今天我们聊聊人工智能的未来。' },
    ],
  });
  const cmds = spoken.commands.map((record) => record.command);
  assert.deepEqual(cmds, [
    'pip install diffusers transformers',
    'git clone https://github.com/huggingface/diffusers.git',
    'choco install python -y',
  ]);
  assert.equal(spoken.commands[0].timestampSec, 5);
  assert.equal(spoken.commands[2].requiresElevation, true);
  assert.equal(spoken.commands[1].requiresElevation, false);
});

test('空输入返回空提取结果', () => {
  const extraction = extractTutorialElements({});
  assert.deepEqual(extraction.commands, []);
  assert.deepEqual(extraction.parameters, []);
  assert.equal(extraction.stats.linkCount, 0);
  assert.equal(extraction.stats.commandCount, 0);
});
