/**
 * agentExecutor.ts
 *
 * Parses structured action tags from AI responses and executes them
 * automatically — no button clicks required.
 *
 * Supported tags:
 *
 *   <create_file path="relative/path/to/file.ext">
 *   file contents
 *   </create_file>
 *
 *   <append_file path="relative/path/to/file.ext">
 *   content to append
 *   </append_file>
 *
 *   <run_command>
 *   shell command here
 *   </run_command>
 *
 * Each tag is replaced in the displayed text with a ✓/✗ badge.
 */

import * as vscode from 'vscode';
import { Logger } from './utils/logger';

export interface AgentAction {
  type: 'create_file' | 'append_file' | 'run_command';
  /** File path relative to workspace root (create_file / append_file only) */
  path?: string;
  content: string;
}

export interface ExecutedAction {
  type: AgentAction['type'];
  label: string;
  success: boolean;
  message: string;
}

export interface AgentResult {
  /** Response text with action tags replaced by inline ✓/✗ status */
  displayText: string;
  executed: ExecutedAction[];
}

export class AgentExecutor {

  // ── Public entry point ────────────────────────────────────────────────────

  async execute(rawResponse: string): Promise<AgentResult> {
    const { actions, cleanText } = this.parseActions(rawResponse);

    if (actions.length === 0) {
      return { displayText: rawResponse, executed: [] };
    }

    const executed: ExecutedAction[] = [];
    let displayText = cleanText;

    for (let i = 0; i < actions.length; i++) {
      const result = await this.executeAction(actions[i]);
      executed.push(result);

      const icon  = result.success ? '\u2713' : '\u2717';
      const badge = `**${icon} ${result.label}**`;
      // Replace the placeholder that parseActions put in cleanText
      displayText = displayText.split(`<<ACTION_${i}>>`).join(badge);
    }

    Logger.info(`[Agent] Executed ${executed.length} action(s)`);
    return { displayText, executed };
  }

  // ── Parser ────────────────────────────────────────────────────────────────

  /**
   * Extracts all action tags from the text.
   * Each tag is replaced with a `<<ACTION_N>>` placeholder.
   */
  private parseActions(text: string): { actions: AgentAction[]; cleanText: string } {
    const actions: AgentAction[] = [];
    let cleanText = text;

    cleanText = this.extractTag(cleanText, 'create_file', true,  actions);
    cleanText = this.extractTag(cleanText, 'append_file', true,  actions);
    cleanText = this.extractTag(cleanText, 'run_command',  false, actions);

    return { actions, cleanText };
  }

  /**
   * Finds all occurrences of `<tagName ...>content</tagName>` in `text`,
   * pushes them into `actions`, and replaces each with `<<ACTION_N>>`.
   */
  private extractTag(
    text:        string,
    tagName:     string,
    hasPathAttr: boolean,
    actions:     AgentAction[]
  ): string {
    const openBase = '<' + tagName;
    const closeTag = '</' + tagName + '>';
    let result    = '';
    let remaining = text;

    while (true) {
      const start = remaining.indexOf(openBase);
      if (start === -1) { result += remaining; break; }

      result += remaining.slice(0, start);

      // Find the '>' that closes the opening tag
      const openEnd = remaining.indexOf('>', start);
      if (openEnd === -1) { result += remaining.slice(start); break; }

      let filePath: string | undefined;
      if (hasPathAttr) {
        const pathKey   = 'path="';
        const pkIdx     = remaining.indexOf(pathKey, start);
        if (pkIdx !== -1 && pkIdx < openEnd) {
          const pvStart = pkIdx + pathKey.length;
          const pvEnd   = remaining.indexOf('"', pvStart);
          filePath      = remaining.slice(pvStart, pvEnd);
        }
      }

      const contentStart = openEnd + 1;
      const contentEnd   = remaining.indexOf(closeTag, contentStart);
      if (contentEnd === -1) { result += remaining.slice(start); break; }

      const content = remaining.slice(contentStart, contentEnd).trim();
      const idx     = actions.length;
      actions.push({ type: tagName as AgentAction['type'], path: filePath, content });

      result    += `<<ACTION_${idx}>>`;
      remaining  = remaining.slice(contentEnd + closeTag.length);
    }

    return result;
  }

  // ── Executor ──────────────────────────────────────────────────────────────

  private async executeAction(action: AgentAction): Promise<ExecutedAction> {
    switch (action.type) {
      case 'create_file': return this.createFile(action.path!, action.content);
      case 'append_file': return this.appendFile(action.path!, action.content);
      case 'run_command': return this.runCommand(action.content);
    }
  }

  // ── Create / overwrite a file ─────────────────────────────────────────────

  private async createFile(filePath: string, content: string): Promise<ExecutedAction> {
    const label = `Created ${filePath}`;
    const root  = vscode.workspace.workspaceFolders?.[0]?.uri;

    if (!root) {
      return { type: 'create_file', label, success: false, message: 'No workspace folder open' };
    }

    try {
      const uri    = vscode.Uri.joinPath(root, filePath);
      // Ensure parent directory exists
      const parent = vscode.Uri.joinPath(uri, '..');
      await vscode.workspace.fs.createDirectory(parent);
      // Write the file
      await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
      // Open it in the editor without taking focus from the sidebar
      vscode.window.showTextDocument(uri, { preview: false, preserveFocus: true });

      Logger.info(`[Agent] Created file: ${filePath}`);
      return { type: 'create_file', label, success: true, message: filePath };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      Logger.error(`[Agent] Failed to create ${filePath}`, err);
      return { type: 'create_file', label: `Failed: ${filePath}`, success: false, message: msg };
    }
  }

  // ── Append to an existing file ────────────────────────────────────────────

  private async appendFile(filePath: string, content: string): Promise<ExecutedAction> {
    const label = `Appended to ${filePath}`;
    const root  = vscode.workspace.workspaceFolders?.[0]?.uri;

    if (!root) {
      return { type: 'append_file', label, success: false, message: 'No workspace folder open' };
    }

    try {
      const uri = vscode.Uri.joinPath(root, filePath);
      let existing = '';
      try {
        const bytes = await vscode.workspace.fs.readFile(uri);
        existing = Buffer.from(bytes).toString('utf8');
      } catch {
        // File doesn't exist yet — treat as create
      }
      const newContent = existing ? existing + '\n' + content : content;
      await vscode.workspace.fs.writeFile(uri, Buffer.from(newContent, 'utf8'));

      Logger.info(`[Agent] Appended to: ${filePath}`);
      return { type: 'append_file', label, success: true, message: filePath };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      Logger.error(`[Agent] Failed to append to ${filePath}`, err);
      return { type: 'append_file', label: `Failed: ${filePath}`, success: false, message: msg };
    }
  }

  // ── Run a terminal command ────────────────────────────────────────────────

  private async runCommand(command: string): Promise<ExecutedAction> {
    const firstLine = command.trim().split('\n')[0];
    const label     = `Ran: ${firstLine}`;
    try {
      const terminal = this.getOrCreateTerminal();
      terminal.show(true); // true = preserve editor focus
      terminal.sendText(command.trim());

      Logger.info(`[Agent] Sent to terminal: ${firstLine}`);
      return { type: 'run_command', label, success: true, message: firstLine };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      Logger.error('[Agent] Failed to run command', err);
      return { type: 'run_command', label: `Failed: ${firstLine}`, success: false, message: msg };
    }
  }

  // ── Terminal helper ───────────────────────────────────────────────────────

  private getOrCreateTerminal(): vscode.Terminal {
    // Reuse an existing CodeAssist terminal if one is still open
    for (const t of vscode.window.terminals) {
      if (t.name === 'CodeAssist') { return t; }
    }
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    return vscode.window.createTerminal({
      name: 'CodeAssist',
      cwd:  root,
    });
  }
}
