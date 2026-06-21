/**
 * Factory that creates the active AIProvider from VS Code settings + stored secrets.
 */
import * as vscode from 'vscode';
import { AIProvider } from './types';
import { OpenAIProvider } from './openai';
import { ClaudeProvider } from './claude';
import { GroqProvider } from './groq';
import { BedrockProvider } from './bedrock';
import { SettingsManager } from '../settingsManager';
import { Logger } from '../utils/logger';

export { AIProvider, CompletionRequest, CompletionResponse } from './types';

export async function createProvider(
  settingsManager: SettingsManager
): Promise<AIProvider> {
  const config = vscode.workspace.getConfiguration('aiAssistant');
  const providerName: string = config.get('provider') ?? 'claude';
  const modelOverride: string = config.get('model') ?? '';

  Logger.info(`[ProviderFactory] Creating provider: ${providerName}`);

  switch (providerName) {
    case 'openai': {
      const apiKey = await settingsManager.getApiKey('openai');
      if (!apiKey) {
        throw new Error(
          'OpenAI API key not set. Run "AI Assistant: Set API Key" to configure.'
        );
      }
      return new OpenAIProvider(apiKey, modelOverride || undefined);
    }

    case 'claude': {
      const apiKey = await settingsManager.getApiKey('claude');
      if (!apiKey) {
        throw new Error(
          'Anthropic API key not set. Run "AI Assistant: Set API Key" to configure.'
        );
      }
      return new ClaudeProvider(apiKey, modelOverride || undefined);
    }

    case 'groq': {
      const apiKey = await settingsManager.getApiKey('groq');
      if (!apiKey) {
        throw new Error(
          'Groq API key not set. Run "AI Assistant: Set API Key" to configure.'
        );
      }
      return new GroqProvider(apiKey, modelOverride || undefined);
    }

    case 'bedrock': {
      const region: string = config.get('bedrock.region') ?? 'us-east-1';
      const bedrockModelId: string =
        config.get('bedrock.modelId') ?? 'anthropic.claude-3-sonnet-20240229-v1:0';
      const accessKeyId = await settingsManager.getApiKey('bedrock_access_key');
      const secretAccessKey = await settingsManager.getApiKey('bedrock_secret_key');
      return new BedrockProvider({
        region,
        modelId: modelOverride || bedrockModelId,
        accessKeyId: accessKeyId ?? undefined,
        secretAccessKey: secretAccessKey ?? undefined,
      });
    }

    default:
      throw new Error(`Unknown provider: ${providerName}`);
  }
}
