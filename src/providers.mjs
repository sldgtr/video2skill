// Browser-safe presets only. A base URL excludes the final /chat/completions
// (or /messages for Anthropic). Vision describes the suggested model.
export const providers = Object.freeze([
  {
    id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen3-vl:2b', keyEnv: '', vision: true,
  },
  {
    id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'qwen/qwen3-vl-4b', keyEnv: '', vision: true,
  },
  {
    id: 'llama', label: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'local', keyEnv: '', vision: true,
  },
  {
    id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5.4-mini', keyEnv: 'OPENAI_API_KEY', vision: true,
  },
  {
    id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash', keyEnv: 'DEEPSEEK_API_KEY', vision: true,
  },
  {
    id: 'gemini', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.8-flash', keyEnv: 'GEMINI_API_KEY', vision: true,
  },
  {
    id: 'qwen', label: '通义千问 · Qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3-vl-flash', keyEnv: 'DASHSCOPE_API_KEY', vision: true,
  },
  {
    id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-5.4-mini', keyEnv: 'OPENROUTER_API_KEY', vision: true,
  },
  {
    id: 'anthropic', label: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-haiku-5-5', keyEnv: 'ANTHROPIC_API_KEY', vision: true,
  },
  {
    id: 'custom', label: 'OpenAI-compatible', baseUrl: '',
    model: '', keyEnv: 'VIDEO2SKILL_API_KEY', vision: true,
  },
].map(Object.freeze));

// Approximate Ollama library download sizes. Only these exact tags can be pulled.
export const localModels = Object.freeze([
  { id: 'qwen3-vl:2b', label: 'Qwen3-VL 2B', size: '1.9 GB', vision: true },
  { id: 'qwen2.5:1.5b', label: 'Qwen2.5 1.5B', size: '986 MB', vision: false },
  { id: 'qwen2.5:0.5b', label: 'Qwen2.5 0.5B', size: '398 MB', vision: false },
].map(Object.freeze));
