import * as vscode from 'vscode';

/**
 * Centralised logger that writes to a dedicated VS Code Output Channel.
 * Log levels: DEBUG < INFO < WARN < ERROR
 *
 * Usage:
 *   Logger.init()          – call once in extension activation
 *   Logger.info('msg')
 *   Logger.debug('msg')    – only emitted when debug mode is on
 *   Logger.dispose()       – call in deactivate()
 */

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export class Logger {
  private static channel: vscode.OutputChannel | undefined;
  private static debugEnabled = false;

  static init(debugMode = false): void {
    Logger.channel = vscode.window.createOutputChannel('AI Coding Assistant');
    Logger.debugEnabled = debugMode;
    Logger.info('Logger initialised');
  }

  static setDebugMode(enabled: boolean): void {
    Logger.debugEnabled = enabled;
  }

  static debug(message: string): void {
    if (Logger.debugEnabled) {
      Logger.log('DEBUG', message);
    }
  }

  static info(message: string): void {
    Logger.log('INFO', message);
  }

  static warn(message: string): void {
    Logger.log('WARN', message);
  }

  static error(message: string, err?: unknown): void {
    const detail = err instanceof Error ? ` — ${err.message}` : '';
    Logger.log('ERROR', `${message}${detail}`);
    if (err instanceof Error && err.stack && Logger.debugEnabled) {
      Logger.channel?.appendLine(err.stack);
    }
  }

  static dispose(): void {
    Logger.channel?.dispose();
    Logger.channel = undefined;
  }

  // ── private ──────────────────────────────────────────────────────────────

  private static log(level: LogLevel, message: string): void {
    if (!Logger.channel) {
      return;
    }
    const timestamp = new Date().toISOString();
    Logger.channel.appendLine(`[${timestamp}] [${level.padEnd(5)}] ${message}`);
  }
}
