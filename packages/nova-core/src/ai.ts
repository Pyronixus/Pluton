/**
 * Provider contracts for OPTIONAL intelligence (implementations live in the server).
 * NOVA's deterministic features never depend on these: with no provider configured,
 * everything works offline. Providers are modular: local (e.g. Ollama) or remote.
 */
/** Minimal cancellation handle (structurally compatible with the DOM/Node AbortSignal). */
export interface AbortSignalLike {
  readonly aborted: boolean;
}

export interface ProviderInfo {
  id: string;
  label: string;
  /** true = data leaves the machine; the UI must say so before first use. */
  remote: boolean;
}

export interface EmbeddingProvider {
  readonly info: ProviderInfo;
  embed(texts: string[], signal?: AbortSignalLike): Promise<number[][]>;
}

export interface TextProvider {
  readonly info: ProviderInfo;
  complete(prompt: string, opts?: { system?: string; maxTokens?: number; signal?: AbortSignalLike }): Promise<string>;
}

export interface ProviderRegistry {
  list(): ProviderInfo[];
  embedding(id: string): EmbeddingProvider | undefined;
  text(id: string): TextProvider | undefined;
}

/** Default registry: no provider configured. */
export const noProviders: ProviderRegistry = {
  list: () => [],
  embedding: () => undefined,
  text: () => undefined,
};

/** ---- Features that may use a provider (each one is opt-in, individually) ---- */

export const AI_PROVIDER_IDS = ['ollama', 'openai'] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export interface AiFeatureInfo {
  id: AiFeature;
  /** What is sent to the provider, shown to the user before they allow the feature. */
  sends: 'titles+excerpts' | 'excerpts';
  kind: 'text' | 'embedding';
}
export const AI_FEATURES = ['suggest.explain', 'suggest.embeddings', 'health.review'] as const;
export type AiFeature = (typeof AI_FEATURES)[number];
export const AI_FEATURE_INFO: Record<AiFeature, AiFeatureInfo> = {
  'suggest.explain': { id: 'suggest.explain', sends: 'titles+excerpts', kind: 'text' },
  'suggest.embeddings': { id: 'suggest.embeddings', sends: 'excerpts', kind: 'embedding' },
  'health.review': { id: 'health.review', sends: 'titles+excerpts', kind: 'text' },
};

/** true when the URL points at this machine (loopback). Anything else counts as "data leaves the machine". */
export function isLoopbackUrl(url: string): boolean {
  const m = /^https?:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^:/?#]+)/i.exec(url.trim());
  if (!m) return false;
  const h = m[1].replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

/** Cosine similarity of two dense vectors (0 when either is empty). */
export function cosineDense(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
