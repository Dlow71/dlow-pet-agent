declare module 'pi-web/components' {
  import type { ComponentType, ForwardRefExoticComponent, RefAttributes, ReactNode } from 'react';
  export const I18nProvider: ComponentType<{ children: ReactNode }>;
  export function useI18n(): { setLocale: (locale: 'en' | 'zh-CN' | 'zh-TW') => void };
  export const MessageView: ComponentType<{
    message: any;
    isStreaming?: boolean;
    toolResults?: Map<string, any>;
    sessionId?: string;
    showTimestamp?: boolean;
  }>;
  export const ChatInput: ForwardRefExoticComponent<
    {
      onSend: (message: string) => void;
      onAbort: () => void;
      isStreaming: boolean;
      compact?: boolean;
      hostManaged?: boolean;
      placeholder?: string;
      ariaLabel?: string;
      draftKey?: string;
      cwd?: string | null;
      onAttachFiles?: (files: File[]) => void;
      onLoadSlashCommands?: () => Promise<any[]>;
    } & RefAttributes<{ setText: (value: string) => void }>
  >;
}
