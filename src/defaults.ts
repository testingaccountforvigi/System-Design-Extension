/**
 * defaults.ts — Static configuration for CodeAssist.
 *
 * The DEFAULT_GROQ_API_KEY is seeded into VS Code SecretStorage on the
 * first activation. It is never written to disk in plain text after that.
 * Remove or rotate this key before sharing / publishing the extension.
 */

export const DEFAULT_PROVIDER      = 'groq';
export const DEFAULT_GROQ_API_KEY  = 'default';

/** Canonical default model IDs (used when aiAssistant.model is empty) */
export const DEFAULT_MODELS: Record<string, string> = {
  groq:    'llama-3.3-70b-versatile',
  openai:  'gpt-4o',
  claude:  'claude-sonnet-4-5',
  bedrock: 'anthropic.claude-3-sonnet-20240229-v1:0',
};

export interface ModelOption {
  /** Empty string means "use the provider default" */
  id: string;
  label: string;
}

/**
 * Selectable models per provider.
 * The FIRST entry always has id='' and represents the provider default.
 * Subsequent entries are explicit overrides the user can choose.
 */
export const PROVIDER_MODELS: Record<string, ModelOption[]> = {
  groq: [
    { id: '',                               label: 'Default - LLaMA 3.3 70B'    },
    { id: 'llama-3.1-70b-versatile',        label: 'LLaMA 3.1 70B'             },
    { id: 'llama-3.1-8b-instant',           label: 'LLaMA 3.1 8B Instant'      },
    { id: 'mixtral-8x7b-32768',             label: 'Mixtral 8x7B'              },
    { id: 'gemma2-9b-it',                   label: 'Gemma 2 9B'                },
    { id: 'deepseek-r1-distill-llama-70b',  label: 'DeepSeek R1 70B'           },
  ],
  openai: [
    { id: '',              label: 'Default - GPT-4o'    },
    { id: 'gpt-4o-mini',   label: 'GPT-4o Mini'         },
    { id: 'gpt-4-turbo',   label: 'GPT-4 Turbo'         },
    { id: 'gpt-3.5-turbo', label: 'GPT-3.5 Turbo'       },
    { id: 'o1-preview',    label: 'o1 Preview'           },
    { id: 'o1-mini',       label: 'o1 Mini'              },
  ],
  claude: [
    { id: '',                          label: 'Default - Claude Sonnet 4.5' },
    { id: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku'           },
    { id: 'claude-3-opus-20240229',    label: 'Claude 3 Opus'              },
    { id: 'claude-3-sonnet-20240229',  label: 'Claude 3 Sonnet'            },
  ],
  bedrock: [
    { id: '',                                            label: 'Default - Claude 3 Sonnet' },
    { id: 'anthropic.claude-3-haiku-20240307-v1:0',     label: 'Claude 3 Haiku'            },
    { id: 'amazon.titan-text-express-v1',               label: 'Amazon Titan Express'       },
  ],
};
