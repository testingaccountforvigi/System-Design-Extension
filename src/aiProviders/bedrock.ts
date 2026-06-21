import { AIProvider, CompletionRequest, CompletionResponse } from './types';
import { Logger } from '../utils/logger';

const DEFAULT_MODEL_ID = 'anthropic.claude-3-sonnet-20240229-v1:0';

/**
 * Amazon Bedrock provider using the AWS SDK.
 *
 * Credentials are resolved automatically from the standard AWS credential chain:
 *   1. Environment variables (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY)
 *   2. ~/.aws/credentials file
 *   3. IAM instance / task roles
 *
 * The API key stored in SecretStorage is used as the AWS Secret Access Key
 * when the user explicitly provides one; otherwise the chain above applies.
 */
export class BedrockProvider implements AIProvider {
  readonly name = 'bedrock';
  readonly defaultModel = DEFAULT_MODEL_ID;

  private region: string;
  private modelId: string;
  /** Optional explicit AWS access key + secret from settings */
  private awsCredentials?: { accessKeyId: string; secretAccessKey: string };

  constructor(options: {
    region?: string;
    modelId?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
  }) {
    this.region = options.region ?? 'us-east-1';
    this.modelId = options.modelId ?? DEFAULT_MODEL_ID;
    if (options.accessKeyId && options.secretAccessKey) {
      this.awsCredentials = {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      };
    }
  }

  async generateCompletion(request: CompletionRequest): Promise<CompletionResponse> {
    Logger.debug(
      `[Bedrock] Request to modelId=${this.modelId}, region=${this.region}, maxTokens=${request.maxTokens}`
    );

    // Dynamic import to avoid loading the SDK unless Bedrock is actually used.
    const { BedrockRuntimeClient, InvokeModelCommand } =
      await import('@aws-sdk/client-bedrock-runtime');

    const clientConfig: Record<string, unknown> = { region: this.region };
    if (this.awsCredentials) {
      clientConfig.credentials = this.awsCredentials;
    }

    const client = new BedrockRuntimeClient(clientConfig);

    // Build a Claude-compatible messages body (Bedrock uses the same format for Anthropic models)
    const requestBody: Record<string, unknown> = {
      anthropic_version: 'bedrock-2023-05-31',
      max_tokens: request.maxTokens ?? 256,
      temperature: request.temperature ?? 0.2,
      messages: [{ role: 'user', content: request.prompt }],
    };

    if (request.systemPrompt) {
      requestBody.system = request.systemPrompt;
    }

    const command = new InvokeModelCommand({
      modelId: this.modelId,
      body: JSON.stringify(requestBody),
      contentType: 'application/json',
      accept: 'application/json',
    });

    const sdkResponse = await client.send(command);
    const rawBody = new TextDecoder().decode(sdkResponse.body);
    const parsed = JSON.parse(rawBody) as {
      content: Array<{ type: string; text: string }>;
    };

    const text = parsed.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();

    Logger.debug(`[Bedrock] Response received, length=${text.length}`);

    return { text, provider: this.name, model: this.modelId };
  }
}
