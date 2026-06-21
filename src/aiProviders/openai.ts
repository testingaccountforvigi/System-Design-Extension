import { AIProvider, CompletionRequest, CompletionResponse } from './types';
import { Logger } from '../utils/logger';

const OPENAI_API_URL = 'https://api.openai.com/v1/chat/completions';
const DEFAULT_MODEL = 'gpt-4o';

export class OpenAIProvider implements AIProvider {
  readonly name = 'openai';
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

    Logger.debug(`[OpenAI] Request to model=${model}, maxTokens=${request.maxTokens}`);

    const response = await fetch(OPENAI_API_URL, {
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
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`OpenAI API error ${response.status}: ${error}`);
    }

    const data = (await response.json()) as {
      choices: Array<{ message: { content: string } }>;
    };

    const text = data.choices[0]?.message?.content?.trim() ?? '';
    Logger.debug(`[OpenAI] Response received, length=${text.length}`);

    return { text, provider: this.name, model };
  }
}
