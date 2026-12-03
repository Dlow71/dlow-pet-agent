import type { ModelProvider, ModelProviderService } from './index';

export interface ProviderServiceView extends ModelProviderService {
  groups: ModelProvider[];
  modelCount: number;
}

export function providerService(connection: ModelProvider): ModelProviderService {
  return connection.service ?? { id: connection.id, name: connection.name };
}

export function providerGroupName(connection: ModelProvider): string {
  return connection.service ? connection.name : 'Default group';
}

export function providerLabel(connection: ModelProvider): string {
  return connection.service ? `${connection.service.name} · ${connection.name}` : connection.name;
}

/** One presentation catalogue over the same credential-scoped routes. There is
 * no second mutable model/key list to drift out of sync with execution. */
export function providerServices(connections: ModelProvider[]): ProviderServiceView[] {
  const services = new Map<string, ProviderServiceView>();
  for (const connection of connections) {
    const identity = providerService(connection);
    if (!services.has(identity.id))
      services.set(identity.id, { ...identity, groups: [], modelCount: 0 });
    services.get(identity.id)!.groups.push(connection);
  }
  return [...services.values()].map((service) => ({
    ...service,
    modelCount: new Set(service.groups.flatMap((group) => group.models.map((model) => model.id)))
      .size,
  }));
}
