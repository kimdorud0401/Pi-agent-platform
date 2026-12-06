// Built-in provider IDs: a models.json provider with one of these names changes that provider instead of adding one, so registry names may not use them.
// Source: <pi runtime>/node_modules/@earendil-works/pi-ai/dist/types.d.ts `KnownProvider` (Pi 1.5.2; unchanged in 1.8.0), plus the former id azure-openai-responses.
// Re-check when the Pi runtime is updated (runbook 8).
export const PI_BUILTIN_PROVIDERS: readonly string[] = [
  "amazon-bedrock", "ant-ling", "anthropic", "google", "google-vertex", "openai", "azure", "openai-codex", "radius", "typesafe", "nvidia", "deepseek",
  "github-copilot", "xai", "groq", "cerebras", "openrouter", "vercel-ai-gateway", "zai", "zai-coding-cn", "mistral", "minimax", "minimax-cn",
  "moonshotai", "moonshotai-cn", "huggingface", "fireworks", "together", "baseten", "opencode", "opencode-go", "kimi-coding", "meta",
  "cloudflare-workers-ai", "cloudflare-ai-gateway", "qwen-token-plan", "qwen-token-plan-cn", "qwen-token-plan-individual", "qwen-token-plan-individual-cn",
  "xiaomi", "xiaomi-token-plan-cn", "xiaomi-token-plan-ams", "xiaomi-token-plan-sgp",
  "azure-openai-responses",
];
