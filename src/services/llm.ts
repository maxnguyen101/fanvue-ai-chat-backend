export interface GenerateReplyInput {
  userMessage: string;
  personaPrompt: string;
  memorySummary: string;
}

export interface ReplyProvider {
  generateReply(input: GenerateReplyInput): Promise<string>;
}

export interface GenerateClassifierInput {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
}

let openaiClient: OpenAIClient | null = null;

type OpenAIClient = {
  responses: {
    create(params: Record<string, unknown>): Promise<{
      output_text?: string;
    }>;
  };
};

export async function generateReply(input: GenerateReplyInput): Promise<string> {
  const provider = (process.env.LLM_PROVIDER ?? "ollama").toLowerCase();

  switch (provider) {
    case "ollama":
    case "local":
      return generateOllamaReply(input);
    case "openai":
      return generateOpenAIReply(input);
    case "mock":
      return generateMockReply(input);
    case "hermes":
      return generateHermesReply(input);
    case "openrouter":
      return generateOpenRouterReply(input);
    default:
      throw new Error(`Unsupported LLM_PROVIDER "${provider}". Use ollama, local, openai, mock, hermes, or openrouter.`);
  }
}

export async function generateClassifierText(input: GenerateClassifierInput): Promise<string> {
  const provider = (process.env.LLM_PROVIDER ?? "ollama").toLowerCase();

  if (provider === "openai") {
    return generateOpenAIClassifierText(input);
  }

  return generateOllamaClassifierText(input);
}

async function generateOpenAIReply(input: GenerateReplyInput): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "OPENAI_API_KEY is missing; using mock LLM reply."
      })
    );
    return generateMockReply(input);
  }

  if (!openaiClient) {
    const openaiPackageName = "openai";
    const { default: OpenAI } = (await import(openaiPackageName)) as {
      default: new (config: { apiKey: string }) => OpenAIClient;
    };
    openaiClient = new OpenAI({ apiKey }) as OpenAIClient;
  }

  const model = process.env.OPENAI_MODEL ?? "gpt-5.2";
  const maxOutputTokens = Number(process.env.OPENAI_MAX_OUTPUT_TOKENS ?? 120);

  const response = await openaiClient.responses.create({
    model,
    max_output_tokens: maxOutputTokens,
    input: [
      {
        role: "developer",
        content: input.personaPrompt
      },
      {
        role: "user",
        content: [
          "Use the memory only as background. Do not mention that you have memory.",
          "",
          "Memory summary:",
          input.memorySummary,
          "",
          "Incoming Fanvue DM:",
          input.userMessage
        ].join("\n")
      }
    ]
  });

  return response.output_text?.trim() || generateMockReply(input);
}

async function generateOpenAIClassifierText(input: GenerateClassifierInput): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return "";
  }

  if (!openaiClient) {
    const openaiPackageName = "openai";
    const { default: OpenAI } = (await import(openaiPackageName)) as {
      default: new (config: { apiKey: string }) => OpenAIClient;
    };
    openaiClient = new OpenAI({ apiKey }) as OpenAIClient;
  }

  const response = await openaiClient.responses.create({
    model: process.env.OPENAI_MODEL ?? "gpt-5.2",
    max_output_tokens: input.maxTokens ?? 80,
    input: [
      {
        role: "developer",
        content: input.systemPrompt
      },
      {
        role: "user",
        content: input.userPrompt
      }
    ]
  });

  return response.output_text?.trim() ?? "";
}

async function generateMockReply(input: GenerateReplyInput): Promise<string> {
  const message = input.userMessage.toLowerCase();

  if (message.includes("are you real") || message.includes("human")) {
    return "I'm Vanessa, a fictional online creator, so I keep it playful and honest lol. what made you ask?";
  }

  if (message.includes("what are you doing")) {
    return "hii lol I'm just here keeping you company. what are you up to?";
  }

  if (message.includes("hey") || message.includes("hi")) {
    return "hii, you caught me in a good mood lol. how's your day going?";
  }

  return "wait that's kinda cute lol. tell me more?";
}

async function generateOllamaReply(input: GenerateReplyInput): Promise<string> {
  const baseUrl = (process.env.OLLAMA_BASE_URL ?? "http://localhost:11434").replace(/\/$/, "");
  const model = process.env.OLLAMA_MODEL ?? "qwen3:14b";
  const maxTokens = Number(process.env.LOCAL_MAX_OUTPUT_TOKENS ?? 240);
  const temperature = Number(process.env.LOCAL_TEMPERATURE ?? 0.75);

  try {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        keep_alive: process.env.OLLAMA_KEEP_ALIVE ?? "10m",
        messages: [
          {
            role: "system",
            content: input.personaPrompt
          },
          {
            role: "user",
            content: [
              "/no_think",
              "Use the memory only as background. Do not mention that you have memory.",
              "Reply directly as Vanessa. Match the persona: usually 3–7 flowing sentences unless his message is very short.",
              "Write like thumbs on a phone: natural cadence, varied openings, no template paragraphs, not every line ends with a question.",
              "Do not include analysis, chain-of-thought, thinking, labels, markdown, or quotation marks around the reply.",
              "",
              "Memory summary:",
              input.memorySummary,
              "",
              "Incoming Fanvue DM:",
              input.userMessage
            ].join("\n")
          }
        ],
        options: {
          temperature,
          top_p: 0.9,
          num_predict: maxTokens,
          repeat_penalty: Number(process.env.OLLAMA_REPEAT_PENALTY ?? 1.12)
        }
      })
    });

    if (!response.ok) {
      const responseText = await response.text();
      throw new Error(`Ollama returned ${response.status}: ${responseText.slice(0, 500)}`);
    }

    const data = (await response.json()) as {
      message?: {
        content?: string;
      };
      response?: string;
    };

    return cleanLocalModelReply(data.message?.content ?? data.response ?? "") || generateMockReply(input);
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "Local Ollama generation failed; using mock LLM reply.",
        error: error instanceof Error ? error.message : String(error)
      })
    );
    return generateMockReply(input);
  }
}

async function generateOllamaClassifierText(input: GenerateClassifierInput): Promise<string> {
  const baseUrl = (process.env.OLLAMA_BASE_URL ?? "http://localhost:11434").replace(/\/$/, "");
  const model = process.env.CUSTOM_INTENT_MODEL ?? process.env.OLLAMA_MODEL ?? "qwen3:14b";
  const timeoutMs = Number(process.env.CUSTOM_INTENT_TIMEOUT_MS ?? 2500);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        keep_alive: process.env.OLLAMA_KEEP_ALIVE ?? "10m",
        messages: [
          {
            role: "system",
            content: input.systemPrompt
          },
          {
            role: "user",
            content: input.userPrompt
          }
        ],
        options: {
          temperature: 0,
          top_p: 0.2,
          num_predict: input.maxTokens ?? 80
        }
      })
    });

    if (!response.ok) {
      return "";
    }

    const data = (await response.json()) as {
      message?: {
        content?: string;
      };
      response?: string;
    };

    return cleanLocalModelReply(data.message?.content ?? data.response ?? "");
  } catch {
    return "";
  } finally {
    clearTimeout(timeout);
  }
}

async function generateHermesReply(input: GenerateReplyInput): Promise<string> {
  // Hermes can be served through Ollama or any OpenAI-compatible local server.
  // Keep this alias so LLM_PROVIDER=hermes works with the same local settings.
  return generateOllamaReply(input);
}

async function generateOpenRouterReply(_input: GenerateReplyInput): Promise<string> {
  // TODO: Implement OpenRouter with its OpenAI-compatible chat or responses endpoint.
  // Suggested env vars: OPENROUTER_API_KEY, OPENROUTER_MODEL, OPENROUTER_BASE_URL.
  throw new Error("OpenRouter provider is a placeholder. Set LLM_PROVIDER=openai or mock until it is implemented.");
}

function cleanLocalModelReply(reply: string): string {
  const thinkBlock = /\u003cthink\u003e[\s\S]*?\u003c\/think\u003e/gi;
  const redactedBlock = /\u003credacted_thinking\u003e[\s\S]*?\u003c\/redacted_thinking\u003e/gi;

  let out = reply
    .replace(thinkBlock, "")
    .replace(redactedBlock, "")
    .replace(/^thinking\.\.\.[\s\S]*?\.\.\.done thinking\.\s*/i, "")
    .replace(/^thinking\.\.\.[\s\S]*?(?:\n\s*\n|$)/i, "")
    .replace(/^assistant\s*:/i, "")
    .replace(/^vanessa\s*:/i, "")
    .replace(/^luna\s*:/i, "")
    .trim();

  return out;
}
