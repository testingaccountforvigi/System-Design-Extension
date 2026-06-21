import { AIProvider, CompletionRequest, CompletionResponse } from './types';
import { Logger } from '../utils/logger';

const CLAUDE_API_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-sonnet-4-5';
const API_VERSION = '2023-06-01';

export class ClaudeProvider implements AIProvider {
  readonly name = 'claude';
  readonly defaultModel = DEFAULT_MODEL;

  constructor(
    private readonly apiKey: string,
    private readonly modelOverride?: string
  ) {}

  async generateCompletion(request: CompletionRequest): Promise<CompletionResponse> {
    const model = this.modelOverride || DEFAULT_MODEL;

    Logger.debug(`[Claude] Request to model=${model}, maxTokens=${request.maxTokens}`);

    const body: Record<string, unknown> = {
      model,
      max_tokens: request.maxTokens ?? 256,
      temperature: request.temperature ?? 0.2,
      messages: [{ role: 'user', content: request.prompt }],
    };

    if (request.systemPrompt) {
      body.system = request.systemPrompt;
    }

    const response = await fetch(CLAUDE_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Claude API error ${response.status}: ${error}`);
    }

    const data = (await response.json()) as {
      content: Array<{ type: string; text: string }>;
    };

    const text = data.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
      .trim();

    Logger.debug(`[Claude] Response received, length=${text.length}`);

    return { text, provider: this.name, model };
  }
}
