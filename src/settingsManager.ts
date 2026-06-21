import * as vscode from 'vscode';
import { Logger } from './utils/logger';

/**
 * Manages all persistent state for the extension:
 *  - API keys → VS Code SecretStorage (encrypted, per-machine)
 *  - Provider / model selection → workspace configuration
 *
 * SecretStorage keys follow the pattern:  aiAssistant.<providerName>.apiKey
 */

export type ProviderName = 'openai' | 'claude' | 'groq' | 'bedrock_access_key' | 'bedrock_secret_key';

export class SettingsManager {
  private readonly secrets: vscode.SecretStorage;

  constructor(context: vscode.ExtensionContext) {
    this.secrets = context.secrets;
  }

  // ── API Keys ──────────────────────────────────────────────────────────────

  async getApiKey(provider: ProviderName): Promise<string | undefined> {
    const key = this.secretKey(provider);
    const value = await this.secrets.get(key);
    Logger.debug(`[Settings] getApiKey(${provider}) → ${value ? '***set***' : 'not set'}`);
    return value;
  }

  async setApiKey(provider: ProviderName, apiKey: string): Promise<void> {
    await this.secrets.store(this.secretKey(provider), apiKey);
    Logger.info(`[Settings] API key saved for provider: ${provider}`);
  }

  async deleteApiKey(provider: ProviderName): Promise<void> {
    await this.secrets.delete(this.secretKey(provider));
    Logger.info(`[Settings] API key deleted for provider: ${provider}`);
  }

  // ── Provider / Model config ───────────────────────────────────────────────

  getActiveProvider(): string {
    return vscode.workspace.getConfiguration('aiAssistant').get<string>('provider') ?? 'groq';
  }

  async setActiveProvider(provider: string): Promise<void> {
    await vscode.workspace
      .getConfiguration('aiAssistant')
      .update('provider', provider, vscode.ConfigurationTarget.Global);
    Logger.info(`[Settings] Active provider set to: ${provider}`);
  }

  getModelOverride(): string {
    return vscode.workspace.getConfiguration('aiAssistant').get<string>('model') ?? '';
  }

  async setModelOverride(model: string): Promise<void> {
    await vscode.workspace
      .getConfiguration('aiAssistant')
      .update('model', model, vscode.ConfigurationTarget.Global);
    Logger.info(`[Settings] Model override set to: ${model || '(default)'}`);
  }

  getDebounceDelay(): number {
    return vscode.workspace.getConfiguration('aiAssistant').get<number>('debounceDelay') ?? 300;
  }

  getMaxTokens(): number {
    return vscode.workspace.getConfiguration('aiAssistant').get<number>('maxTokens') ?? 256;
  }

  getTemperature(): number {
    return vscode.workspace.getConfiguration('aiAssistant').get<number>('temperature') ?? 0.2;
  }

  isInlineSuggestionsEnabled(): boolean {
    return (
      vscode.workspace
        .getConfiguration('aiAssistant')
        .get<boolean>('inlineSuggestionsEnabled') ?? true
    );
  }

  // ── Interactive prompts ───────────────────────────────────────────────────

  /**
   * Show a QuickPick for provider selection and persist the result.
   */
  async promptSelectProvider(): Promise<void> {
    const items: vscode.QuickPickItem[] = [
      { label: 'claude',  description: 'Anthropic Claude (default: claude-sonnet-4-5)' },
      { label: 'openai',  description: 'OpenAI (default: gpt-4o)' },
      { label: 'groq',    description: 'Groq (default: llama-3.3-70b-versatile)' },
      { label: 'bedrock', description: 'Amazon Bedrock (uses AWS credential chain)' },
    ];

    const current = this.getActiveProvider();
    const picked = await vscode.window.showQuickPick(items, {
      title: 'AI Assistant — Select Provider',
      placeHolder: `Current: ${current}`,
    });

    if (picked) {
      await this.setActiveProvider(picked.label);
      vscode.window.showInformationMessage(`AI Assistant: Provider set to ${picked.label}`);
    }
  }

  /**
   * Show an InputBox for the API key of the currently active provider.
   * For Bedrock, prompts for Access Key ID and Secret Access Key separately.
   */
  async promptSetApiKey(): Promise<void> {
    const provider = this.getActiveProvider();

    if (provider === 'bedrock') {
      await this.promptBedrockCredentials();
      return;
    }

    const providerLabels: Record<string, string> = {
      openai: 'OpenAI',
      claude: 'Anthropic',
      groq: 'Groq',
    };

    const apiKey = await vscode.window.showInputBox({
      title: `${providerLabels[provider] ?? provider} API Key`,
      prompt: 'Paste your API key — it will be stored in VS Code SecretStorage',
      password: true,
      ignoreFocusOut: true,
      validateInput: (v) => (v.trim().length > 0 ? null : 'API key cannot be empty'),
    });

    if (apiKey) {
      await this.setApiKey(provider as ProviderName, apiKey.trim());
      vscode.window.showInformationMessage(
        `AI Assistant: API key saved for ${providerLabels[provider] ?? provider}`
      );
    }
  }

  // ── private ──────────────────────────────────────────────────────────────

  private secretKey(provider: ProviderName): string {
    return `aiAssistant.${provider}.apiKey`;
  }

  private async promptBedrockCredentials(): Promise<void> {
    const accessKeyId = await vscode.window.showInputBox({
      title: 'Amazon Bedrock — AWS Access Key ID',
      prompt: 'Leave blank to use ~/.aws/credentials or IAM role',
      password: false,
      ignoreFocusOut: true,
    });

    if (accessKeyId && accessKeyId.trim()) {
      const secretAccessKey = await vscode.window.showInputBox({
        title: 'Amazon Bedrock — AWS Secret Access Key',
        prompt: 'Required when providing an explicit Access Key ID',
        password: true,
        ignoreFocusOut: true,
        validateInput: (v) => (v.trim().length > 0 ? null : 'Secret key cannot be empty'),
      });

      if (secretAccessKey) {
        await this.setApiKey('bedrock_access_key', accessKeyId.trim());
        await this.setApiKey('bedrock_secret_key', secretAccessKey.trim());
        vscode.window.showInformationMessage('AI Assistant: Bedrock credentials saved');
      }
    } else {
      vscode.window.showInformationMessage(
        'AI Assistant: Bedrock will use the default AWS credential chain'
      );
    }
  }
}
