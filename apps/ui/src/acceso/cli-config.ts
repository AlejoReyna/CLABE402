const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

export function cliConfig(origin: string, model: string, key: string, output: number) {
  const base = origin + "/v1";
  // The primary GPU uses the same 16 Ki-token window as the Clabe402 CLI profile.
  const context = 16_384;
  return [
    {
      setup: JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        providers: {
          clabe402: {
            name: "Clabe402",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: base, apiKey: "{env:CLABE402_API_KEY}" },
            models: {
              [model]: {
                capabilities: { tools: true, input: ["text"], output: ["text"] },
                limit: { context, output },
              },
            },
          },
        },
      }, null, 2),
      run: `CLABE402_API_KEY=${shellQuote(key)} \\\n  opencode mini --standalone --model ${shellQuote("clabe402/" + model)}`,
      reset: "opencode",
    },
    {
      setup: [
        "(",
        "  unset ANTHROPIC_API_KEY CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX CLAUDE_CODE_USE_FOUNDRY",
        `  export ANTHROPIC_BASE_URL=${shellQuote(origin)}`,
        `  export ANTHROPIC_AUTH_TOKEN=${shellQuote(key)}`,
        ...["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL",
          "ANTHROPIC_DEFAULT_HAIKU_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"].map((name) =>
          `  export ${name}=${shellQuote(model)}`),
        `  export CLAUDE_CODE_MAX_CONTEXT_TOKENS=${context}`,
        `  export CLAUDE_CODE_MAX_OUTPUT_TOKENS=${output}`,
        "  export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
        "  claude --tools Bash,Read,Edit,Write,Glob,Grep",
        ")",
      ].join("\n"),
      run: "",
      reset: "claude",
    },
    {
      setup: `model = ${JSON.stringify(model)}
model_provider = "clabe402"
model_context_window = ${context}
model_auto_compact_token_limit = ${Math.floor(context * 0.75)}

[model_providers.clabe402]
name = "Clabe402"
base_url = ${JSON.stringify(base)}
env_key = "CLABE402_API_KEY"
wire_api = "responses"
stream_idle_timeout_ms = 600000`,
      run: `CLABE402_API_KEY=${shellQuote(key)} codex -p clabe402`,
      reset: "codex",
    },
    {
      setup: `[model.clabe402]
name = "Clabe402"
model = ${JSON.stringify(model)}
base_url = ${JSON.stringify(base)}
env_key = "CLABE402_API_KEY"
api_backend = "chat_completions"
context_window = ${context}
max_completion_tokens = ${output}
max_request_bytes = 3145728`,
      run: `CLABE402_API_KEY=${shellQuote(key)} grok --model clabe402`,
      reset: "grok",
    },
  ];
}
