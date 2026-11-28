export const PROTOCOL_VERSION = 1;

export type PetState = 'idle' | 'thinking' | 'working' | 'attention' | 'happy' | 'error';
export type CapabilityId = 'office' | 'browser';
export type CapabilitySettings = Record<CapabilityId, boolean>;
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

export interface ProviderSettings {
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
}

export interface Settings {
  provider: ProviderSettings;
  petSize: number;
  reducedMotion: boolean;
  language: 'zh' | 'en';
  activeSkin: string;
  capabilities: CapabilitySettings;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  createdAt: number;
  status?: 'streaming' | 'committed' | 'failed';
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
}

export interface Approval {
  id: string;
  runId: string;
  capability: CapabilityId;
  summary: string;
  createdAt: number;
  once?: boolean;
}

export interface Session {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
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
  settings: Settings;
  reminders: Reminder[];
  sessions: Session[];
  activeSessionId: string;
  runtime: RuntimeStatus;
  run: RunSnapshot | null;
  assets: Asset[];
  approvals: Approval[];
  account: AccountView;
}

export interface AccountView {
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
