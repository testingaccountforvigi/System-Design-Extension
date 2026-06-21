import * as vscode from 'vscode';
import { createProvider } from './aiProviders/index';
import { SettingsManager } from './settingsManager';
import { PromptCache } from './utils/cache';
import { Logger } from './utils/logger';

const CONTEXT_LINES_BEFORE = 60;
const CONTEXT_LINES_AFTER  = 10;

const SYSTEM_PROMPT =
  'You are a code completion engine. ' +
  'Output ONLY the raw code that belongs at the cursor. ' +
  'Do not add any explanation, markdown fences, or comments. ' +
  'Do not repeat code that already exists before or after the cursor. ' +
  'Complete up to the end of the current statement, expression, or block.';

export class InlineCompletionProvider implements vscode.InlineCompletionItemProvider {
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private lastRequestId = 0;
  private noKeyNotified   = false;   // shows warning at most once per session
  private disabledNotified = false;  // shows "disabled" message at most once

  constructor(
    private readonly settingsManager: SettingsManager,
    private readonly cache: PromptCache
  ) {}

  provideInlineCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
    _context: vscode.InlineCompletionContext,
    token: vscode.CancellationToken
  ): Promise<vscode.InlineCompletionList | null> {
    return new Promise((resolve) => {
      if (this.debounceTimer) { clearTimeout(this.debounceTimer); }

      this.debounceTimer = setTimeout(async () => {
        if (token.isCancellationRequested) { resolve(null); return; }
        resolve(await this.fetchCompletion(document, position, token));
      }, this.settingsManager.getDebounceDelay());

      token.onCancellationRequested(() => {
        if (this.debounceTimer) { clearTimeout(this.debounceTimer); }
        resolve(null);
      });
    });
  }

  private async fetchCompletion(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken
  ): Promise<vscode.InlineCompletionList | null> {

    // Guard: feature disabled
    if (!this.settingsManager.isInlineSuggestionsEnabled()) {
      if (!this.disabledNotified) {
        this.disabledNotified = true;
        vscode.window.setStatusBarMessage(
          '$(zap-slash) AI inline suggestions disabled — use the sidebar toggle to re-enable.',
          4000
        );
      }
      return null;
    }
    this.disabledNotified = false;

    // Skip empty / whitespace-only lines — nothing useful to complete
    if (!document.lineAt(position.line).text.trim()) { return null; }

    const requestId = ++this.lastRequestId;

    try {
      const { prefix, suffix } = this.extractContext(document, position);
      const language = document.languageId;
      const prompt   = this.buildPrompt(prefix, suffix, language);

      // Cache hit
      const cached = this.cache.get(prompt);
      if (cached) {
        Logger.debug(`[Inline] Cache hit id=${requestId}`);
        return this.makeList(cached, position);
      }

      Logger.debug(`[Inline] Fetching id=${requestId} lang=${language}`);

      // Build provider — catches missing API key
      let provider;
      try {
        provider = await createProvider(this.settingsManager);
      } catch {
        if (!this.noKeyNotified) {
          this.noKeyNotified = true;
          vscode.window.showWarningMessage(
            'AI Assistant: No API key configured. Click ⚙ in the AI sidebar to add one.',
            'Open Sidebar'
          ).then((c) => {
            if (c === 'Open Sidebar') {
              vscode.commands.executeCommand('aiAssistant.chatView.focus');
            }
          });
        }
        return null;
      }
      this.noKeyNotified = false;

      const response = await provider.generateCompletion({
        prompt,
        systemPrompt: SYSTEM_PROMPT,
        maxTokens: this.settingsManager.getMaxTokens(),
        temperature: this.settingsManager.getTemperature(),
      });

      // Stale-response guard
      if (requestId !== this.lastRequestId || token.isCancellationRequested) {
        Logger.debug(`[Inline] Stale, discarding id=${requestId}`);
        return null;
      }

      const text = this.sanitise(response.text);
      if (!text) { return null; }

      this.cache.set(prompt, text);
      Logger.debug(`[Inline] Ready id=${requestId} len=${text.length}`);
      return this.makeList(text, position);

    } catch (err) {
      Logger.error(`[Inline] Failed id=${requestId}`, err);
      return null;
    }
  }

  private extractContext(
    document: vscode.TextDocument,
    position: vscode.Position
  ): { prefix: string; suffix: string } {
    const startLine = Math.max(0, position.line - CONTEXT_LINES_BEFORE);
    const endLine   = Math.min(document.lineCount - 1, position.line + CONTEXT_LINES_AFTER);
    const prefix = document.getText(new vscode.Range(new vscode.Position(startLine, 0), position));
    const suffix = document.getText(new vscode.Range(position,
      new vscode.Position(endLine, document.lineAt(endLine).text.length)));
    return { prefix, suffix };
  }

  private buildPrompt(prefix: string, suffix: string, language: string): string {
    // FIM (Fill-in-the-Middle) format understood by all major models
    return (
      `<fim_prefix>// Language: ${language}\n` +
      prefix +
      `<fim_suffix>` +
      suffix +
      `<fim_middle>`
    );
  }

  private sanitise(raw: string): string {
    let s = raw;
    s = s.replace(/^```[\w]*\r?\n?/m, '').replace(/\r?\n?```$/m, '');
    s = s.replace(/<fim_prefix>|<fim_suffix>|<fim_middle>/g, '');
    s = s.replace(/^(here is|here's|the completion[^:]*:)\s*/i, '');
    return s.trimEnd(); // preserve leading whitespace (indentation)
  }

  private makeList(text: string, position: vscode.Position): vscode.InlineCompletionList {
    return new vscode.InlineCompletionList([
      new vscode.InlineCompletionItem(text, new vscode.Range(position, position)),
    ]);
  }
}
