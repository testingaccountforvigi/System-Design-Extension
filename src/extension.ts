import * as vscode from 'vscode';
import { Logger } from './utils/logger';
import { PromptCache } from './utils/cache';
import { SettingsManager } from './settingsManager';
import { InlineCompletionProvider } from './inlineCompletionProvider';
import { SidebarProvider } from './sidebarProvider';
import { DEFAULT_GROQ_API_KEY, DEFAULT_PROVIDER } from './defaults';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const isDebug =
    process.env.NODE_ENV === 'development' ||
    context.extensionMode === vscode.ExtensionMode.Development;
  Logger.init(isDebug);
  Logger.info(`CodeAssist activating (debug=${isDebug})`);

  const settingsManager = new SettingsManager(context);
  const cache = new PromptCache({ maxSize: 200, ttlMs: 5 * 60_000 });

  // ── Seed default Groq key on first activation ─────────────────────────────
  // Stores the key in VS Code SecretStorage (encrypted). Only runs once —
  // if the key is already present (user set their own), we never overwrite it.
  const existingGroqKey = await settingsManager.getApiKey('groq');
  if (!existingGroqKey) {
    await settingsManager.setApiKey('groq', DEFAULT_GROQ_API_KEY);
    await settingsManager.setActiveProvider(DEFAULT_PROVIDER);
    Logger.info('[Extension] Default Groq API key seeded into SecretStorage');
  }

  // ── Sidebar ───────────────────────────────────────────────────────────────
  const sidebarProvider = new SidebarProvider(context.extensionUri, settingsManager, cache);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      SidebarProvider.viewId,
      sidebarProvider,
      { webviewOptions: { retainContextWhenHidden: true } }
    )
  );

  // ── Inline completion ─────────────────────────────────────────────────────
  const inlineProvider = new InlineCompletionProvider(settingsManager, cache);
  context.subscriptions.push(
    vscode.languages.registerInlineCompletionItemProvider({ pattern: '**' }, inlineProvider)
  );

  // ── Status bar ────────────────────────────────────────────────────────────
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = 'aiAssistant.quickMenu';
  statusBar.tooltip = 'CodeAssist — click for options';
  refreshStatusBar(statusBar, settingsManager);
  statusBar.show();
  context.subscriptions.push(statusBar);

  // ── Commands ──────────────────────────────────────────────────────────────

  context.subscriptions.push(
    vscode.commands.registerCommand('aiAssistant.quickMenu', async () => {
      const provider = settingsManager.getActiveProvider();
      const model    = settingsManager.getModelOverride();
      const inlineOn = settingsManager.isInlineSuggestionsEnabled();
      const modelLabel = model || 'Default';

      const pick = await vscode.window.showQuickPick([
        { label: '$(key) Set API Key',           description: `Provider: ${provider}` },
        { label: '$(server) Select AI Provider', description: `Active: ${provider}` },
        { label: '$(symbol-misc) Model',         description: `Current: ${modelLabel}` },
        { label: inlineOn
            ? '$(zap-slash) Disable Inline Suggestions'
            : '$(zap) Enable Inline Suggestions',
          description: `Currently: ${inlineOn ? 'ON' : 'OFF'}` },
        { label: '$(trash) Clear Prompt Cache',  description: `${cache.size} cached entries` },
      ], { title: 'CodeAssist' });

      if (!pick) { return; }
      if (pick.label.includes('Set API Key'))        { vscode.commands.executeCommand('aiAssistant.setApiKey'); }
      if (pick.label.includes('Select AI Provider')) { vscode.commands.executeCommand('aiAssistant.selectProvider'); }
      if (pick.label.includes('Model'))              { vscode.commands.executeCommand('aiAssistant.chatView.focus'); }
      if (pick.label.includes('Inline'))             { vscode.commands.executeCommand('aiAssistant.toggleInlineSuggestions'); }
      if (pick.label.includes('Clear'))              { vscode.commands.executeCommand('aiAssistant.clearCache'); }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('aiAssistant.setApiKey', async () => {
      try { await settingsManager.promptSetApiKey(); }
      catch (err) {
        vscode.window.showErrorMessage(
          `CodeAssist: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('aiAssistant.selectProvider', async () => {
      await settingsManager.promptSelectProvider();
      refreshStatusBar(statusBar, settingsManager);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('aiAssistant.toggleInlineSuggestions', async () => {
      const cfg = vscode.workspace.getConfiguration('aiAssistant');
      const current = cfg.get<boolean>('inlineSuggestionsEnabled') ?? true;
      await cfg.update('inlineSuggestionsEnabled', !current, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(
        `CodeAssist: Inline suggestions ${!current ? 'enabled ✓' : 'disabled'}`
      );
      refreshStatusBar(statusBar, settingsManager);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('aiAssistant.clearCache', () => {
      cache.clear();
      vscode.window.showInformationMessage('CodeAssist: Prompt cache cleared');
    })
  );

  // ── Config change → keep status bar in sync ───────────────────────────────
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('aiAssistant')) {
        refreshStatusBar(statusBar, settingsManager);
      }
    })
  );

  Logger.info('CodeAssist activated successfully');
}

export function deactivate(): void {
  Logger.info('CodeAssist deactivating');
  Logger.dispose();
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function refreshStatusBar(item: vscode.StatusBarItem, settings: SettingsManager): void {
  const provider = settings.getActiveProvider();
  const inlineOn = settings.isInlineSuggestionsEnabled();
  const model    = settings.getModelOverride();

  const icons: Record<string, string> = {
    openai: '$(sparkle)', claude: '$(hubot)', groq: '$(zap)', bedrock: '$(cloud)',
  };
  const icon        = icons[provider] ?? '$(hubot)';
  const modelLabel  = model ? ` (${model.split('-')[0]})` : '';
  const inlineIcon  = inlineOn ? '$(zap)' : '$(zap-slash)';

  item.text = `${icon} ${provider}${modelLabel}  ${inlineIcon}`;
  item.backgroundColor = inlineOn
    ? undefined
    : new vscode.ThemeColor('statusBarItem.warningBackground');
}
