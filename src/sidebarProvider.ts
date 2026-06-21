import * as vscode from 'vscode';
import * as path from 'path';
import { createProvider } from './aiProviders/index';
import { SettingsManager, ProviderName } from './settingsManager';
import { PromptCache } from './utils/cache';
import { Logger } from './utils/logger';
import { PROVIDER_MODELS } from './defaults';
import { AgentExecutor } from './agentExecutor';

type WebviewMessage =
  | { type: 'ready' }
  | { type: 'getStatus' }
  | { type: 'chat'; text: string }
  | { type: 'clearHistory' }
  | { type: 'saveSettings'; provider: string; apiKey: string; inlineEnabled: boolean; model: string }
  | { type: 'toggleInline'; enabled: boolean }
  | { type: 'insertCode'; code: string }
  | { type: 'createFile'; code: string; language: string }
  | { type: 'runInTerminal'; command: string };

const CHAT_SYSTEM_PROMPT = `You are CodeAssist, an expert AI coding assistant embedded in VS Code.

## Automatic Actions
When the user asks you to CREATE files, BUILD a project, WRITE code to disk, or RUN commands,
you MUST use the following XML action tags. The extension executes them automatically.

### Create or overwrite a file:
<create_file path="relative/path/from/workspace/root.ext">
full file contents here
</create_file>

### Append to an existing file:
<append_file path="relative/path/from/workspace/root.ext">
content to append
</append_file>

### Run a shell/terminal command:
<run_command>
command here
</run_command>

## Rules
1. Use action tags ONLY when the user explicitly asks to create files or run commands.
2. Paths are ALWAYS relative to the workspace root — never absolute.
3. You may include multiple action tags in a single response.
4. After the action tags, give a brief one-line summary of what you did.
5. Do NOT explain "how to create the file manually" when you are using action tags — just do it.
6. For regular explanations, code snippets, or examples → use normal \`\`\`lang code blocks.

## All other responses
- Be concise and direct.
- Use fenced code blocks with the correct language tag when showing code.
- Prefer idiomatic patterns for the language in use.`;

export class SidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = 'aiAssistant.chatView';
  private view?: vscode.WebviewView;
  private readonly agentExecutor = new AgentExecutor();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly settingsManager: SettingsManager,
    private readonly cache: PromptCache
  ) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _ctx: vscode.WebviewViewResolveContext,
    _tok: vscode.CancellationToken
  ): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'resources')],
    };
    webviewView.webview.html = this.getWebviewContent(getNonce());
    webviewView.webview.onDidReceiveMessage((msg: WebviewMessage) => this.handleMessage(msg));
    Logger.info('[Sidebar] Webview resolved');
  }

  postInfoMessage(text: string): void {
    this.view?.webview.postMessage({ type: 'response', text, provider: 'system', model: '' });
  }

  // ── Status ────────────────────────────────────────────────────────────────
  private async postStatus(): Promise<void> {
    const provider     = this.settingsManager.getActiveProvider();
    const hasApiKey    = !!(await this.settingsManager.getApiKey(provider as ProviderName));
    const inlineEnabled = this.settingsManager.isInlineSuggestionsEnabled();
    const currentModel  = this.settingsManager.getModelOverride();
    this.view?.webview.postMessage({ type: 'status', provider, hasApiKey, inlineEnabled, currentModel });
  }

  // ── Message router ────────────────────────────────────────────────────────
  private async handleMessage(message: WebviewMessage): Promise<void> {
    switch (message.type) {
      case 'ready':
      case 'getStatus':       await this.postStatus(); break;
      case 'saveSettings':    await this.handleSaveSettings(message); break;
      case 'toggleInline':    await this.handleToggleInline(message.enabled); break;
      case 'chat':            if (message.text) { await this.handleChatMessage(message.text); } break;
      case 'clearHistory':    Logger.info('[Sidebar] Chat cleared'); break;
      case 'insertCode':      await this.handleInsertCode(message.code); break;
      case 'createFile':      await this.handleCreateFile(message.code, message.language); break;
      case 'runInTerminal':   await this.handleRunInTerminal(message.command); break;
    }
  }

  // ── Settings ──────────────────────────────────────────────────────────────
  private async handleSaveSettings(msg: {
    provider: string; apiKey: string; inlineEnabled: boolean; model: string;
  }): Promise<void> {
    try {
      await this.settingsManager.setActiveProvider(msg.provider);
      if (msg.apiKey.trim()) {
        await this.settingsManager.setApiKey(msg.provider as ProviderName, msg.apiKey.trim());
      }
      await this.settingsManager.setModelOverride(msg.model);
      await vscode.workspace.getConfiguration('aiAssistant').update(
        'inlineSuggestionsEnabled', msg.inlineEnabled, vscode.ConfigurationTarget.Global
      );
      await this.postStatus();
      this.view?.webview.postMessage({ type: 'settingsSaved' });
    } catch (err) {
      Logger.error('[Sidebar] Save settings failed', err);
      this.view?.webview.postMessage({
        type: 'error',
        message: `Save failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  private async handleToggleInline(enabled: boolean): Promise<void> {
    await vscode.workspace.getConfiguration('aiAssistant').update(
      'inlineSuggestionsEnabled', enabled, vscode.ConfigurationTarget.Global
    );
    await this.postStatus();
  }

  // ── Code actions ──────────────────────────────────────────────────────────
  private async handleInsertCode(code: string): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('CodeAssist: Open a file in the editor first.');
      return;
    }
    await editor.edit((b) => b.insert(editor.selection.active, code));
    Logger.info('[Sidebar] Code inserted at cursor');
  }

  private async handleCreateFile(code: string, language: string): Promise<void> {
    const extMap: Record<string, string> = {
      typescript: 'ts', javascript: 'js', python: 'py', java: 'java', rust: 'rs',
      go: 'go', cpp: 'cpp', c: 'c', php: 'php', ruby: 'rb', swift: 'swift',
      kotlin: 'kt', css: 'css', html: 'html', json: 'json', yaml: 'yml',
      markdown: 'md', sql: 'sql', bash: 'sh', sh: 'sh', shell: 'sh',
    };
    const ext  = extMap[language.toLowerCase()] || 'txt';
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    const defaultUri = root
      ? vscode.Uri.joinPath(root, `generated.${ext}`)
      : undefined;

    const uri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { 'All Files': ['*'] },
      title: 'CodeAssist — Save Generated Code',
    });
    if (!uri) { return; }
    await vscode.workspace.fs.writeFile(uri, Buffer.from(code, 'utf8'));
    await vscode.window.showTextDocument(uri);
    Logger.info(`[Sidebar] File created: ${uri.fsPath}`);
  }

  private async handleRunInTerminal(command: string): Promise<void> {
    const terminal = vscode.window.activeTerminal
      ?? vscode.window.createTerminal({ name: 'CodeAssist' });
    terminal.show(true); // preserve editor focus
    terminal.sendText(command);
    Logger.info('[Sidebar] Command sent to terminal');
  }

  // ── Chat ──────────────────────────────────────────────────────────────────
  private async handleChatMessage(userText: string): Promise<void> {
    const prompt = this.buildChatPrompt(userText);
    const cached = this.cache.get(prompt);
    if (cached) {
      this.view?.webview.postMessage({
        type: 'response', text: cached,
        provider: this.settingsManager.getActiveProvider(), model: '(cached)',
      });
      return;
    }
    this.view?.webview.postMessage({ type: 'loading', value: true });
    try {
      const provider = await createProvider(this.settingsManager);
      Logger.info(`[Sidebar] Chat via ${provider.name}/${provider.defaultModel}`);

      const response = await provider.generateCompletion({
        prompt,
        systemPrompt: CHAT_SYSTEM_PROMPT,
        maxTokens: 4096,   // larger budget for file generation
        temperature: 0.4,
      });

      // ── Auto-execute any file/command actions in the response ─────────────
      const agentResult = await this.agentExecutor.execute(response.text);

      // Only cache if no actions were executed (actions change workspace state)
      if (agentResult.executed.length === 0) {
        this.cache.set(prompt, agentResult.displayText);
      }

      this.view?.webview.postMessage({
        type: 'response',
        text: agentResult.displayText,
        provider: response.provider,
        model: response.model,
      });
    } catch (err) {
      Logger.error('[Sidebar] Chat failed', err);
      this.view?.webview.postMessage({
        type: 'error', message: err instanceof Error ? err.message : 'Unknown error',
      });
    } finally {
      this.view?.webview.postMessage({ type: 'loading', value: false });
    }
  }

  private buildChatPrompt(userText: string): string {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { return userText; }
    const language = editor.document.languageId;
    const fileName = path.basename(editor.document.fileName);
    const sel      = editor.document.getText(editor.selection);
    if (sel.trim()) {
      return [`File: ${fileName} (${language})`, '', 'Selected code:', '```' + language, sel, '```', '', userText].join('\n');
    }
    const cur = editor.selection.active.line;
    const s = Math.max(0, cur - 50);
    const e = Math.min(editor.document.lineCount - 1, cur + 50);
    const ctx = editor.document.getText(
      new vscode.Range(new vscode.Position(s, 0),
        new vscode.Position(e, editor.document.lineAt(e).text.length))
    );
    return [`File: ${fileName} (${language}), cursor at line ${cur + 1}`,
      '', 'Code context:', '```' + language, ctx, '```', '', userText].join('\n');
  }

  // ── HTML assembly ─────────────────────────────────────────────────────────
  private getWebviewContent(nonce: string): string {
    return this.htmlHead(nonce) + this.htmlBody() + this.htmlScript(nonce);
  }

  /**
   * Generates the PROVIDER_MODELS object as a JavaScript source string.
   * Using a TypeScript method avoids all template-literal escaping issues.
   */
  private buildPModelsJs(): string {
    const lines: string[] = ['var PMODELS = {'];
    for (const [prov, models] of Object.entries(PROVIDER_MODELS)) {
      lines.push(`  ${prov}: [`);
      for (const m of models) {
        // Escape single quotes that may appear in labels
        const safeId    = m.id.replace(/'/g, "\\'");
        const safeLabel = m.label.replace(/'/g, "\\'");
        lines.push(`    { id: '${safeId}', label: '${safeLabel}' },`);
      }
      lines.push('  ],');
    }
    lines.push('};');
    return lines.join('\n');
  }

  private htmlHead(nonce: string): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';"/>
<title>CodeAssist</title>
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
body{font-family:var(--vscode-font-family,sans-serif);font-size:var(--vscode-font-size,13px);
  color:var(--vscode-foreground);background:var(--vscode-sideBar-background,var(--vscode-editor-background));
  display:flex;flex-direction:column;height:100vh;overflow:hidden}
/* Header */
#hdr{display:flex;align-items:center;justify-content:space-between;padding:7px 10px;
  border-bottom:1px solid var(--vscode-panel-border,#333);flex-shrink:0}
#hdr-title{font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:.06em}
.hdr-btns{display:flex;align-items:center;gap:5px}
.icon-btn{background:none;border:none;color:var(--vscode-icon-foreground,#888);
  cursor:pointer;padding:3px 5px;border-radius:4px;font-size:13px;line-height:1}
.icon-btn:hover{color:var(--vscode-foreground);background:var(--vscode-toolbar-hoverBackground,#ffffff18)}
#provider-badge{font-size:10px;padding:2px 7px;border-radius:10px;
  background:var(--vscode-badge-background,#4d4d4d);color:var(--vscode-badge-foreground,#fff);user-select:none}
#inline-pill{font-size:10px;padding:2px 7px;border-radius:10px;cursor:pointer;border:none;font-family:inherit}
#inline-pill.on{background:#1a5c1a;color:#9effb0}
#inline-pill.off{background:#5c1a1a;color:#ffb0b0}
/* Settings panel */
#settings-panel{flex-shrink:0;overflow:hidden;max-height:0;
  transition:max-height .25s ease;border-bottom:1px solid transparent}
#settings-panel.open{max-height:340px;border-bottom-color:var(--vscode-panel-border,#333)}
.s-inner{padding:10px 12px;display:flex;flex-direction:column;gap:8px}
.s-sect{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;
  color:var(--vscode-descriptionForeground,#888);padding-bottom:4px;
  border-bottom:1px solid var(--vscode-panel-border,#222)}
.field{display:flex;flex-direction:column;gap:3px}
.field label{font-size:11px;color:var(--vscode-descriptionForeground,#888)}
.field select,.field input{background:var(--vscode-input-background,#3c3c3c);
  color:var(--vscode-input-foreground,#ccc);border:1px solid var(--vscode-input-border,#555);
  border-radius:4px;padding:5px 8px;font-size:12px;font-family:inherit;outline:none;width:100%}
.field select:focus,.field input:focus{border-color:var(--vscode-focusBorder,#007acc)}
.key-row{display:flex;gap:5px}
.key-row input{flex:1}
.eye-btn{background:var(--vscode-input-background,#3c3c3c);border:1px solid var(--vscode-input-border,#555);
  color:var(--vscode-input-foreground);border-radius:4px;padding:0 8px;cursor:pointer;font-size:12px}
.eye-btn:hover{border-color:var(--vscode-focusBorder,#007acc)}
.key-status{font-size:11px;margin-top:1px;min-height:14px}
.key-status.ok{color:#4caf50}.key-status.warn{color:#ff9800}
.tog-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.tog-row span{font-size:12px}
.switch{position:relative;display:inline-block;width:36px;height:20px;flex-shrink:0}
.switch input{opacity:0;width:0;height:0}
.slider{position:absolute;cursor:pointer;inset:0;background:#555;border-radius:20px;transition:.2s}
.slider:before{content:'';position:absolute;height:14px;width:14px;left:3px;bottom:3px;
  background:#fff;border-radius:50%;transition:.2s}
input:checked+.slider{background:var(--vscode-button-background,#0e639c)}
input:checked+.slider:before{transform:translateX(16px)}
.save-row{display:flex;align-items:center;justify-content:space-between}
.btn-p{background:var(--vscode-button-background,#0e639c);color:var(--vscode-button-foreground,#fff);
  border:none;border-radius:4px;padding:5px 14px;font-size:12px;font-weight:600;cursor:pointer}
.btn-p:hover:not(:disabled){background:var(--vscode-button-hoverBackground,#1177bb)}
.btn-p:disabled{opacity:.5;cursor:not-allowed}
#save-msg{font-size:11px;color:#4caf50;opacity:0;transition:opacity .3s}
#save-msg.show{opacity:1}
/* Messages */
#messages{flex:1;overflow-y:auto;padding:10px 12px 4px;display:flex;
  flex-direction:column;gap:10px;scroll-behavior:smooth}
.msg{display:flex;flex-direction:column;gap:3px;animation:fi .15s ease}
@keyframes fi{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:translateY(0)}}
.msg-role{font-size:10px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;opacity:.55}
.msg.user .msg-role{color:var(--vscode-terminal-ansiBlue,#5fa8d3)}
.msg.assistant .msg-role{color:var(--vscode-terminal-ansiGreen,#4caf50)}
.msg.error .msg-role{color:var(--vscode-errorForeground,#f44)}
.msg-body{line-height:1.55;word-break:break-word;white-space:pre-wrap}
.msg.user .msg-body{background:var(--vscode-input-background,#2d2d2d);padding:7px 10px;
  border-radius:6px;border-left:2px solid var(--vscode-terminal-ansiBlue,#5fa8d3)}
.msg.error .msg-body{background:var(--vscode-inputValidation-errorBackground,#5a1d1d);
  color:var(--vscode-errorForeground,#f44);padding:7px 10px;border-radius:6px;
  border-left:2px solid var(--vscode-errorForeground,#f44)}
/* Code blocks with action buttons */
.cbw{margin:5px 0;border-radius:5px;overflow:hidden;border:1px solid var(--vscode-panel-border,#333)}
.cbh{display:flex;align-items:center;justify-content:space-between;
  background:var(--vscode-editor-lineHighlightBackground,#2a2d2e);padding:3px 8px}
.cbl{font-size:10px;color:var(--vscode-descriptionForeground,#888);font-family:var(--vscode-editor-font-family,monospace)}
.cba{display:flex;gap:3px}
.act{background:none;border:1px solid var(--vscode-panel-border,#444);
  color:var(--vscode-descriptionForeground,#888);border-radius:3px;
  padding:1px 7px;font-size:10px;cursor:pointer;transition:all .15s;line-height:1.6}
.act:hover{border-color:var(--vscode-focusBorder,#007acc);color:var(--vscode-foreground)}
.act.run{color:#4ec9b0;border-color:#4ec9b050}.act.run:hover{background:#4ec9b015}
.act.ins{color:var(--vscode-terminal-ansiBlue,#5fa8d3);border-color:currentColor}
.act.ins:hover{background:#5fa8d315}
.act.crf{color:var(--vscode-terminal-ansiYellow,#dcdcaa);border-color:currentColor}
.act.crf:hover{background:#dcdcaa15}
.cbw pre{margin:0;border-radius:0;border:none;background:var(--vscode-textCodeBlock-background,#1e1e1e);
  padding:9px 12px;overflow-x:auto}
.cbw pre code{font-family:var(--vscode-editor-font-family,monospace);
  font-size:var(--vscode-editor-font-size,12px)}
.msg-body p code{font-family:var(--vscode-editor-font-family,monospace);
  background:var(--vscode-textCodeBlock-background,#1e1e1e);padding:1px 5px;
  border-radius:3px;font-size:.9em}
#empty-state{display:flex;flex-direction:column;align-items:center;justify-content:center;
  flex:1;gap:6px;color:var(--vscode-descriptionForeground,#666);text-align:center;padding:20px}
#empty-state .ei{font-size:28px;opacity:.35}
#empty-state p{font-size:11px;line-height:1.6}
/* Loading */
#loading{display:none;align-items:center;gap:8px;padding:5px 12px;
  color:var(--vscode-descriptionForeground,#888);font-size:11px;flex-shrink:0}
#loading.on{display:flex}
.dots span{width:5px;height:5px;border-radius:50%;display:inline-block;
  background:var(--vscode-terminal-ansiGreen,#4caf50);animation:bl 1.2s infinite both}
.dots span:nth-child(2){animation-delay:.2s}.dots span:nth-child(3){animation-delay:.4s}
@keyframes bl{0%,80%,100%{opacity:.2}40%{opacity:1}}
/* Input area */
#input-area{padding:8px 10px 10px;border-top:1px solid var(--vscode-panel-border,#333);
  display:flex;flex-direction:column;gap:5px;flex-shrink:0}
#prompt{width:100%;min-height:58px;max-height:160px;resize:vertical;
  background:var(--vscode-input-background,#3c3c3c);color:var(--vscode-input-foreground,#ccc);
  border:1px solid var(--vscode-input-border,#555);border-radius:5px;
  padding:7px 10px;font-family:inherit;font-size:inherit;line-height:1.5;outline:none}
#prompt:focus{border-color:var(--vscode-focusBorder,#007acc)}
#prompt::placeholder{color:var(--vscode-input-placeholderForeground,#666)}
.input-row{display:flex;align-items:center;justify-content:space-between}
.hint{font-size:10px;color:var(--vscode-descriptionForeground,#666)}
#send{background:var(--vscode-button-background,#0e639c);color:var(--vscode-button-foreground,#fff);
  border:none;border-radius:4px;padding:5px 14px;font-size:12px;font-weight:600;cursor:pointer}
#send:hover:not(:disabled){background:var(--vscode-button-hoverBackground,#1177bb)}
#send:disabled{opacity:.4;cursor:not-allowed}
</style>
</head>`;
  }

  private htmlBody(): string {
    return `
<body>
<div id="hdr">
  <span id="hdr-title">&#x26A1; CodeAssist</span>
  <div class="hdr-btns">
    <button id="inline-pill" class="on" title="Toggle inline suggestions">Inline: ON</button>
    <span id="provider-badge">groq</span>
    <button class="icon-btn" id="settings-btn" title="Settings">&#9881;</button>
    <button class="icon-btn" id="clear-btn" title="Clear chat">&#10006;</button>
  </div>
</div>

<div id="settings-panel">
  <div class="s-inner">
    <div class="s-sect">Configuration</div>
    <div class="field">
      <label for="sel-provider">Provider</label>
      <select id="sel-provider">
        <option value="groq">Groq</option>
        <option value="openai">OpenAI</option>
        <option value="claude">Anthropic Claude</option>
        <option value="bedrock">Amazon Bedrock</option>
      </select>
    </div>
    <div class="field">
      <label for="sel-model">Model</label>
      <select id="sel-model">
        <option value="">Default - LLaMA 3.3 70B</option>
      </select>
    </div>
    <div class="field">
      <label for="api-key-input">API Key <small style="font-weight:normal;font-style:italic">(SecretStorage)</small></label>
      <div class="key-row">
        <input type="password" id="api-key-input" placeholder="Paste your API key"/>
        <button class="eye-btn" id="eye-btn" title="Show/hide">&#128065;</button>
      </div>
      <div class="key-status warn" id="key-status">&#9888; Checking...</div>
    </div>
    <div class="tog-row">
      <span>Inline suggestions (ghost text)</span>
      <label class="switch">
        <input type="checkbox" id="inline-toggle" checked/>
        <span class="slider"></span>
      </label>
    </div>
    <div class="save-row">
      <button class="btn-p" id="save-btn">Save Settings</button>
      <span id="save-msg">&#10003; Saved!</span>
    </div>
  </div>
</div>

<div id="messages" role="log" aria-live="polite">
  <div id="empty-state">
    <div class="ei">&#x26A1;</div>
    <p>Ask anything about your code.<br/>
    Selected text in the editor is sent as context.<br/><br/>
    Click &#9881; to configure your API key and model.</p>
  </div>
</div>

<div id="loading">
  <div class="dots"><span></span><span></span><span></span></div>
  <span>Thinking&#8230;</span>
</div>

<div id="input-area">
  <textarea id="prompt" rows="3"
    placeholder="Ask about your code&#8230; (Enter to send, Shift+Enter for newline)"
    aria-label="Chat input" spellcheck="true"></textarea>
  <div class="input-row">
    <span class="hint">Enter &#8594; send &nbsp;&#183;&nbsp; Shift+Enter &#8594; newline</span>
    <button id="send" aria-label="Send">Send &#9658;</button>
  </div>
</div>
</body>`;
  }

  private htmlScript(nonce: string): string {
    // PMODELS is injected via TypeScript so we avoid backtick/escape issues
    const pmodelsJs = this.buildPModelsJs();

    return `<script nonce="${nonce}">
var vscode = acquireVsCodeApi();
function $(id) { return document.getElementById(id); }

// DOM refs
var messagesEl  = $('messages'),  emptyState  = $('empty-state');
var promptEl    = $('prompt'),    sendBtn     = $('send');
var loadingEl   = $('loading'),   settingsBtn = $('settings-btn');
var settingsPanel = $('settings-panel'), clearBtn = $('clear-btn');
var providerBadge = $('provider-badge'), inlinePill = $('inline-pill');
var selProvider = $('sel-provider'), selModel = $('sel-model');
var apiKeyInput = $('api-key-input'), eyeBtn = $('eye-btn');
var keyStatus   = $('key-status'),  inlineToggle = $('inline-toggle');
var saveBtn     = $('save-btn'),    saveMsg = $('save-msg');

var isLoading = false;
var settingsOpen = false;
var editingSettings = false; // prevents status from snapping provider back
var cbId = 0;               // code-block counter for unique IDs

${pmodelsJs}

// ── Model dropdown population ─────────────────────────────────────────────
function populateModels(provider, selectedModel) {
  var models = PMODELS[provider] || [{ id: '', label: 'Default' }];
  selModel.innerHTML = '';
  for (var i = 0; i < models.length; i++) {
    var opt = document.createElement('option');
    opt.value = models[i].id;
    opt.textContent = models[i].label;
    selModel.appendChild(opt);
  }
  selModel.value = selectedModel || '';
  // Fallback to default option if selectedModel not in list
  if (selModel.value !== (selectedModel || '')) { selModel.value = ''; }
}

// ── Settings panel toggle ─────────────────────────────────────────────────
settingsBtn.addEventListener('click', function() {
  settingsOpen = !settingsOpen;
  settingsPanel.classList.toggle('open', settingsOpen);
  settingsBtn.style.color = settingsOpen ? 'var(--vscode-focusBorder,#007acc)' : '';
  if (settingsOpen) { editingSettings = false; vscode.postMessage({ type: 'getStatus' }); }
});

// ── Provider change: update model dropdown locally, mark editing ──────────
selProvider.addEventListener('change', function() {
  editingSettings = true;
  populateModels(selProvider.value, '');
  apiKeyInput.value = '';
  keyStatus.textContent = 'Enter API key for ' + selProvider.options[selProvider.selectedIndex].text;
  keyStatus.className = 'key-status warn';
});

// ── Show / hide API key ───────────────────────────────────────────────────
eyeBtn.addEventListener('click', function() {
  var isPass = apiKeyInput.type === 'password';
  apiKeyInput.type = isPass ? 'text' : 'password';
  eyeBtn.innerHTML = isPass ? '&#x1F648;' : '&#x1F441;';
});

// ── Inline pill toggle ────────────────────────────────────────────────────
inlinePill.addEventListener('click', function() {
  var newVal = !inlineToggle.checked;
  inlineToggle.checked = newVal;
  vscode.postMessage({ type: 'toggleInline', enabled: newVal });
});

// ── Save settings ─────────────────────────────────────────────────────────
saveBtn.addEventListener('click', function() {
  var apiKey = apiKeyInput.value.trim();
  if (!apiKey && keyStatus.classList.contains('warn')) {
    keyStatus.textContent = 'Please enter an API key first';
    apiKeyInput.focus(); return;
  }
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';
  editingSettings = false;
  vscode.postMessage({
    type: 'saveSettings',
    provider: selProvider.value,
    apiKey: apiKey,
    inlineEnabled: inlineToggle.checked,
    model: selModel.value
  });
});

// ── Chat send ─────────────────────────────────────────────────────────────
function sendMessage() {
  var text = promptEl.value.trim();
  if (!text || isLoading) { return; }
  appendMessage('user', text, null);
  promptEl.value = '';
  promptEl.style.height = '';
  vscode.postMessage({ type: 'chat', text: text });
}
promptEl.addEventListener('keydown', function(e) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
});
promptEl.addEventListener('input', function() {
  promptEl.style.height = 'auto';
  promptEl.style.height = Math.min(promptEl.scrollHeight, 160) + 'px';
});
sendBtn.addEventListener('click', sendMessage);

// ── Clear chat ────────────────────────────────────────────────────────────
clearBtn.addEventListener('click', function() {
  var children = Array.from(messagesEl.children);
  for (var i = 0; i < children.length; i++) {
    if (children[i].id !== 'empty-state') { messagesEl.removeChild(children[i]); }
  }
  emptyState.style.display = '';
  vscode.postMessage({ type: 'clearHistory' });
});

// ── Append a message bubble ───────────────────────────────────────────────
function appendMessage(role, text, meta) {
  emptyState.style.display = 'none';
  var wrap = document.createElement('div');
  wrap.className = 'msg ' + role;
  var roleEl = document.createElement('div');
  roleEl.className = 'msg-role';
  if (role === 'user') { roleEl.textContent = 'You'; }
  else if (role === 'error') { roleEl.textContent = 'Error'; }
  else {
    var modelSuffix = meta && meta.model && meta.model !== '(cached)' ? ' / ' + meta.model : '';
    roleEl.textContent = 'CodeAssist' + (meta ? ' \u00b7 ' + meta.provider + modelSuffix : '');
  }
  var body = document.createElement('div');
  body.className = 'msg-body';
  if (role === 'assistant') { body.innerHTML = renderMarkdown(text); }
  else { body.textContent = text; }
  wrap.appendChild(roleEl);
  wrap.appendChild(body);
  messagesEl.appendChild(wrap);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// ── HTML escape ───────────────────────────────────────────────────────────
function esc(s) {
  return s.split('&').join('&amp;').split('<').join('&lt;').split('>').join('&gt;').split('"').join('&quot;');
}

// ── Markdown renderer (split-based — no regex, safe in template literals) ─
function renderMarkdown(raw) {
  var segs = raw.split('\`\`\`');
  var html = '';
  for (var i = 0; i < segs.length; i++) {
    if (i % 2 === 0) {
      var t = esc(segs[i]);
      t = t.split('\\n\\n').join('</p><p>');
      t = t.split('\\n').join('<br>');
      if (t.trim()) { html += '<p>' + t + '</p>'; }
    } else {
      var nlIdx = segs[i].indexOf('\\n');
      var lang  = nlIdx >= 0 ? segs[i].slice(0, nlIdx).trim().toLowerCase() : '';
      var code  = nlIdx >= 0 ? segs[i].slice(nlIdx + 1) : segs[i];
      while (code.length > 0) {
        var last = code[code.length - 1];
        if (last === '\\n' || last === '\\r' || last === ' ') { code = code.slice(0, -1); }
        else { break; }
      }
      html += buildCodeBlock(lang, esc(code));
    }
  }
  return html;
}

// ── Code block with action buttons ───────────────────────────────────────
function buildCodeBlock(lang, escapedCode) {
  var id = 'cb' + (++cbId);
  var isShell = ['bash','sh','zsh','shell','cmd','powershell','ps1','batch','terminal'].indexOf(lang) >= 0;
  var acts = '';
  if (isShell) {
    acts += '<button class="act run" data-bid="' + id + '">&#9654; Run</button>';
  } else {
    acts += '<button class="act ins" data-bid="' + id + '">&#8600; Insert</button>';
    acts += '<button class="act crf" data-bid="' + id + '" data-lang="' + lang + '">&#128196; File</button>';
  }
  acts += '<button class="act cpy" data-bid="' + id + '">Copy</button>';
  return '<div class="cbw" id="' + id + '">'
    + '<div class="cbh"><span class="cbl">' + (lang || 'code') + '</span>'
    + '<div class="cba">' + acts + '</div></div>'
    + '<pre><code>' + escapedCode + '</code></pre></div>';
}

// ── Code action event delegation ──────────────────────────────────────────
messagesEl.addEventListener('click', function(e) {
  var btn = e.target && e.target.closest ? e.target.closest('.act') : null;
  if (!btn) { return; }
  var bid   = btn.getAttribute('data-bid');
  var block = document.getElementById(bid);
  if (!block) { return; }
  var codeEl = block.querySelector('code');
  var code   = codeEl ? codeEl.innerText : '';

  if (btn.classList.contains('run')) {
    vscode.postMessage({ type: 'runInTerminal', command: code });
    btn.textContent = 'Sent!';
    setTimeout(function() { btn.innerHTML = '&#9654; Run'; }, 1500);
  } else if (btn.classList.contains('ins')) {
    vscode.postMessage({ type: 'insertCode', code: code });
    btn.textContent = 'Inserted!';
    setTimeout(function() { btn.innerHTML = '&#8600; Insert'; }, 1500);
  } else if (btn.classList.contains('crf')) {
    var lang = btn.getAttribute('data-lang') || '';
    vscode.postMessage({ type: 'createFile', code: code, language: lang });
    btn.textContent = 'Saving...';
  } else if (btn.classList.contains('cpy')) {
    navigator.clipboard.writeText(code).then(function() {
      btn.textContent = 'Copied!';
      setTimeout(function() { btn.textContent = 'Copy'; }, 1500);
    });
  }
});


// ── Extension → Webview messages ──────────────────────────────────────────
window.addEventListener('message', function(event) {
  var data = event.data;
  switch (data.type) {

    case 'loading':
      isLoading = data.value;
      loadingEl.classList.toggle('on', data.value);
      sendBtn.disabled   = data.value;
      promptEl.disabled  = data.value;
      break;

    case 'response':
      appendMessage('assistant', data.text, { provider: data.provider, model: data.model });
      break;

    case 'error':
      appendMessage('error', data.message, null);
      break;

    case 'status':
      // Only snap dropdowns when the user isn't actively editing them
      if (!editingSettings) {
        selProvider.value = data.provider;
        populateModels(data.provider, data.currentModel);
      }
      providerBadge.textContent = data.provider;

      if (data.hasApiKey) {
        keyStatus.textContent = '\\u2713 API key saved for ' + data.provider;
        keyStatus.className = 'key-status ok';
        apiKeyInput.placeholder = 'Leave blank to keep existing key';
      } else {
        keyStatus.textContent = '\\u26a0 No API key saved \\u2014 paste one below';
        keyStatus.className = 'key-status warn';
        apiKeyInput.placeholder = 'Paste your API key here';
        if (!settingsOpen) {
          settingsOpen = true;
          settingsPanel.classList.add('open');
          settingsBtn.style.color = 'var(--vscode-focusBorder,#007acc)';
        }
      }

      inlineToggle.checked = data.inlineEnabled;
      inlinePill.textContent = 'Inline: ' + (data.inlineEnabled ? 'ON' : 'OFF');
      if (data.inlineEnabled) {
        inlinePill.style.cssText = 'background:#1a5c1a;color:#9effb0';
      } else {
        inlinePill.style.cssText = 'background:#5c1a1a;color:#ffb0b0';
      }
      break;

    case 'settingsSaved':
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save Settings';
      saveMsg.classList.add('show');
      setTimeout(function() { saveMsg.classList.remove('show'); }, 2500);
      setTimeout(function() {
        settingsOpen = false;
        settingsPanel.classList.remove('open');
        settingsBtn.style.color = '';
      }, 1000);
      break;
  }
});

// ── Boot ──────────────────────────────────────────────────────────────────
vscode.postMessage({ type: 'ready' });
promptEl.focus();
</script>
</html>`;
  }
}

function getNonce(): string {
  const c = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let n = '';
  for (let i = 0; i < 32; i++) { n += c[Math.floor(Math.random() * c.length)]; }
  return n;
}
