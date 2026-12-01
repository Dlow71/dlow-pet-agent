interface DesktopBridge {
  invoke<T = void>(name: string, args?: Record<string, unknown>): Promise<T>;
  on(name: string, listener: (payload: unknown) => void): () => void;
}
declare global { interface Window { dlowDesktop?: DesktopBridge; } }
export const isDesktop = () => !!window.dlowDesktop;
export function invoke<T = void>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!window.dlowDesktop) return Promise.reject(new Error('This action requires the desktop application'));
  return window.dlowDesktop.invoke<T>(name, args);
}
export async function listen<T = unknown>(name: string, listener: (event: { payload: T }) => void): Promise<() => void> {
  if (!window.dlowDesktop) throw new Error('This action requires the desktop application');
  return window.dlowDesktop.on(name, payload => listener({ payload: payload as T }));
}
