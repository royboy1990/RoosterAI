import type {
  LlmCompleteInput,
  LlmCompletion,
  LlmProvider,
  RunContext,
} from "../types";

interface AnthropicMessageResponse {
  content?: Array<{ type?: string; text?: string }>;
  stop_reason?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
  error?: { message?: string; type?: string };
}

/**
 * Anthropic Messages API via plain fetch.
 */
export const anthropicProvider: LlmProvider = {
  id: "anthropic",
  label: "Anthropic",
  description: "Anthropic Messages API for the morning brief summary.",
  tags: ["llm"],
  setupDocs: ".env.example",
  defaultModel: "claude-sonnet-5-6",
  requiredEnv: ["ANTHROPIC_API_KEY"],
  async complete(
    input: LlmCompleteInput,
    ctx: RunContext,
  ): Promise<LlmCompletion> {
    const apiKey = process.env.ANTHROPIC_API_KEY!.trim();
    const url = "https://api.anthropic.com/v1/messages";
    ctx.log(`llm anthropic: POST ${url} model=${input.model}`);

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      // Current Claude models always think, and thinking counts toward
      // max_tokens — a low cap can leave no room for the brief itself.
      body: JSON.stringify({
        model: input.model,
        max_tokens: 16000,
        system: input.system,
        messages: [{ role: "user", content: input.user }],
        // Older Claude models reject effort.
        ...(input.effort && /^claude-[a-z]+-[5-9]/.test(input.model)
          ? { output_config: { effort: input.effort } }
          : {}),
      }),
      signal: ctx.signal,
    });

    const raw = (await res.json()) as AnthropicMessageResponse;
    if (!res.ok) {
      const detail = raw.error?.message ?? res.statusText;
      throw new Error(`Anthropic ${res.status}: ${detail}`);
    }

    if (raw.stop_reason === "refusal") {
      throw new Error("Anthropic declined this request (stop_reason: refusal)");
    }

    const text = raw.content
      ?.filter((block) => block.type === "text" && block.text)
      .map((block) => block.text!)
      .join("\n")
      .trim();

    if (!text) {
      throw new Error(
        `Anthropic response missing text content blocks (stop_reason: ${raw.stop_reason ?? "unknown"})`,
      );
    }

    const inputTokens = raw.usage?.input_tokens;
    const outputTokens = raw.usage?.output_tokens;
    const usage =
      typeof inputTokens === "number" && typeof outputTokens === "number"
        ? { inputTokens, outputTokens }
        : undefined;

    return { text, usage };
  },
};
