declare module 'pi-web/components' {
  import type { ComponentType, ForwardRefExoticComponent, RefAttributes, ReactNode } from 'react';
  export const MarkdownBody: ComponentType<{
    children: string;
    className?: string;
    isStreaming?: boolean;
    cwd?: string;
    onOpenLink?: (href: string, options?: { external: boolean }) => void;
  }>;
  export const I18nProvider: ComponentType<{ children: ReactNode }>;
  export function useI18n(): { setLocale: (locale: 'en' | 'zh-CN' | 'zh-TW') => void };
  export function useTheme(): {
    preference: 'auto' | 'light' | 'dark';
    theme: 'light' | 'dark';
    isDark: boolean;
    setThemePreference: (theme: 'auto' | 'light' | 'dark', origin?: { x: number; y: number }) => void;
  };
  export function syncChatFontSize(value: number): void;
  export const MessageView: ComponentType<{
    message: any;
    isStreaming?: boolean;
    toolResults?: Map<string, any>;
    sessionId?: string;
    showTimestamp?: boolean;
  }>;
  export interface ChatInputHandle {
    focus: () => void;
    setText: (value: string) => void;
    restoreSubmission: (text: string, images?: undefined, targetDraftKey?: string) => void;
  }
  export const ChatInput: ForwardRefExoticComponent<
    {
      onSend: (message: string) => void;
      onAbort: () => void;
      onSteer?: (message: string) => void;
      onFollowUp?: (message: string) => void;
      isStreaming: boolean;
      compact?: boolean;
      hostManaged?: boolean;
      hostAttachmentCount?: number;
      hostStatus?: ReactNode;
      hostReasoningControl?: ReactNode;
      hostModelControl?: ReactNode;
      onLoadFileIndex?: (query?: string) => Promise<{ files: string[]; truncated?: boolean }>;
      model?: { provider: string; modelId: string } | null;
      modelList?: { id: string; name: string; provider: string; providerName?: string }[];
      onModelChange?: (provider: string, modelId: string) => void;
      modelSwitching?: boolean;
      thinkingLevel?: string;
      availableThinkingLevels?: string[];
      onThinkingLevelChange?: (level: string) => void;
      inputHistory?: string[];
      onBuiltinCommand?: (message: string) => Promise<{ handled: boolean; error?: string }>;
      onCompact?: () => void;
      placeholder?: string;
      ariaLabel?: string;
      draftKey?: string;
      cwd?: string | null;
      onAttachFiles?: (files: File[]) => void;
      onLoadSlashCommands?: () => Promise<any[]>;
      slashCommands?: { name: string; description: string; source: 'skill' | 'extension' | 'prompt' }[];
    } & RefAttributes<ChatInputHandle>
  >;
}
