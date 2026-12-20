import { expect, test } from 'bun:test';
import {
  resolveModelRules,
  resolveSmartModel,
  editModelParameters,
  MODEL_PROVIDER_TEMPLATES,
  runtimeReasoning,
  normalizeModelReasoning,
  defaultReasoning,
  activeReasoningLevels,
} from '../packages/contracts/src/model-rules';
import { mapModelRequest, ModelProxy } from '../apps/desktop/electron/model-proxy';
import { compileModelOptionMaps } from '../vendor/zcode-model-option-map/src/option-maps';
import { createServer } from 'node:http';
import { once } from 'node:events';

test('model, API, site and exact template rules overlay in order', () => {
  const common = resolveModelRules({
    modelId: 'glm-5.2',
    api: 'openai-completions',
    baseUrl: 'https://example.com/v1',
  });
  const site = resolveModelRules({
    modelId: 'glm-5.2',
    api: 'openai-completions',
    baseUrl: 'https://OPENCODE.ai:443/zen/go/v1/',
  });
  expect(common.matched).toBe(true);
  expect(common.model.reasoningLevels).toEqual(['disabled', 'high', 'max']);
  expect(site.model.reasoningLevels).toEqual(['high', 'max']);
  expect(site.model.maxTokens).toBe(131072);
  expect(site.optionMaps.maxOutputTokens.map).toContain('max_tokens');
  expect(common.model.reasoning).toBe('high');
  expect(
    resolveModelRules({
      modelId: 'glm-5.2',
      api: 'openai-completions',
      baseUrl: 'https://example.com/v1',
      templateId: 'opencode-go-chat',
    }).enabled,
  ).toBe(false);
  expect(
    resolveModelRules({
      modelId: 'glm-5.3',
      api: 'openai-completions',
      baseUrl: 'https://example.com/v1',
      templateId: 'opencode-go-chat',
    }).enabled,
  ).toBe(true);
  expect(
    resolveModelRules({
      modelId: 'totally-new-model',
      api: 'openai-completions',
      baseUrl: 'https://example.com/v1',
    }).matched,
  ).toBe(false);
  expect(MODEL_PROVIDER_TEMPLATES.length).toBeGreaterThan(8);
});

test('all bundled provider/model pairs resolve to valid limits and executable safe maps', () => {
  for (const provider of MODEL_PROVIDER_TEMPLATES)
    for (const id of provider.models) {
      const result = resolveModelRules({ ...provider, templateId: provider.id, modelId: id });
      expect(result.model.contextWindow).toBeGreaterThanOrEqual(result.model.maxTokens!);
      expect(result.model.maxTokens).toBeGreaterThanOrEqual(256);
      expect(result.model.maxTokens).toBeLessThanOrEqual(2000000);
      for (const reasoningLevel of result.model.reasoningLevels!) {
        const body = compileModelOptionMaps(result.optionMaps).apply(
          { model: id },
          { reasoningLevel, maxOutputTokens: result.model.maxTokens! },
        );
        expect(body.model).toBe(id);
      }
    }
});

test('smart mode preserves explicit leaves, model identity and group-specific site rules', () => {
  const provider = { api: 'openai-completions' as const, baseUrl: 'https://example.com/v1' };
  const draft = editModelParameters(
    { id: 'glm-5.2', name: 'My model', configurationMode: 'smart', overrides: {} },
    { maxTokens: 4096, temperature: 0 },
  );
  const smart = resolveSmartModel(provider, draft);
  expect(smart.name).toBe('My model');
  expect(smart.maxTokens).toBe(4096);
  expect(smart.temperature).toBe(0);
  expect(smart.contextWindow).toBeGreaterThan(4096);
  const switched = resolveSmartModel(
    { ...provider, baseUrl: 'https://opencode.ai/zen/go/v1' },
    smart,
  );
  expect(switched.reasoningLevels).toEqual(['high', 'max']);
  expect(switched.maxTokens).toBe(4096);
  const manual = { ...smart, configurationMode: 'manual' as const };
  expect(resolveSmartModel(provider, manual)).toBe(manual);
});

test('restricted maps reject code execution and conflicting patches', () => {
  expect(() =>
    compileModelOptionMaps({
      reasoningLevel: { map: 'process.exit()' },
      maxOutputTokens: { map: '{}' },
    }),
  ).toThrow();
  const maps = compileModelOptionMaps({
    reasoningLevel: { map: '{"same": reasoningLevel}' },
    maxOutputTokens: { map: '{"same": maxOutputTokens}' },
  });
  expect(() => maps.apply({}, { reasoningLevel: 'high', maxOutputTokens: 4096 })).toThrow();
  expect(runtimeReasoning('enabled')).toBe('high');
  expect(runtimeReasoning('disabled')).toBeUndefined();
});

test('maps use raw levels and produce protocol-specific output fields without SDK duplicates', () => {
  const route = {
    model: 'glm-5.2',
    api: 'openai-completions',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    configurationMode: 'smart' as const,
    reasoning: 'max',
    maxTokens: 131072,
  };
  const body = mapModelRequest(route, {
    model: route.model,
    messages: [],
    max_completion_tokens: 131072,
  });
  expect(body.reasoning_effort).toBe('max');
  expect(body.max_tokens).toBe(131072);
  expect(body.max_completion_tokens).toBeUndefined();
  const response = mapModelRequest(
    { ...route, api: 'openai-responses', model: 'gpt-5.2', reasoning: 'high' },
    { model: 'gpt-5.2', max_output_tokens: 12000, input: [] },
  );
  expect(response.max_output_tokens).toBe(12000);
  const off = mapModelRequest(
    { ...route, baseUrl: 'https://example.com/v1', reasoning: 'disabled' },
    {
      model: route.model,
      max_tokens: 2048,
      thinking: { type: 'enabled' },
      reasoning_effort: 'high',
    },
  );
  expect(off.thinking?.type).toBe('enabled');
  expect(off.reasoning_effort).toBe('high');
  const unsupported = mapModelRequest(
    { ...route, reasoning: 'off', reasoningLevels: ['off'] },
    { model: route.model, max_tokens: 2048, thinking: { type: 'enabled' }, reasoning_effort: 'high' },
  );
  expect(unsupported.thinking?.type).not.toBe('enabled');
  expect(unsupported.reasoning_effort).not.toBe('high');
});

test('actual Host proxy applies smart maps to each credential group before HTTP', async () => {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const part of req) data += part;
    requests.push({ key: req.headers.authorization, body: JSON.parse(data) });
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const proxy = new ModelProxy();
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
    for (const [i, reasoning] of ['disabled', 'max'].entries()) {
      const route = await proxy.register({
        providerId: String(i),
        baseUrl,
        api: 'openai-completions',
        apiKey: `fixture-group-${i}`,
        model: 'glm-5.2',
        configurationMode: 'smart',
        reasoning,
      });
      const result = await fetch(route.proxyBaseUrl + '/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${route.proxyToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'glm-5.2', max_tokens: 128000, messages: [] }),
      });
      expect(result.status).toBe(200);
      await result.text();
    }
    expect(requests[0].key).toBe('Bearer fixture-group-0');
    expect(requests[1].key).toBe('Bearer fixture-group-1');
    expect(requests[0].body.reasoning_effort).toBe('high');
    expect(requests[1].body.reasoning_effort).toBe('max');
    expect(requests[1].body.max_completion_tokens).toBe(128000);
  } finally {
    proxy.close();
    server.closeAllConnections();
    server.close();
  }
});


test('reasoning defaults to high, migrates disabled aliases and preserves supported choices', () => {
  expect(defaultReasoning()).toBe('high');
  for (const off of ['off', 'disabled', 'none', 'false', 'no-think']) {
    const migrated = normalizeModelReasoning({ reasoning: off, reasoningLevels: [off, 'low', 'high', 'max'], overrides: { reasoning: off } });
    expect(migrated.reasoning).toBe('high');
    expect(migrated.reasoningLevels).toEqual(['low', 'high', 'max']);
    expect(migrated.overrides!.reasoning).toBe('high');
  }
  expect(normalizeModelReasoning({ reasoning: 'low' }).reasoning).toBe('low');
  expect(defaultReasoning(['disabled', 'enabled'])).toBe('enabled');
  expect(defaultReasoning(['low', 'medium'])).toBe('medium');
  expect(activeReasoningLevels(['off', 'disabled', 'high'])).toEqual(['high']);
  const unsupported = { reasoning: 'disabled', reasoningLevels: ['disabled'] };
  expect(normalizeModelReasoning(unsupported)).toBe(unsupported);
  expect(resolveSmartModel({ api: 'openai-completions', baseUrl: 'https://example.com/v1' }, {
    id: 'gpt-6.1-sol', configurationMode: 'smart', overrides: { reasoning: 'off' },
  }).reasoning).toBe('enabled');
});
