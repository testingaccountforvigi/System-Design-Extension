/**
 * Shared types and interfaces for all AI providers.
 */

export interface CompletionRequest {
  /** The full prompt to send to the model */
  prompt: string;
  /** Maximum tokens to generate */
  maxTokens?: number;
  /** Sampling temperature (0–1) */
  temperature?: number;
  /** Optional system instruction */
  systemPrompt?: string;
}

export interface CompletionResponse {
  /** Generated text */
  text: string;
  /** Provider that served the response */
  provider: string;
  /** Model used */
  model: string;
}

export interface AIProvider {
  readonly name: string;
  readonly defaultModel: string;
  generateCompletion(request: CompletionRequest): Promise<CompletionResponse>;
}
