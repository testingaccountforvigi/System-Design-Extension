# System Design — AI Coding Assistant

This document explains the architecture decisions and runtime behaviour of the extension.

---

## 1. Real-Time Inline Suggestions

### How they work end-to-end

```
User types a character
        │
        ▼
VS Code calls InlineCompletionProvider.provideInlineCompletionItems()
        │
        ▼
Debounce timer reset (default 300 ms)
        │  [user keeps typing → timer resets again]
        │  [user pauses → timer fires]
        ▼
buildContext() — extract prefix (≤50 lines above cursor)
               + suffix (≤10 lines below cursor)
        │
        ▼
buildPrompt() — wrap in FIM (Fill-in-the-Middle) template
        │
        ▼
PromptCache.get(prompt) ──hit──► return cached InlineCompletionItem
        │ miss
        ▼
createProvider() — instantiate the active AIProvider
        │
        ▼
provider.generateCompletion({ prompt, systemPrompt, maxTokens, temperature })
        │
        ▼
sanitiseCompletion() — strip markdown fences the model sometimes adds
        │
        ▼
PromptCache.set(prompt, text)
        │
        ▼
return InlineCompletionList([InlineCompletionItem(text, range)])
        │
        ▼
VS Code renders ghost text at cursor position
        │
User presses TAB ──────────────► text inserted into document
User keeps typing ─────────────► ghost text dismissed
```

### Stale-response guard

Each call to `fetchCompletion` records a monotonic `requestId`. When the
network response arrives, the provider checks whether `requestId ===
this.lastRequestId`. If a newer request was made while the previous one was
in-flight, the stale response is silently discarded and `null` is returned.

---

## 2. Debounce Mechanism

The debounce is implemented with a plain `setTimeout` / `clearTimeout` pair
inside `provideInlineCompletionItems`:

```
provideInlineCompletionItems called
  │  clear existing timer
  │  set new timer (debounceDelay ms)
  │                         ┌─────────────────────────────────────┐
  │  [typing again?] ───────►  timer cleared, new timer started   │
  │                         └─────────────────────────────────────┘
  │  [pause > debounceDelay ms]
  ▼
fetchCompletion() executes API call
```

The `CancellationToken` supplied by VS Code is also wired up: if VS Code
cancels the request (e.g. cursor moved away) before the timer fires, the
timer is cleared immediately and `null` is returned.

The delay is configurable via `aiAssistant.debounceDelay` (100–2000 ms,
default 300 ms).

---

## 3. Context Sent to the LLM

### Inline completions (FIM prompt)

```
Language: <languageId>

// === CODE BEFORE CURSOR ===
<up to 50 lines above cursor position>
<CURSOR>
// === CODE AFTER CURSOR ===
<up to 10 lines below cursor position>
```

The asymmetry (50 before / 10 after) mirrors how most FIM models are trained:
the model needs more prefix context to understand intent, and a short suffix
to understand the desired outcome of the completion.

### Chat messages

When the user sends a chat message:
1. If they have **text selected**, the selection is included as a fenced code block.
2. If there is **no selection**, up to 100 lines around the cursor are sent.
3. If there is **no active editor**, the prompt is sent as-is.

The file name and language ID are always included as metadata so the model
can apply language-specific idioms.

---

## 4. How Inline Suggestions Are Rendered in VS Code

VS Code exposes the `InlineCompletionItemProvider` API (introduced in VS Code 1.68).

```typescript
// Registration
vscode.languages.registerInlineCompletionItemProvider(
  { pattern: '**' },   // all files
  inlineProvider
);

// Return type
return new vscode.InlineCompletionList([
  new vscode.InlineCompletionItem(
    completionText,                   // the text to insert
    new vscode.Range(pos, pos)        // replace nothing — pure insertion
  )
]);
```

VS Code renders the text as **grey ghost text** immediately after the cursor.
The user presses `Tab` to accept, or continues typing to dismiss. Multiple
items in the list would cycle with `Alt+]` / `Alt+[`, but we return a single
best guess to keep the UX simple.

---

## 5. Sidebar Chat Architecture

```
┌─────────────────────────────────┐
│  VS Code Extension Host (Node)  │
│                                 │
│  SidebarProvider                │
│    resolveWebviewView()         │
│    handleMessage()  ◄──────────┼──── postMessage({ type:'chat', text })
│    postMessage()    ────────────┼───► { type:'response', text, provider }
└─────────────────────────────────┘
             │  webview.html runs in an isolated iframe
             ▼
┌─────────────────────────────────┐
│  Webview (sandboxed renderer)   │
│                                 │
│  acquireVsCodeApi()             │
│  vscode.postMessage(...)        │
│  window.addEventListener(       │
│    'message', handler)          │
└─────────────────────────────────┘
```

The webview runs in a CSP-locked iframe. All communication is via
`postMessage`. The webview cannot make direct network requests — all API
calls happen on the extension host side.

`retainContextWhenHidden: true` keeps the webview alive when the sidebar
panel is collapsed, preserving chat history without re-rendering.

---

## 6. API Key Security

Keys are stored via `vscode.ExtensionContext.secrets` which delegates to:

| Platform | Storage Backend |
|---|---|
| macOS | Keychain |
| Windows | Credential Manager (DPAPI) |
| Linux | libsecret / gnome-keyring |

Keys are never written to disk in plain text and are not accessible to other
extensions. The lookup key pattern is `aiAssistant.<provider>.apiKey`.

---

## 7. Prompt Cache Design

```
PromptCache (in-memory Map)
  ├── Key:   djb2(prompt) + length  →  16-char hex string
  ├── Value: { text: string, expiresAt: timestamp }
  ├── Max size: 200 entries (LRU eviction — oldest inserted key removed)
  └── TTL: 5 minutes per entry
```

The LRU behaviour is achieved by deleting and re-inserting the entry on
every cache hit (`Map` preserves insertion order). On every `set`, if the
map is at capacity, `keys().next().value` gives the oldest entry.

---

## 8. Multi-Provider Abstraction

All providers implement the same interface:

```typescript
interface AIProvider {
  readonly name: string;
  readonly defaultModel: string;
  generateCompletion(request: CompletionRequest): Promise<CompletionResponse>;
}
```

`createProvider()` in `aiProviders/index.ts` reads `aiAssistant.provider`
from settings, retrieves the correct secret from SecretStorage, and returns
the concrete implementation. The rest of the extension is provider-agnostic.

Adding a new provider requires:
1. A new file in `src/aiProviders/` implementing `AIProvider`
2. A case in the `createProvider` switch
3. A new enum value in `package.json` → `contributes.configuration`

---

## 9. Scalability Considerations

| Concern | Current approach | Scaling path |
|---|---|---|
| **Latency** | Single-shot requests | Switch to streaming (`stream: true`) for perceived responsiveness |
| **Token cost** | Configurable `maxTokens` (default 256 for inline, 2048 for chat) | Reduce context window for inline suggestions |
| **Cache hit rate** | Exact-match hash | Semantic / embedding-based similarity cache |
| **Multi-file context** | Single file around cursor | LSP-powered symbol graph for richer context |
| **Rate limiting** | None | Exponential back-off + per-provider request queue |
| **Multiple workspaces** | Global config | Per-workspace `ConfigurationTarget.Workspace` overrides |
| **Offline / air-gap** | Fails gracefully (logs, no crash) | Local model via Ollama using the OpenAI-compatible endpoint |
