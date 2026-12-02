import { randomUUID } from 'node:crypto';
import { type ExtensionUIContext, type ExtensionUIDialogOptions } from '@earendil-works/pi-coding-agent';
import type { ExtensionUiRequestMessage, ExtensionUiResponseMessage } from '@dlow-pet/contracts';

/** Pi's RPC UI semantics, with explicit lifetimes for desktop dialogs. */
export class ExtensionUiBridge {
  private pending = new Map<string, (response: ExtensionUiResponseMessage) => void>();
  private editorText = '';
  private scope: { sessionId?: string; runId?: string } = {};
  captureNotify?: (message: string, type: string) => boolean;
  readonly ui: ExtensionUIContext;
  constructor(
    private send: (request: ExtensionUiRequestMessage) => void,
    private emit: (type: string, payload: Record<string, unknown>, sessionId?: string, runId?: string) => void,
  ) {
    // RPC renders plain text. Extensions may still use the public Theme formatting helpers.
    const plain = (text: string) => text;
    const theme = { name: 'desktop', appearance: 'light', colors: {},
      fg: (_color: unknown, text: string) => text, bg: (_color: unknown, text: string) => text,
      bold: plain, italic: plain, underline: plain, inverse: plain, strikethrough: plain,
      style: plain, getFgAnsi: () => '', getBgAnsi: () => '', getColorMode: () => 'truecolor',
      getThinkingBorderColor: () => plain, getBashModeBorderColor: () => plain,
    } as unknown as ExtensionUIContext['theme'];
    const diagnostic = (method: string) => this.event('extension.diagnostic', { level: 'warning', code: 'tui_only_feature', message: method });
    this.ui = {
      select: (title, options, opts) => this.dialog({ method: 'select', title, options }, opts).then(r => !r.cancelled && options.includes(r.value ?? '') ? r.value : undefined),
      confirm: (title, message, opts) => this.dialog({ method: 'confirm', title, message }, opts).then(r => !r.cancelled && r.confirmed === true),
      input: (title, placeholder, opts) => this.dialog({ method: 'input', title, placeholder }, opts).then(r => r.cancelled ? undefined : r.value),
      editor: (title, prefill) => this.dialog({ method: 'editor', title, prefill }).then(r => r.cancelled ? undefined : r.value),
      notify: (message, type = 'info') => { if (!this.captureNotify?.(message, type)) this.event('extension.notify', { message, notifyType: type }); },
      setStatus: (key, text) => this.event('extension.status', { key, text }),
      setWidget: (key, content, options) => {
        if (typeof content === 'function') diagnostic('setWidget(component)');
        else this.event('extension.widget', { key, lines: content, placement: options?.placement ?? 'aboveEditor' });
      },
      setTitle: title => this.event('extension.title', { title }),
      setEditorText: text => { this.editorText = text; this.event('extension.editor_text', { text }); },
      pasteToEditor: text => { this.editorText += text; this.event('extension.editor_text', { text: this.editorText }); },
      getEditorText: () => this.editorText,
      onTerminalInput: () => { diagnostic('onTerminalInput'); return () => {}; },
      custom: async <T>() => { diagnostic('custom'); return undefined as T; },
      setFooter: () => diagnostic('setFooter'), setHeader: () => diagnostic('setHeader'),
      setEditorComponent: () => diagnostic('setEditorComponent'), getEditorComponent: () => undefined,
      addAutocompleteProvider: () => diagnostic('addAutocompleteProvider'),
      setWorkingMessage: message => this.event('extension.working', { message }),
      setWorkingVisible: () => diagnostic('setWorkingVisible'), setWorkingIndicator: () => diagnostic('setWorkingIndicator'),
      setHiddenThinkingLabel: () => diagnostic('setHiddenThinkingLabel'),
      theme, getAllThemes: () => [], getTheme: () => undefined,
      setTheme: () => { diagnostic('setTheme'); return { success: false, error: 'tui_only_feature' }; },
      getToolsExpanded: () => false, setToolsExpanded: () => diagnostic('setToolsExpanded'),
    };
  }
  setScope(scope: { sessionId?: string; runId?: string }) { this.scope = scope; }
  setEditorText(text: string) { this.editorText = text.slice(0, 16000); }
  private event(type: string, payload: Record<string, unknown>) { this.emit(type, payload, this.scope.sessionId, this.scope.runId); }
  private dialog(request: Pick<ExtensionUiRequestMessage, 'method' | 'title' | 'options' | 'message' | 'placeholder' | 'prefill'>, opts?: ExtensionUIDialogOptions): Promise<ExtensionUiResponseMessage> {
    const id = randomUUID();
    if (opts?.signal?.aborted) return Promise.resolve({ kind: 'extension_ui_response', id, cancelled: true });
    return new Promise(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (response: ExtensionUiResponseMessage) => {
        clearTimeout(timer); opts?.signal?.removeEventListener('abort', cancel); this.pending.delete(id);
        this.event('extension.ui_closed', { id }); resolve(response);
      };
      const cancel = () => finish({ kind: 'extension_ui_response', id, cancelled: true });
      this.pending.set(id, finish);
      opts?.signal?.addEventListener('abort', cancel, { once: true });
      const timeout = opts?.timeout === undefined ? undefined : Math.max(1, Math.min(600000, opts.timeout));
      if (timeout !== undefined) timer = setTimeout(cancel, timeout);
      this.send({ kind: 'extension_ui_request', id, ...this.scope, ...request, timeout });
    });
  }
  respond(response: ExtensionUiResponseMessage) { this.pending.get(response.id)?.(response); }
  cancelAll() { for (const [id, finish] of [...this.pending]) finish({ kind: 'extension_ui_response', id, cancelled: true }); }
}
