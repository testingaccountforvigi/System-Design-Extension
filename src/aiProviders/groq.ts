import { AIProvider, CompletionRequest, CompletionResponse } from './types';
import { Logger } from '../utils/logger';

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_MODEL = 'llama-3.3-70b-versatile';

export class GroqProvider implements AIProvider {
  readonly name = 'groq';
  readonly defaultModel = DEFAULT_MODEL;

  constructor(
    private readonly apiKey: string,
    private readonly modelOverride?: string
  ) {}

  async generateCompletion(request: CompletionRequest): Promise<CompletionResponse> {
    const model = this.modelOverride || DEFAULT_MODEL;

    const messages: Array<{ role: string; content: string }> = [];

    if (request.systemPrompt) {
      messages.push({ role: 'system', content: request.systemPrompt });
    }

    messages.push({ role: 'user', content: request.prompt });

    Logger.debug(`[Groq] Request to model=${model}, maxTokens=${request.maxTokens}`);

    const response = await fetch(GROQ_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: request.maxTokens ?? 256,
        temperature: request.temperature ?? 0.2,
        // Groq supports streaming but we use single-shot here
        stream: false,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Groq API error ${response.status}: ${error}`);
    }

    const data = (await response.json()) as {
      choices: Array<{ message: { content: string } }>;
    };

    const text = data.choices[0]?.message?.content?.trim() ?? '';
    Logger.debug(`[Groq] Response received, length=${text.length}`);

    return { text, provider: this.name, model };
  }
}
