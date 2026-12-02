const providers = {
  openai: { name: "OpenAI", base: "https://api.openai.com/v1/", prefix: "gpt-" },
  anthropic: { name: "Anthropic", base: "https://api.anthropic.com/v1/", prefix: "claude-" },
  google: { name: "Google Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai/", prefix: "gemini-" },
  deepseek: { name: "DeepSeek", base: "https://api.deepseek.com/" },
  openrouter: { name: "OpenRouter", base: "https://openrouter.ai/api/v1/" },
  groq: { name: "Groq", base: "https://api.groq.com/openai/v1/" },
  mistral: { name: "Mistral AI", base: "https://api.mistral.ai/v1/" },
  xai: { name: "xAI (Grok)", base: "https://api.x.ai/v1/" },
  cerebras: { name: "Cerebras", base: "https://api.cerebras.ai/v1/" },
};

const catalog = Object.entries(providers).map(([id, { name }]) => ({ id, name }));

module.exports = { providers, catalog };
