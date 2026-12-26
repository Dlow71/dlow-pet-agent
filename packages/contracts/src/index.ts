export const PROTOCOL_VERSION = 1;

export type PetState = 'idle' | 'thinking' | 'working' | 'attention' | 'happy' | 'error';
export type CapabilityId = 'office' | 'browser' | 'computer' | 'canvas';
export type CapabilitySettings = Record<'office' | 'browser', boolean> & {
  canvas?: boolean;
  computer?: boolean;
  local?: boolean;
  subagents?: boolean;
};

export interface ComputerUseStatus {
  supported: boolean;
  available: boolean;
  route?: string;
  adapterVersion?: string;
  brokerVersion?: string | null;
  clientBuild?: string | null;
  error?: string | null;
}
export type RunStatus =
  'idle' | 'starting' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export interface Reminder {
  id: string;
  title: string;
  dueAt: number;
  status: 'pending' | 'due' | 'completed' | 'cancelled';
  revision: number;
  createdAt: number;
}

export type ModelApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages';
export type ReasoningLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | (string & {});

export interface Automation {
  id: string; name: string; kind: 'nightly_learn' | 'custom'; prompt: string;
  scheduleType: 'once' | 'daily'; runAtMs: number | null; dailyTime: string | null; timezone: string;
  workspaceId: string | null; enabled: boolean; allowCommands: boolean; nextRunAt: number | null;
  lastRunAt: number | null; lastStatus: string | null; lastSessionId: string | null; lastError: string | null; createdAt: number;
}
export interface AutomationRun {
  id: string; automationId: string | null; sessionId: string | null; status: string; summary: string;
  stagedSkillsCount: number; startedAt: number; finishedAt: number | null; error: string | null;
}

export interface ModelConfiguration {
  configurationMode?: 'smart' | 'manual';
  overrides?: Partial<ModelParameters>;
  id: string;
  name?: string;
  maxTokens?: number;
  contextWindow?: number;
  reasoning?: ReasoningLevel;
  reasoningLevels?: ReasoningLevel[];
  temperature?: number | null;
  vision?: boolean;
  autoCompact?: boolean;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
}

export type ModelParameters = Pick<ModelConfiguration, 'maxTokens' | 'contextWindow' | 'reasoning' | 'reasoningLevels' | 'temperature' | 'vision' | 'autoCompact' | 'maxTokensField'>;

export interface ModelProviderService {
  id: string;
  name: string;
  source?: 'manual' | 'account';
}

/** A credential-scoped connection group. Its stable ID also identifies the
 * actual request route; grouping or renaming never changes credential binding. */
export interface ModelProvider {
  templateId?: string;
  id: string;
  name: string;
  service?: ModelProviderService;
  accountGroup?: string;
  enabled: boolean;
  baseUrl: string;
  api: ModelApi;
  keyStorage: 'system' | 'local';
  hasApiKey: boolean;
  models: ModelConfiguration[];
}

export interface ProviderSettings {
  configurationMode?: 'smart' | 'manual';
  overrides?: Partial<ModelParameters>;
  providerId?: string;
  providerName?: string;
  serviceId?: string;
  serviceName?: string;
  groupName?: string;
  enabled?: boolean;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  keyStorage?: 'system' | 'local';
  api?: ModelApi;
  maxTokens?: number;
  contextWindow?: number;
  reasoning?: ReasoningLevel;
  reasoningLevels?: ReasoningLevel[];
  temperature?: number | null;
  vision?: boolean;
  autoCompact?: boolean;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
}

export type AccessMode = 'default' | 'full';

export interface Settings {
  accessMode?: AccessMode;
  provider: ProviderSettings;
  modelProviders?: ModelProvider[];
  petSize: number;
  reducedMotion: boolean;
  language: 'zh' | 'en';
  activeSkin: string;
  capabilities: CapabilitySettings;
}

export type MessageFile = Pick<Asset, 'id' | 'name' | 'extension'> & {
  /** Attach its identity for local document layout without adding image content to this turn. */
  layoutOnly?:true;
};
export interface ChatMessage {
  id: string;
  /** Native Pi message entry, resolved by Runtime; never a renderer-generated UUID. */
  entryId?: string;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  createdAt: number;
  status?: 'streaming' | 'committed' | 'failed';
  attachments?: MessageFile[];
  /** Runtime-owned execution metadata. Absent on older transcripts. */
  tool?: {
    callId: string;
    evidence?: 'dispatched' | 'observed' | 'downloaded';
    runId?: string;
    name: string;
    category?: 'coding' | 'office' | 'browser' | 'canvas' | 'mcp' | 'codemode' | 'subagent' | 'extension' | 'builtin';
    source?: string;
    script?: string;
    document?: import('./office').OfficeLink;
    startedAt?: number;
    completedAt?: number;
    durationMs?: number;
    status: 'running' | 'completed' | 'failed' | 'interrupted';
  };
}

export interface Asset {
  id: string;
  sessionId: string;
  name: string;
  kind: 'attachment' | 'artifact' | 'screen';
  extension: string;
  size: number;
  createdAt: number;
  extractedText?: string;
  hasOriginal?: boolean;
}

export interface Approval {
  id: string;
  runId: string;
  capability: CapabilityId | 'plugins';
  summary: string;
  plugin?: { name: string; version: string; files: string[]; compatibility: string; permissions: string[]; preview: string };
  createdAt: number;
  once?: boolean;
}

export interface Session {
  automationId?: string;
  id: string;
  isDraft?: boolean;
  historyUnavailable?: boolean;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  workspace?: Workspace | null;
  contextUsage?: ContextUsage | null;
  usedSkills?: { id: string; name: string; hash: string }[];
}

export interface SkillEntry {
  pendingReview?: boolean;
  learnedSummary?: string;
  learnedAt?: number;
  id: string;
  name: string;
  description: string;
  source: 'bundled' | 'local';
  version: string;
  hash: string;
  mode: 'auto' | 'manual' | 'off';
  requirements: string[];
  compatibility: string;
  issue?: string | null;
  manualOnly: boolean;
  archived?: boolean;
  discovered?: boolean;
}

export interface SkillBinding extends SkillEntry {
  root: string;
}

/** Runtime-owned, content-free projection of the most recent model request. */
export interface ContextUsage {
  modelId: string;
  baseUrl?: string;
  api: ModelApi;
  contextWindow: number;
  maxOutputTokens: number;
  usedTokens: number;
  source: 'provider' | 'estimated';
  updatedAt: number;
  revision: number;
  requestEstimate?: { messages: number; system: number; tools: number };
  lastResponse?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number | null;
    reasoningTokens: number | null;
  };
  compactedAt?: number;
  canCompact: boolean;
}

export interface Workspace {
  id: string;
  root: string;
  name: string;
  commands: boolean;
}

export interface RuntimeStatus {
  state: 'stopped' | 'starting' | 'ready' | 'busy' | 'failed';
  pid?: number;
  error?: string;
}

export interface RunSnapshot {
  id: string;
  sessionId: string;
  status: RunStatus;
  error?: string;
}

export interface HostSnapshot {
  automations?: Automation[];
  automationRuns?: AutomationRun[];
  dueAutomations?: string[];
  engine?: { sdkVersion: string; extensionCount: number; toolCount: number; mcpServerCount: number; mcpToolCount: number };
  modelProxyActive?: boolean;
  marketplaceProgress?: string;
  pendingExtensionUi?: ExtensionUiRequestMessage[];
  projectTrustRequests?: ProjectTrustRequest[];
  extensionUi?: ExtensionUiView;
  runtimeCommands?: RuntimeCommandView[];
  appVersion?: string;
  skills?: SkillEntry[];
  settings: Settings;
  reminders: Reminder[];
  sessions: Session[];
  archivedSessions?: {
    id: string;
    title: string;
    archivedAt: number;
    workspaceName?: string | null;
  }[];
  workspaces: Workspace[];
  activeSessionId: string;
  runtime: RuntimeStatus;
  run: RunSnapshot | null;
  assets: Asset[];
  approvals: Approval[];
  account: AccountView;
}

export interface ExtensionUiRequestMessage {
  kind: 'extension_ui_request';
  id: string;
  sessionId?: string;
  runId?: string;
  method: 'select' | 'confirm' | 'input' | 'editor';
  title: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  timeout?: number;
  createdAt?: number;
}
export interface ExtensionUiResponseMessage {
  kind: 'extension_ui_response';
  id: string;
  value?: string;
  confirmed?: boolean;
  cancelled?: boolean;
}
export interface ExtensionUiView {
  sessionId?: string;
  statuses: Record<string, string>;
  widgets: Record<string, { lines: string[]; placement: 'aboveEditor' | 'belowEditor' }>;
  notifications: { id: string; message: string; notifyType: string; createdAt: number }[];
  diagnostics: { message: string; code?: string }[];
  editor?: { text: string; revision: number };
  title?: string;
  queue?: { steering: string[]; followUp: string[] };
}
export interface ProjectTrustRequest { id: string; root: string; resources: string[] }
export interface RuntimeCommandView { plugin?: boolean; name: string; description: string; source: 'extension' | 'prompt' | 'skill' }
export interface McpServerStatusView {
  name: string; state: string; exposure: 'direct' | 'deferred' | 'codemode' | 'hidden';
  toolCount: number; tools: string[]; error?: string; scope?: string;
}

export interface AccountView {
  browserLogin?: { phase: 'waiting' | 'error'; expiresAt?: number; error?: string };
  agentConnection?: {
    status: 'ready' | 'error';
    suppliers?: number;
    groups?: number;
    enabledGroups?: number;
    models?: number;
    model?: string;
    supplier?: string;
    groupName?: string;
    error?: string;
  };
  status: 'signed_out' | 'saved' | 'signed_in' | 'needs_2fa' | 'error';
  baseUrl: string;
  user?: { id: number; username?: string; displayName?: string } | null;
  wallet?: { remainingQuota: number; usedQuota?: number; requestCount?: number } | null;
  display: { kind: string; quotaPerUnit?: number | null; symbol: string; rate: number };
  subscriptions: {
    id: number;
    title: string;
    status: string;
    totalQuota: number;
    usedQuota: number;
    remainingQuota?: number | null;
    remainingPercent?: number | null;
    unlimited: boolean;
    endsAt?: number | null;
    resetPeriod: string;
    nextResetAt?: number | null;
  }[];
  subscriptionError?: string | null;
  error?: string | null;
  fetchedAt?: number | null;
}

export interface DomainEvent {
  protocolVersion: 1;
  runtimeInstanceId: string;
  sequence: number;
  timestamp: string;
  type: string;
  sessionId?: string;
  runId?: string;
  payload: Record<string, unknown>;
}

export interface SkinManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  renderer: 'sprite-v1';
  atlas: string;
  cellWidth: number;
  cellHeight: number;
  columns: number;
  crop: { x: number; y: number; width: number; height: number };
  animations: {
    idle: { frames: number[]; durations: number[] };
  };
  attribution: string;
}
