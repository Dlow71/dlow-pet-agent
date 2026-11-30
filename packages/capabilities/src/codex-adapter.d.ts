// Minimal boundary declarations also let non-macOS builds typecheck without the optional package.
declare module 'codex-computer-use-mcp/dist/direct-service.js' {
  export function selectComputerUseRoute(stateRoot: string): any;
  export function computerUseStatus(route: any, stateRoot: string): any;
}
declare module 'codex-computer-use-mcp/dist/direct-broker.js' {
  export function createOfficialCuaReplSession(options: { onSpawn?: (pid: number) => void; [key: string]: unknown }): Promise<any>;
}
declare module 'codex-computer-use-mcp/dist/session-executor.js' {
  export class DirectSessionExecutor {
    constructor(options: { createSession: (options: Record<string, unknown>) => Promise<any> });
    execute(tool: 'js' | 'js_reset', args: Record<string, unknown>, options: { stateRoot: string; signal: AbortSignal; onElicitation: () => Promise<{ action: 'decline' }> }): Promise<any>;
    close(): Promise<void>;
  }
}
