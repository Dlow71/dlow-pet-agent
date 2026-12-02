export type PlatformCapability = 'text' | 'image' | 'video' | 'audio';
export type PlatformModel = { id: string; capabilities: PlatformCapability[] };
export type PlatformGroup = {
  id: string;
  name: string;
  capabilities: PlatformCapability[];
  models: PlatformModel[];
};
export type PlatformCatalog = {
  version: 1;
  groups: PlatformGroup[];
  defaults: Partial<Record<PlatformCapability, { group: string; model: string }>>;
  canvas_url?: string;
};
export function parsePlatformCatalog(value: unknown): PlatformCatalog {
  const v = value as PlatformCatalog;
  const known = ['text', 'image', 'video', 'audio'];
  if (
    v?.version !== 1 ||
    !Array.isArray(v.groups) ||
    v.groups.length > 45 ||
    !v.defaults ||
    typeof v.defaults !== 'object'
  )
    throw Error('Invalid platform catalogue');
  const groups = new Set<string>();
  for (const g of v.groups) {
    if (
      typeof g.id !== 'string' ||
      !g.id ||
      g.id.length > 200 ||
      groups.has(g.id) ||
      typeof g.name !== 'string' ||
      g.name.length > 200 ||
      !Array.isArray(g.capabilities) ||
      !g.capabilities.every((c) => known.includes(c)) ||
      !Array.isArray(g.models) ||
      g.models.length > 2000
    )
      throw Error('Invalid platform supplier');
    groups.add(g.id);
    const models = new Set<string>();
    for (const m of g.models) {
      if (
        typeof m.id !== 'string' ||
        !m.id ||
        m.id.length > 200 ||
        models.has(m.id) ||
        !Array.isArray(m.capabilities) ||
        !m.capabilities.every((c) => known.includes(c))
      )
        throw Error('Invalid platform model');
      models.add(m.id);
    }
  }
  for (const [cap, d] of Object.entries(v.defaults)) {
    if (
      !known.includes(cap) ||
      !d ||
      !v.groups.some(
        (g) =>
          g.id === d.group &&
          g.models.some(
            (m) => m.id === d.model && m.capabilities.includes(cap as PlatformCapability),
          ),
      )
    )
      throw Error('Invalid platform default');
  }
  if (v.canvas_url) {
    const u = new URL(v.canvas_url);
    if (
      u.origin !== v.canvas_url ||
      u.username ||
      u.password ||
      !(
        u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
      )
    )
      throw Error('Invalid Canvas address');
  }
  return v;
}
/** Endpoint metadata for older gateways, with narrow compatibility rules for known generation families. */
export function legacyChatModel(id: string, endpoints?: string[]): boolean {
  if (
    /^(gpt-image-|dall-e(?:-|$)|imagen-|flux(?:[./-]|$)|sora(?:-|$)|veo(?:[./-]|$)|grok-imagine-video|tts-|whisper-)/i.test(
      id,
    )
  )
    return false;
  if (endpoints?.length)
    return endpoints.some((e) =>
      ['openai', 'openai-response', 'openai-response-compact', 'anthropic', 'gemini'].includes(e),
    );
  return true;
}
