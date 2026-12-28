import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isValidHttpsUrl } from '../common/security';

export interface LlmCompletionResult {
  providerUsed: string;
  model: string;
  content: string | null;
  estimatedTokens: number;
  note?: string;
}

const INTERNAL_SIDECAR_HOSTS = new Set([
  'ollama',
  'litellm',
  'openhinge',
  '127.0.0.1',
  'localhost',
]);

/**
 * 100% Free-First & Isolated Gateway LLM Adapter:
 * 1. DETERMINISTIC_FREE (default) — zero cost, zero network, zero API keys.
 * 2. OLLAMA_LOCAL — free self-hosted inference on Ubuntu (strictly internal server-env URL).
 * 3. LITELLM_PROXY — isolated BerriAI/litellm proxy (/v1/chat/completions) for unified
 *    100+ provider routing, fallbacks, and virtual-key budgets.
 * 4. OPENHINGE_GATEWAY — isolated openhinge/openhinge sidecar (/v1/chat/completions)
 *    with virtual keys (ohk_), budgets, and multi-account failover.
 * 5. OPENAI_COMPAT_FREE — optional free-tier HTTPS endpoint (e.g. OpenRouter :free, Groq, Gemini compat).
 *
 * Security: Never accepts URLs from client requests, never follows redirects,
 * enforces strict 15s timeout, blocks internal HTTP unless explicitly allowlisted
 * via server env, and never logs or returns AGENT_LLM_API_KEY.
 */
@Injectable()
export class AgentLlmService {
  private readonly logger = new Logger(AgentLlmService.name);

  constructor(private readonly config: ConfigService) {}

  private env(key: string, fallback = ''): string {
    return (this.config.get<string>(key) ?? process.env[key] ?? fallback).trim();
  }

  describeProvider(): {
    configuredProvider: string;
    model: string;
    hasApiKey: boolean;
    localOllamaAllowed: boolean;
    internalGatewayAllowed: boolean;
    supportedProviders: string[];
  } {
    const configured = this.env('AGENT_LLM_PROVIDER', 'DETERMINISTIC_FREE').toUpperCase();
    const model = this.env('AGENT_LLM_MODEL', 'deterministic-local-v1');
    const hasApiKey = Boolean(this.env('AGENT_LLM_API_KEY'));
    const localOllamaAllowed = this.env('AGENT_ALLOW_LOCAL_OLLAMA', 'false').toLowerCase() === 'true';
    const internalGatewayAllowed = this.env('AGENT_ALLOW_INTERNAL_GATEWAY', 'false').toLowerCase() === 'true';
    return {
      configuredProvider: configured,
      model,
      hasApiKey,
      localOllamaAllowed,
      internalGatewayAllowed,
      supportedProviders: [
        'DETERMINISTIC_FREE',
        'OLLAMA_LOCAL',
        'LITELLM_PROXY',
        'OPENHINGE_GATEWAY',
        'OPENAI_COMPAT_FREE',
      ],
    };
  }

  async complete(
    packedPrompt: string,
    options: { allowExternalLlm: boolean; preferredProvider?: string },
  ): Promise<LlmCompletionResult> {
    const envProvider = this.env('AGENT_LLM_PROVIDER', 'DETERMINISTIC_FREE').toUpperCase();
    const baseUrl = this.env('AGENT_LLM_BASE_URL').replace(/\/+$/, '');
    const model = this.env('AGENT_LLM_MODEL');
    const apiKey = this.env('AGENT_LLM_API_KEY');
    const allowLocalOllama = this.env('AGENT_ALLOW_LOCAL_OLLAMA', 'false').toLowerCase() === 'true';
    const allowInternalGateway = this.env('AGENT_ALLOW_INTERNAL_GATEWAY', 'false').toLowerCase() === 'true';
    const selected = (options.preferredProvider || envProvider || 'DETERMINISTIC_FREE').toUpperCase();

    if (selected === 'DETERMINISTIC_FREE' || !baseUrl || !model) {
      return this.fallback(packedPrompt, 'Using built-in zero-cost deterministic planner & verifier.');
    }

    if (selected === 'OLLAMA_LOCAL') {
      if (!allowLocalOllama) {
        return this.fallback(packedPrompt, 'Local Ollama disabled (set AGENT_ALLOW_LOCAL_OLLAMA=true in server .env).');
      }
      if (!this.isAllowedInternalBaseUrl(baseUrl, new Set(['ollama', '127.0.0.1', 'localhost']))) {
        return this.fallback(packedPrompt, 'AGENT_LLM_BASE_URL rejected: Ollama must use internal localhost/ollama endpoint.');
      }
    } else if (selected === 'LITELLM_PROXY' || selected === 'OPENHINGE_GATEWAY') {
      const isInternal = this.isAllowedInternalBaseUrl(baseUrl, INTERNAL_SIDECAR_HOSTS);
      if (isInternal) {
        if (!allowInternalGateway) {
          return this.fallback(
            packedPrompt,
            `${selected} internal sidecar disabled (set AGENT_ALLOW_INTERNAL_GATEWAY=true in server .env).`,
          );
        }
      } else {
        if (!options.allowExternalLlm) {
          return this.fallback(packedPrompt, `External ${selected} endpoint blocked because AgentConfig.allowExternalLlm is OFF.`);
        }
        if (!isValidHttpsUrl(baseUrl)) {
          return this.fallback(packedPrompt, `AGENT_LLM_BASE_URL rejected: remote ${selected} must use HTTPS without credentials.`);
        }
      }
    } else if (selected === 'OPENAI_COMPAT_FREE') {
      if (!options.allowExternalLlm) {
        return this.fallback(packedPrompt, 'External LLM calls are disabled in AgentConfig.allowExternalLlm.');
      }
      if (!isValidHttpsUrl(baseUrl)) {
        return this.fallback(packedPrompt, 'AGENT_LLM_BASE_URL rejected: external provider must use HTTPS without credentials.');
      }
    } else {
      return this.fallback(packedPrompt, `Unknown provider "${selected}"; falling back to DETERMINISTIC_FREE.`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: controller.signal,
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 700,
          messages: [
            {
              role: 'system',
              content:
                'You are Team A (Builder/Proposer) inside ALO Labs Super Admin. Return concise, safe engineering notes only. Never suggest disabling auth, reading secrets, or editing live production files directly.',
            },
            { role: 'user', content: packedPrompt },
          ],
        }),
      });
      if (!res.ok) {
        this.logger.warn(`Agent LLM provider ${selected} returned HTTP ${res.status}`);
        return this.fallback(packedPrompt, `Provider ${selected} returned HTTP ${res.status}; fell back to deterministic planner.`);
      }
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { total_tokens?: number };
      };
      const content = json?.choices?.[0]?.message?.content?.trim() ?? null;
      return {
        providerUsed: selected,
        model,
        content: content ? content.slice(0, 4000) : null,
        estimatedTokens: Number(
          json?.usage?.total_tokens ?? Math.ceil((packedPrompt.length + (content?.length ?? 0)) / 4),
        ),
      };
    } catch {
      return this.fallback(
        packedPrompt,
        `Optional ${selected} endpoint unreachable or timed out; fell back cleanly to deterministic planner.`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private fallback(packedPrompt: string, note: string): LlmCompletionResult {
    return {
      providerUsed: 'DETERMINISTIC_FREE',
      model: 'deterministic-local-v1',
      content: null,
      estimatedTokens: Math.ceil(packedPrompt.length / 4),
      note,
    };
  }

  private isAllowedInternalBaseUrl(raw: string, allowedHosts: Set<string>): boolean {
    try {
      const u = new URL(raw);
      if (u.username || u.password) return false;
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      return allowedHosts.has(u.hostname.toLowerCase());
    } catch {
      return false;
    }
  }
}
