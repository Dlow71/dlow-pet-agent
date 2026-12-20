import { createServer, type Server } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import type { ModelConfiguration, ModelApi } from '../../../packages/contracts/src/index';
import { resolveModelRules, isReasoningOff, normalizeModelReasoning } from '../../../packages/contracts/src/model-rules.ts';
import { compileModelOptionMaps } from '../../../vendor/zcode-model-option-map/src/option-maps.ts';

export type ModelRoute = {
  baseUrl: string;
  api?: string;
  apiKey: string;
  providerId?: string;
  templateId?: string;
  rulesBaseUrl?: string;
  model?: string;
  models?: ModelConfiguration[];
  configurationMode?: 'smart' | 'manual';
  reasoning?: string;
  reasoningLevels?: string[];
  maxTokens?: number;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
};
type LazyModelRoute = Omit<ModelRoute, 'apiKey'> & { resolveApiKey: () => Promise<string> };
type RegisteredRoute = Omit<ModelRoute, 'apiKey'> & { resolveApiKey: () => Promise<string>; key?: Promise<string> };

/** Credentials live only in this Host-owned registry, never in worker configuration. */
export class ModelProxy {
  get active() { return !!this.server && this.routes.size > 0; }
  private server?: Server;
  private starting?: Promise<void>;
  private routes = new Map<string, RegisteredRoute>();
  private token = '';
  private origin = '';
  private generation = 0;
  private controllers = new Set<AbortController>();

  async register(route: ModelRoute) {
    if (!route.apiKey) throw new Error('Invalid model provider');
    return this.registerLazy({ ...route, resolveApiKey: async () => route.apiKey });
  }

  async registerLazy(route: LazyModelRoute) {
    const generation = this.generation;
    const target = new URL(route.baseUrl);
    if (target.username || target.password || !/^https?:$/.test(target.protocol)) throw new Error('Invalid model provider');
    route = { ...route, rulesBaseUrl: route.baseUrl, baseUrl: route.api === 'anthropic-messages' ? route.baseUrl.replace(/\/v1\/?$/, '') : route.baseUrl };
    if (!this.server) {
      this.starting ??= this.start().finally(() => { this.starting = undefined; });
      await this.starting;
    }
    if (generation !== this.generation) throw new Error('Model proxy stopped');
    let id = [...this.routes].find(([, value]) =>
      value.baseUrl === route.baseUrl && value.api === route.api && value.providerId === route.providerId,
    )?.[0];
    id ??= randomUUID();
    const { apiKey: _unusedKey, ...safeRoute } = route as ModelRoute & LazyModelRoute;
    this.routes.set(id, { ...safeRoute, resolveApiKey: route.resolveApiKey });
    return { proxyBaseUrl: `${this.origin}/proxy/${id}`, proxyToken: this.token };
  }

  private async start() {
    const generation = this.generation;
    this.token = randomBytes(32).toString('hex');
    const server = createServer(async (req, res) => {
      const credential = req.headers.authorization?.replace(/^Bearer /, '') ?? req.headers['x-api-key'];
      const candidate = Buffer.from(typeof credential === 'string' ? credential : '');
      const expected = Buffer.from(this.token);
      if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
        res.writeHead(401).end(); return;
      }
      const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const match = /^\/proxy\/([0-9a-f-]+)\/(chat\/completions|responses|v1\/messages|messages)$/.exec(requestUrl.pathname);
      const route = match && this.routes.get(match[1]);
      if (!route || req.method !== 'POST') { res.writeHead(404).end(); return; }
      const controller = new AbortController();
      this.controllers.add(controller);
      req.on('aborted', () => controller.abort());
      res.on('close', () => { if (!res.writableFinished) controller.abort(); });
      try {
        const key = route.key ??= Promise.resolve().then(route.resolveApiKey).then(key => {
          if (!key) throw new Error('Model credential unavailable');
          return key;
        }).catch(error => { route.key = undefined; throw error; });
        const apiKey = await key;
        if (controller.signal.aborted || generation !== this.generation) return;
        const headers = new Headers();
        for (const name of ['content-type', 'accept', 'anthropic-version', 'anthropic-beta']) {
          const value = req.headers[name];
          if (typeof value === 'string') headers.set(name, value);
        }
        // Forward safe session-affinity headers so upstream gateways keep KV-cache locality.
        for (const name of ['session-id', 'session_id', 'x-session-id', 'x-session-affinity', 'x-client-request-id']) {
          const value = req.headers[name];
          if (
            typeof value === 'string' &&
            value.length > 0 &&
            value.length <= 256 &&
            /^[\x21-\x7e]+$/.test(value) &&
            value !== this.token &&
            value !== apiKey
          ) {
            headers.set(name, value);
          }
        }
        if (route.api === 'anthropic-messages') headers.set('x-api-key', apiKey);
        else headers.set('authorization', `Bearer ${apiKey}`);
        let body: any = req;
        if (route.configurationMode || route.models?.some(model => model.configurationMode)) {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 32 * 1024 * 1024) throw new Error('Model request exceeds size limit');
            chunks.push(Buffer.from(chunk));
          }
          body = JSON.stringify(mapModelRequest(route, JSON.parse(Buffer.concat(chunks).toString('utf8'))));
        }
        const upstream = await fetch(`${route.baseUrl.replace(/\/$/, '')}/${match![2]}${requestUrl.search}`, {
          method: 'POST', headers, body, duplex: 'half', signal: controller.signal,
          redirect: 'error',
        } as RequestInit);
        // Upstream error pages may echo request headers, including credentials.
        if (!upstream.ok) {
          let message = 'Model provider request failed';
          if (/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(upstream.headers.get('content-type') ?? '') && upstream.body) {
            const reader = upstream.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
            try {
              while (size < 4096) { const part = await reader.read(); if (part.done) break; const chunk = part.value.subarray(0, 4096 - size); chunks.push(chunk); size += chunk.length; }
              const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              const detail = typeof value?.error?.message === 'string' ? value.error.message : value?.message;
              if (typeof detail === 'string' && detail.trim()) message = detail.replaceAll(apiKey, '[redacted]').slice(0, 300);
            } catch { /* Invalid or truncated JSON retains the generic diagnostic. */ }
            finally { await reader.cancel().catch(() => {}); }
          } else await upstream.body?.cancel();
          controller.abort();
          res.writeHead(upstream.status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(message); return;
        }
        res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'text/event-stream', 'cache-control': 'no-store' });
        if (!upstream.body) { res.end(); return; }
        // Keep only a key-length suffix so an echoed credential spanning SSE chunks is removed.
        const decoder = new StringDecoder('utf8');
        let tail = '';
        const flush = async (final: boolean) => {
          tail = tail.replaceAll(apiKey, '[redacted]');
          let held = final ? 0 : Math.min(tail.length, apiKey.length - 1);
          while (held && !tail.endsWith(apiKey.slice(0, held))) held--;
          const output = tail.slice(0, tail.length - held);
          tail = held ? tail.slice(-held) : '';
          if (output && !res.write(output)) await once(res, 'drain', { signal: controller.signal });
        };
        for await (const chunk of upstream.body as any) { tail += decoder.write(Buffer.from(chunk)); await flush(false); }
        tail += decoder.end(); await flush(true); res.end();
      } catch {
        if (!res.headersSent) res.writeHead(502).end('Model provider unavailable');
        else res.destroy();
      } finally { this.controllers.delete(controller); }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    if (generation !== this.generation) { server.close(); throw new Error('Model proxy stopped'); }
    this.server = server;
    this.origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }

  close() {
    this.generation++;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear(); this.routes.clear(); this.token = ''; this.origin = '';
    this.server?.closeAllConnections(); this.server?.close(); this.server = undefined;
  }
}

/** The SDK serializes first; the Host applies trusted rule maps immediately before transport. */
export function mapModelRequest(route: Omit<ModelRoute, 'apiKey'>, body: any) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.model !== 'string') throw new Error('Invalid model request');
  const configuration = body.model === route.model && route.configurationMode
    ? { ...route, id: body.model }
    : route.models?.find(model => model.id === body.model);
  if (!configuration?.configurationMode) return body;
  const resolution = resolveModelRules({ modelId: body.model, api: route.api as ModelApi, baseUrl: route.rulesBaseUrl ?? route.baseUrl, templateId: route.templateId });
  const maxTokens = Number(body.max_output_tokens ?? body.max_completion_tokens ?? body.max_tokens ?? configuration.maxTokens);
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new Error('Invalid model output limit');
  const selectedReasoning = normalizeModelReasoning({
    reasoning: configuration.reasoning,
    reasoningLevels: configuration.reasoningLevels ?? resolution.model.reasoningLevels,
  }).reasoning!;
  const reasoning = isReasoningOff(selectedReasoning) && !resolution.model.reasoningLevels?.includes(selectedReasoning)
    ? resolution.model.reasoningLevels?.includes('none') ? 'none' : 'disabled'
    : selectedReasoning;
  const specs = resolution.optionMaps;
  if (route.api === 'openai-completions' && (configuration.configurationMode === 'manual' || (configuration.maxTokensField && configuration.maxTokensField !== resolution.model.maxTokensField)))
    specs.maxOutputTokens = { map: configuration.maxTokensField === 'max_completion_tokens' ? '{"max_completion_tokens": maxOutputTokens}' : '{"max_tokens": maxOutputTokens}' };
  const clean = { ...body };
  delete clean.max_tokens; delete clean.max_completion_tokens; delete clean.max_output_tokens;
  // A disabled level must also remove thinking serialized by the SDK.
  if (isReasoningOff(reasoning)) { delete clean.thinking; delete clean.reasoning; delete clean.reasoning_effort; delete clean.enable_thinking; }
  return compileModelOptionMaps(specs).apply(clean, { reasoningLevel: reasoning, maxOutputTokens: maxTokens });
}

/** Sanitize the complete serializable boundary, including text pasted by the user. */
export function runtimeModelInput<T>(input: T, credential: string): T {
  return JSON.parse(JSON.stringify(input, (key, value) => {
    if (key === 'apiKey' || key === 'apiKeys' || key === 'accessToken') return undefined;
    return typeof value === 'string' && credential ? value.replaceAll(credential, '[redacted]') : value;
  }));
}
