import { reviewImage } from './office-excerpts';
import { OfficeDesk } from './office';
import { defensePlan } from '../../../packages/contracts/src/defense';
import { defenseTables } from '../../../packages/contracts/src/slide-table';
import { defensePictures } from '../../../packages/contracts/src/defense-pictures';
import { officeDesign } from '../../../packages/contracts/src/office-design';
import { reviewRequest } from '../../../packages/contracts/src/office';
import { ModelProxy, runtimeModelInput } from './model-proxy';
import { resolveModelRules } from '../../../packages/contracts/src/model-rules';
import { ProjectTrust } from './project-trust';
import { McpConfig } from './mcp-config';
import { Marketplace } from './marketplace';
import { Automations, todayDigest, redactDigest, boundedText } from './automations';
import { EventEmitter } from 'node:events';
import { readFileSync, realpathSync, lstatSync } from 'node:fs';
import { join, basename, relative, isAbsolute, resolve, parse } from 'node:path';
import type {
  Approval,
  DomainEvent,
  HostSnapshot,
  RunSnapshot,
  ExtensionUiRequestMessage, ExtensionUiResponseMessage, ExtensionUiView, ProjectTrustRequest,
  Automation,
} from '../../../packages/contracts/src/index';
import { Store } from './store';
import { SettingsStore } from './settings';
import { Credentials } from './credentials';
import { Vault, MAX_BYTES, mime } from './vault';
import { Worker } from './runtime';
import { Skills } from './skills';
import { Account, fetchJson, providerUsage } from './account';
import { providerLabel } from '../../../packages/contracts/src/model-catalog';
import { assert, id, Serial, text, uuid, errorText, atomicWrite, hash, modelUrl as modelUrlForRules } from './util';

export const HOST_COMMANDS = new Set([
  'save_automation', 'automation_action', 'run_automation_now', 'review_learned_skill',
  'marketplace',
  'get_snapshot',
  'resolve_extension_ui', 'resolve_project_trust', 'dismiss_extension_notification',
  'list_commands', 'reload_resources', 'mcp_status', 'mcp_action', 'mcp_config', 'check_project_trust', 'open_external_url', 'editor_text',
  'create_reminder',
  'update_reminder',
  'save_settings',
  'create_session',
  'select_session',
  'set_session_archived',
  'delete_session',
  'remove_workspace',
  'send_message',
  'cancel_run',
  'stop_runtime',
  'inspect_computer_use',
  'test_connection',
  'resolve_model_config',
  'choose_workspace',
  'configure_workspace',
  'select_workspace',
  'workspace_action',
  'office_action',
  'set_access_mode',
  'resolve_approval',
  'choose_files',
  'open_asset',
  'account_login',
  'account_browser_login',
  'account_browser_cancel',
  'account_verify',
  'account_connect',
  'account_refresh',
  'account_setup_agent',
  'account_open_canvas',
  'canvas_state',
  'canvas_layout',
  'canvas_navigate',
  'account_logout',
  'provider_usage',
  'preview_asset',
  'resolve_file_reference',
  'upload_asset',
  'export_asset',
  'get_transcript',
  'steer',
  'follow_up',
  'session_tree',
  'session_fork',
  'session_navigate',
  'browser_preview',
  'browser_interact',
  'show_browser',
  'choose_skill',
  'refresh_skills',
  'skill_action',
  'side_chat_open',
  'side_chat_action',
  'embedded_browser_action',
  'embedded_browser_layout',
  'open_chat_link',
  'terminal_open',
  'terminal_write',
  'terminal_resize',
  'terminal_close',
  'open_window',
  'set_pet_visible',
  'set_pet_passthrough',
  'quit_app',
  'get_update_status',
  'check_update',
  'download_update',
  'install_update',
  'window_drag',
]);
export interface NativeActions {
  confirmComputer?(language: 'zh' | 'en', signal: AbortSignal): Promise<boolean>;
  browser?: import('./agent-browser').AgentBrowser;
  choose(kind: 'workspace' | 'files' | 'office' | 'feedback' | 'skill-folder' | 'skill-zip'): Promise<string[]>;
  openPath(path: string): Promise<void>;
  savePath(name: string): Promise<string | null>;
  dispatch(name: string, args: any, owner?: number): Promise<any>;
}
type PendingApproval = { public: Approval; scope: string; settle: (allowed: boolean) => void };
export class Host extends EventEmitter {
  readonly store: Store;
  readonly credentials: Credentials;
  readonly settings: SettingsStore;
  readonly vault: Vault;
  readonly office: OfficeDesk;
  private review?: { id: string; session: string; cancelled: boolean; owner?: number };
  readonly runtime: Worker;
  readonly modelProxy = new ModelProxy();
  readonly computer: Worker;
  readonly skills: Skills;
  readonly account: Account;
  readonly projectTrust: ProjectTrust;
  readonly mcpConfig: McpConfig;
  readonly marketplace: Marketplace;
  readonly automations: Automations;
  private automationRun?: { id: string; runId: string; sessionId: string };
  private reviewedSkillContent = new Map<string, string>();
  private pendingResourceReload = false;
  private resourceReload?: Promise<void>;
  private marketplaceProgress = '';
  private pendingExtensionUi = new Map<string, { request: ExtensionUiRequestMessage; timer: ReturnType<typeof setTimeout> }>();
  private trustRequests = new Map<string, { request: ProjectTrustRequest; settle: (value: boolean) => void }>();
  private extensionUi: ExtensionUiView = { statuses: {}, widgets: {}, notifications: [], diagnostics: [] };
  private runtimeCommands: HostSnapshot['runtimeCommands'] = [];
  private engine: HostSnapshot['engine'];
  run: RunSnapshot | null = null;
  sideChat?: { id: string; running: boolean };
  updating = false;
  pendingChanges = 0;
  private closed = false;
  private serial = new Serial();
  private approvals = new Map<string, PendingApproval>();
  private computerPrompt?: { runId: string; abort: AbortController; decision: Promise<boolean> };
  private decisions = new Map<string, boolean>();
  private revoked = new Set<string>();
  private idleTimer: ReturnType<typeof setInterval>;
  constructor(
    readonly dataDir: string,
    readonly resources: string,
    readonly version: string,
    readonly native: NativeActions,
    credentials?: Credentials,
  ) {
    super();
    this.store = new Store(dataDir);
    this.projectTrust = new ProjectTrust(this.store, resources);
    this.mcpConfig = new McpConfig(dataDir);
    this.marketplace = new Marketplace(this.store, resources, phase => { this.marketplaceProgress = phase; this.changed(); });
    this.credentials = credentials ?? new Credentials(dataDir);
    this.settings = new SettingsStore(this.store, this.credentials);
    this.vault = new Vault(this.store);
    this.office = new OfficeDesk(this.store, this.vault, (name) => this.native.savePath(name));
    this.runtime = new Worker(resources, dataDir);
    this.computer = new Worker(
      resources,
      join(dataDir, 'computer-use'),
      'codex-computer-service.mjs',
      false,
    );
    this.skills = new Skills(this.store, this.runtime, resources);
    this.account = new Account(this.credentials.system);
    this.automations = new Automations(this.store, () => this.busy() || this.pendingChanges > 0 || this.updating,
      a => this.executeAutomation(a), () => this.changed());
    this.runtime.onEvent = (e) => this.event(e);
    this.runtime.onExtensionUi = request => {
      if (this.automationRun || this.pendingExtensionUi.size >= 20 || (request.runId && (!this.mainBusy() || request.runId !== this.run?.id))) {
        this.runtime.resolveExtensionUi({ kind: 'extension_ui_response', id: request.id, cancelled: true }); return;
      }
      const timer = setTimeout(() => this.finishExtensionUi({ kind: 'extension_ui_response', id: request.id, cancelled: true }), request.timeout ?? 600000);
      this.pendingExtensionUi.set(request.id, { request: { ...request, createdAt: Date.now() }, timer }); this.changed();
    };
    this.runtime.onTool = (r) => this.tool(r).finally(() => this.changed());
    this.runtime.onChange = () => this.changed();
    this.runtime.onExit = () => {
      this.modelProxy.close();
      this.cancelExtensionUi();
      this.extensionUi = { statuses: {}, widgets: {}, notifications: [], diagnostics: [] };
      this.sideChat = undefined;
      if (this.run && this.mainBusy()) {
        this.endPermissions(this.run.id);
        this.run.status = 'interrupted';
        this.persistRun();
      }
      this.computer.stop();
    };
    this.idleTimer = setInterval(() => {
      if (!this.busy() && Date.now() - this.runtime.lastActivity > 300000 && this.runtime.child)
        this.runtime.stop();
    }, 15000);
    this.idleTimer.unref();
  }
  changed() {
    // Native quit can close SQLite synchronously before dispatch returns.
    if (this.closed) return;
    this.native.browser?.sync(this.store.get('activeSessionId'));
    this.emit('host-changed');
  }
  mainBusy() {
    return this.run !== null && ['starting', 'running'].includes(this.run.status);
  }
  busy() {
    return !!this.review || !!this.automationRun || this.pendingResourceReload || !!this.resourceReload || this.mainBusy() || this.sideChat?.running === true;
  }
  async prepareUpdateInstall() {
    await this.serial.run(() => {
      assert(!this.closed, 'The application is closing');
      assert(!this.updating, 'The application is restarting to install an update.');
      assert(!this.busy() && this.pendingChanges === 0,
        'Save your settings and finish or stop the current task before updating.');
      try {
        this.store.backup(join(this.dataDir, `before-update-${Date.now()}-${uuid()}.sqlite`));
      } catch {
        throw new Error('Cannot create the update backup. The update was not installed.');
      }
      this.updating = true;
    });
  }
  cancelUpdateInstall() {
    this.updating = false;
    this.changed();
  }
  private idle() {
    assert(!this.updating, 'The application is restarting to install an update');
    assert(!this.busy(), 'Wait for the current task before changing this setting');
  }
  private persistRun() {
    const r = this.run;
    if (r)
      this.store.run(
        'UPDATE runs SET status=?,error=? WHERE id=?',
        r.status,
        r.error ?? null,
        r.id,
      );
  }
  private finishExtensionUi(response: ExtensionUiResponseMessage) {
    const pending = this.pendingExtensionUi.get(response.id);
    if (!pending) return;
    if (pending.request.method === 'editor' && !response.cancelled && typeof response.value === 'string' && pending.request.runId)
      this.reviewedSkillContent.set(pending.request.runId, hash(response.value));
    clearTimeout(pending.timer); this.pendingExtensionUi.delete(response.id);
    this.runtime.resolveExtensionUi(response); this.changed();
  }
  private cancelExtensionUi(runId?: string) {
    for (const [id, pending] of [...this.pendingExtensionUi])
      if (!runId || pending.request.runId === runId) this.finishExtensionUi({ kind: 'extension_ui_response', id, cancelled: true });
  }
  private async openExternal(value: unknown) {
    const url = new URL(text(value, 4096, 'External URL'));
    assert(!url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))), 'External URL is not allowed');
    return this.native.dispatch('open_external_url', { url: url.href });
  }
  private async ensureProjectTrust(root: string): Promise<boolean> {
    const { required } = await this.runtime.request('check_project_trust', { root });
    const saved = await this.projectTrust.decision(root);
    if (!required) return saved ?? true;
    if (saved !== null) return saved;
    const request: ProjectTrustRequest = { id: uuid(), root, resources: this.projectTrust.resourcesAt(root) };
    const decision = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => { this.trustRequests.delete(request.id); resolve(false); this.changed(); }, 120000);
      this.trustRequests.set(request.id, { request, settle: value => { clearTimeout(timer); resolve(value); } }); this.changed();
    });
    await this.projectTrust.set(root, decision); return decision;
  }
  private trustedSkills(settings: ReturnType<SettingsStore['get']>, workspace: ReturnType<Store['workspace']>, trusted: boolean) {
    const bindings = this.skills.bindings(settings, workspace);
    if (trusted || !workspace) return bindings;
    const projectRoots = [workspace.root, ...this.skills.execution(settings, workspace).skillDirs.slice(0, -4)];
    return bindings.filter(skill => {
      return projectRoots.every(root => {
        const path = relative(root, skill.root);
        return path === '..' || path.startsWith('..\\') || path.startsWith('../') || isAbsolute(path);
      });
    });
  }
  private async resourceParams() {
    const settings = this.settings.get();
    const workspace = this.store.workspace(this.store.get('activeSessionId')!);
    const projectTrusted = workspace ? await this.ensureProjectTrust(workspace.root) : false;
    return { cwd: workspace?.root ?? this.skills.execution(settings, null)?.cwd ?? this.dataDir, projectTrusted,
      skills: this.trustedSkills(settings, workspace, projectTrusted) };
  }
  snapshot(): HostSnapshot {
    const settings=this.settings.get();
    return {
      automations: this.automations.list(), automationRuns: this.automations.runs(), dueAutomations: [...this.automations.dueAutomations.keys()],
      marketplaceProgress: this.marketplaceProgress,
      appVersion: this.version,
      settings,
      skills: this.skills.catalog(),
      reminders: this.store.reminders(),
      sessions: this.store.sessions(settings.provider, this.mainBusy() ? this.run?.sessionId : undefined),
      archivedSessions: this.store.archived() as any,
      workspaces: this.store.workspaces(),
      activeSessionId: this.store.get('activeSessionId')!,
      runtime: { ...this.runtime.status },
      run: this.run ? { ...this.run } : null,
      assets: this.vault.list(),
      approvals: [...this.approvals.values()].map((a) => a.public),
      account: this.account.view,
      pendingExtensionUi: [...this.pendingExtensionUi.values()].map(p => p.request),
      projectTrustRequests: [...this.trustRequests.values()].map(p => p.request),
      extensionUi: this.extensionUi,
      runtimeCommands: this.runtimeCommands,
      engine: ['ready', 'busy'].includes(this.runtime.status.state) ? this.engine : undefined,
      modelProxyActive: this.modelProxy.active,
    };
  }
  private event(e: DomainEvent) {
    if (e.type === 'office.preview') {
      const active = this.review;
      if (
        active && !active.cancelled && active.id === e.payload.id &&
        active.session === this.store.get('activeSessionId')
      ) this.emit('office-preview', active.owner, e.payload);
      return;
    }
    if (e.type === 'resources.commands' && e.payload.engine) this.engine = e.payload.engine as HostSnapshot['engine'];
    if (e.type === 'resources.commands' && Array.isArray(e.payload.commands)) this.runtimeCommands = e.payload.commands as HostSnapshot['runtimeCommands'];
    const ui = this.extensionUi;
    if (e.type.startsWith('extension.') || e.type === 'queue.updated') {
      if (e.sessionId && ui.sessionId !== e.sessionId) {
        ui.sessionId = e.sessionId; ui.statuses = {}; ui.widgets = {}; ui.editor = undefined; ui.queue = undefined;
      }
      const p = e.payload;
      if (e.type === 'extension.ui_closed') {
        const pending = this.pendingExtensionUi.get(String(p.id)); clearTimeout(pending?.timer); this.pendingExtensionUi.delete(String(p.id));
      }
      if (e.type === 'extension.status') { if (p.text === undefined) delete ui.statuses[String(p.key)]; else ui.statuses[String(p.key)] = String(p.text).slice(0, 4000); }
      if (e.type === 'extension.widget') { if (!Array.isArray(p.lines)) delete ui.widgets[String(p.key)]; else ui.widgets[String(p.key)] = { lines: p.lines.slice(0, 100).map(String), placement: p.placement === 'belowEditor' ? 'belowEditor' : 'aboveEditor' }; }
      if (e.type === 'extension.notify') ui.notifications = [...ui.notifications, { id: uuid(), message: String(p.message).slice(0, 6000), notifyType: String(p.notifyType), createdAt: Date.now() }].slice(-20);
      if (e.type === 'extension.title') ui.title = String(p.title).slice(0, 200);
      if (e.type === 'extension.editor_text') ui.editor = { text: String(p.text).slice(0, 16000), revision: (ui.editor?.revision ?? 0) + 1 };
      if (e.type === 'extension.diagnostic') ui.diagnostics = [...ui.diagnostics, { message: String(p.message), code: typeof p.code === 'string' ? p.code : undefined }].slice(-50);
      if (e.type === 'queue.updated') ui.queue = { steering: Array.isArray(p.steering) ? p.steering.map(String) : [], followUp: Array.isArray(p.followUp) ? p.followUp.map(String) : [] };
    }
    if (e.type === 'side_chat.finished' && this.sideChat?.id === e.payload.id)
      this.sideChat!.running = false;
    if (
      ['run.completed', 'run.failed', 'run.cancelled'].includes(e.type) &&
      e.runId === this.run?.id
    ) {
      this.endPermissions(e.runId!);
      this.extensionUi.queue = undefined;
      this.computer.stop();
      this.run!.status = e.type.slice(4) as RunSnapshot['status'];
      this.run!.error = typeof e.payload.error === 'string' ? e.payload.error : undefined;
      this.persistRun();
      this.runtime.status.state = 'ready';
      if (this.pendingResourceReload && !this.resourceReload) {
        // Let the Runtime finish run.finally before issuing the next stdio request.
        this.resourceReload = this.reloadForgedResources(e.sessionId!).finally(() => {
          this.pendingResourceReload = false; this.resourceReload = undefined; this.changed();
        });
      }
    }
    this.emit('domain-event', e);
    if (!['message.delta', 'tool.progress', 'context.updated'].includes(e.type)) this.changed();
  }
  private identity(request: any) {
    assert(
      this.run && this.mainBusy() && !this.revoked.has(this.run.id),
      'No active task is authorized to call a tool',
    );
    assert(
      request.runId === this.run.id && request.sessionId === this.run.sessionId,
      'Tool request belongs to another task',
    );
    return this.run;
  }
  endPermissions(run: string) {
    this.native.browser?.end(run);
    this.reviewedSkillContent.delete(run);
    this.cancelExtensionUi(run);
    this.revoked.add(run);
    if (this.computerPrompt?.runId === run) {
      this.computerPrompt.abort.abort();
      this.computerPrompt = undefined;
    }
    for (const [scope] of this.decisions)
      if (scope.startsWith(`${run}:`)) this.decisions.delete(scope);
    for (const [aid, p] of this.approvals)
      if (p.public.runId === run) {
        this.approvals.delete(aid);
        p.settle(false);
      }
    this.changed();
  }
  private capability(name: string) {
    assert(['office', 'browser', 'computer', 'canvas'].includes(name), 'Unknown capability');
    assert(
      (this.settings.get().capabilities as any)[name] === true,
      `Enable the ${name} capability in Settings first`,
    );
  }
  private async confirmComputer(request: { runId: string; sessionId: string }) {
    const run = this.identity(request);
    const key = run.id + ':computer:control';
    const deny = 'Computer Use was denied for this task. No computer access was granted.';
    if (this.decisions.has(key)) {
      assert(this.decisions.get(key), deny);
      return;
    }
    // Concurrent calls share one prompt. Only the native dialog can grant access.
    if (!this.computerPrompt) {
      const abort = new AbortController();
      const { signal } = abort;
      const language = this.settings.get().language;
      const timer = setTimeout(() => abort.abort(), 120000);
      const decision = Promise.race([
        new Promise<boolean>(resolve => signal.addEventListener('abort', () => resolve(false), { once: true })),
        this.native.confirmComputer!(language, signal),
      ]).finally(() => clearTimeout(timer));
      this.computerPrompt = { runId: run.id, abort, decision };
    }
    const prompt = this.computerPrompt;
    try {
      const allowed = await prompt.decision;
      this.identity(request);
      assert(!prompt.abort.signal.aborted, 'Computer Use approval timed out. Retry and respond to the Waven dialog within 2 minutes.');
      this.decisions.set(key, allowed === true);
      assert(allowed === true, deny);
    } finally {
      if (this.computerPrompt === prompt) this.computerPrompt = undefined;
    }
  }
  private async approval(
    request: any,
    capability: Approval['capability'],
    scope: string,
    summary: string,
    plugin?: Approval['plugin'],
  ) {
    assert(!this.automationRun, 'Unattended automation cannot wait for interactive approval');
    this.identity(request);
    const key = `${request.runId}:${capability}:${scope}`;
    if (this.decisions.has(key)) {
      assert(this.decisions.get(key), 'The user denied this task permission');
      return;
    }
    const aid = uuid();
    const allowed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.approvals.delete(aid);
        resolve(false);
        this.changed();
      }, 120000);
      this.approvals.set(aid, {
        public: {
          id: aid,
          runId: request.runId,
          capability,
          summary: summary.slice(0, 1000),
          ...(plugin ? { plugin } : {}),
          createdAt: Date.now(),
          once: scope.startsWith('action:'),
        },
        scope: key,
        settle: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
      });
      this.changed();
    });
    this.identity(request);
    assert(allowed, 'Permission denied or expired; no permission was granted');
    if (capability !== 'plugins') this.capability(capability);
  }
  async tool(request: any): Promise<any> {
    if (request.name === 'open_external_url') { assert(!this.automationRun, 'Unattended automation cannot open external URLs'); return this.openExternal(request.args?.url); }
    const run = this.identity(request),
      args = request.args ?? {};
    if (this.automationRun) assert(['stage_learned_skill', 'reload_skills', 'read_asset', 'create_artifact'].includes(request.name), 'Unattended operation requires human review and was denied immediately');
    switch (request.name) {
      case 'install_forged_plugin': {
        const workspace = this.store.workspace(run.sessionId);
        assert(workspace || this.settings.get().capabilities.local !== false, 'Enable local file tools before forging plugins');
        const directory = this.forgedDirectory(args.directory, run.sessionId);
        const inspected = this.marketplace.inspectFolder(directory);
        await this.approval(request, 'plugins', `action:plugin-install:${uuid()}`,
          `安装插件需本次人工批准 / Approve this plugin installation: ${inspected.name} ${inspected.version}`, inspected);
        assert(this.forgedDirectory(args.directory, run.sessionId) === directory, 'Plugin directory changed after review');
        const installed = await this.marketplace.install(directory, { sha256: inspected.sha256, forged: true });
        this.pendingResourceReload = true; this.changed();
        return { installed: true, name: installed.name, sha256: installed.sha256, reload: 'after-turn', message: '已安装，回合结束后自动加载 / Installed; resources load automatically after this turn' };
      }
      case 'stage_learned_skill': {
        const reviewed = !this.automationRun && this.reviewedSkillContent.get(run.id) === hash(String(args.content));
        const result = await this.skills.stage(args, reviewed, value => this.credentials.redact(value));
        if (this.automationRun) this.store.run('UPDATE automation_runs SET staged_skills_count=staged_skills_count+1 WHERE id=?', this.automationRun.id);
        this.reviewedSkillContent.delete(run.id); this.changed(); return result;
      }
      case 'list_reminders':
        return this.store.reminders();
      case 'create_reminder': {
        assert(
          (args.delay_seconds !== undefined) !== (args.due_at !== undefined),
          'Provide exactly one of delay_seconds and due_at',
        );
        let dueAt: number;
        if (args.delay_seconds !== undefined) {
          assert(
            Number.isInteger(args.delay_seconds) &&
              args.delay_seconds >= 1 &&
              args.delay_seconds <= 316224000,
            'Invalid reminder duration',
          );
          dueAt = Date.now() + args.delay_seconds * 1000;
        } else {
          assert(
            typeof args.due_at === 'string' && /(Z|[+-]\d{2}:\d{2})$/.test(args.due_at),
            'Use an ISO 8601 datetime with a timezone',
          );
          dueAt = Date.parse(args.due_at);
        }
        return this.store.createReminder(args.title, dueAt, request.operationId);
      }
      case 'reload_skills': {
        const result = await this.skills.refresh(
          this.settings.get(),
          this.store.workspace(run.sessionId),
        );
        this.identity(request);
        const workspace = this.store.workspace(run.sessionId);
        return { ...result, skills: this.trustedSkills(this.settings.get(), workspace, workspace ? await this.projectTrust.decision(workspace.root) === true : false) };
      }
      case 'canvas_tool': {
        this.capability('canvas');
        assert(this.account.view.status === 'signed_in', 'Sign in to connect Canvas');
        assert(
          [
            'workbench_image_get_config',
            'workbench_image_generate',
            'generation_get_status',
          ].includes(args.name),
          'Unsupported Canvas tool',
        );
        assert(
          args.input && typeof args.input === 'object' && !Array.isArray(args.input),
          'Invalid Canvas tool input',
        );
        if (args.name === 'workbench_image_generate') {
          text(args.input.prompt, 8000, 'Image prompt');
          assert(
            args.input.count == null ||
              (Number.isInteger(args.input.count) &&
                args.input.count >= 1 &&
                args.input.count <= 4),
            'Choose between 1 and 4 images',
          );
        }
        const canvasState = await this.native.dispatch('canvas_state', {});
        assert(!canvasState.webOnly, 'Canvas web mode does not support agent tools.');
        if (!canvasState.connected) {
          const connection = await this.account.canvasLogin();
          this.identity(request);
          await this.native.dispatch('canvas_connect', { connection, theme: 'light' });
        }
        let result = await this.native.dispatch('canvas_tool', args);
        if (args.name === 'workbench_image_get_config')
          result = { ...result, countRange: { min: 1, max: 4 } };
        if (args.name === 'generation_get_status') {
          const wait = args.input.waitSeconds ?? 5;
          assert(
            Number.isInteger(wait) && wait >= 0 && wait <= 15,
            'Canvas status wait must be between 0 and 15 seconds',
          );
          const deadline = Date.now() + wait * 1000;
          while (
            Date.now() < deadline &&
            (result.tasks ?? []).some(
              (task: any) => task.status === 'queued' || task.status === 'running',
            )
          ) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            this.identity(request);
            result = await this.native.dispatch('canvas_tool', args);
          }
        }
        this.identity(request);
        const assets = [];
        if (args.name === 'generation_get_status')
          for (const task of (result.tasks ?? []).slice(0, 1)) {
            if (task.status !== 'succeeded' || task.id !== args.input.taskId) continue;
            for (const output of (task.outputs ?? []).slice(0, 4)) {
              const file = await this.native.dispatch('canvas_file', { key: output.storageKey });
              this.identity(request);
              assets.push(
                this.vault.create(
                  run.sessionId,
                  'canvas-' + hash(output.storageKey).slice(0, 12) + '.' + file.extension,
                  'artifact',
                  decode(file.dataBase64),
                  'canvas:' + run.id + ':' + hash(output.storageKey),
                ),
              );
            }
          }
        return { ...result, assets };
      }
      case 'check_capability':
        this.capability(args.capability);
        if (args.workspaceId !== undefined) {
          assert(this.store.workspace(run.sessionId)?.id === args.workspaceId, 'Workspace changed');
        }
        return { allowed: true };
      case 'request_approval': {
        this.capability(args.capability);
        assert(args.capability === 'browser', 'Unsupported approval category');
        const url = new URL(args.origin);
        assert(
          ['http:', 'https:'].includes(url.protocol) && url.origin === args.origin,
          'Use a valid HTTP(S) origin',
        );
        const access =
          args.access === 'action' ? 'action' : args.access === 'read' ? 'read' : 'write';
        const scope =
          access === 'action'
            ? `action:${url.origin}:${text(request.operationId, 200, 'Operation ID')}`
            : `${access}:${url.origin}`;
        if (this.settings.get().accessMode === 'full') return { allowed: true };
        await this.approval(
          request,
          'browser',
          scope,
          `${access === 'read' ? '允许本任务访问并读取 / Allow this task to read' : access === 'action' ? '确认本次敏感操作 / Confirm this sensitive action' : '允许本任务填写和点击 / Allow this task to fill and click'}\n${url.origin}\n${String(args.summary ?? 'Browser action')}`,
        );
        return { allowed: true };
      }
      case 'read_image_attachment': {
        const value = this.vault.read(args.assetId, run.sessionId),
          type = mime(value.asset.extension);
        assert(type, 'Select a PNG, JPEG or WebP image');
        return { mimeType: type, dataBase64: value.dataBase64 };
      }
      case 'read_asset':
        this.capability('office');
        return this.vault.read(args.assetId, run.sessionId);
      case 'create_artifact':
        this.capability('office');
        return this.vault.create(
          run.sessionId,
          args.name,
          'artifact',
          decode(args.dataBase64),
          text(request.operationId, 200, 'Operation ID'),
          null,
          this.office.origin(run.sessionId, args.name, args.origin),
        );
      case 'browser_execute':
      case 'browser_download': {
        this.capability('browser');
        const execute = request.name === 'browser_execute';
        let download;
        if (execute) {
          const browser = this.native.browser;
          assert(browser, 'Embedded browser unavailable');
          const result = await browser.execute(run.id, args.action, args.input, async (origin, access, summary) => {
            await this.tool({ ...request, name: 'request_approval', operationId: uuid(),
              args: { capability: 'browser', origin, access, summary } });
          });
          this.identity(request);
          this.capability('browser');
          if (args.action !== 'download') return result;
          download = result;
        } else {
          download = { name: args.name, bytes: decode(args.dataBase64) };
        }
        const { name, bytes } = download;
        assert(typeof name === 'string' && /\.(csv|txt|json|md|docx|xlsx|pptx)$/i.test(name), 'Only supported documents can be downloaded');
        const asset = this.vault.create(run.sessionId, name, 'artifact', bytes,
          text(request.operationId, 200, 'Operation ID'));
        const saved = this.vault.read(asset.id, run.sessionId);
        assert(saved.asset.name === name && bytes.equals(Buffer.from(saved.dataBase64, 'base64')), 'Download verification failed');
        return { evidence: 'downloaded', assetId: asset.id, name, size: asset.size, sha256: hash(bytes),
          note: 'File integrity verified. Check document contents separately.' };
      }
      case 'register_browser_process':
        assert(Number.isInteger(args.pid) && args.pid > 1, 'Invalid browser process');
        this.capability('browser');
        this.runtime.registerProcess(args.pid);
        return { registered: true }; // Private runtime descendants are owned by its process tree.
      case 'computer_describe':
      case 'computer_execute': {
        this.capability('computer');
        assert(
          this.settings.get().provider.vision,
          'Enable image input for a vision-capable model before using Computer Use',
        );
        if (request.name === 'computer_execute') {
          validateComputer(args);
          if (this.native.confirmComputer) await this.confirmComputer(request);
          else await this.approval(
            request,
            'computer',
            'control',
            '允许本任务读取屏幕并控制电脑？截图会发送给当前模型服务并随对话保存。可随时停止任务。\nAllow this task to read the screen and control your computer? Screenshots go to your model service and are saved with the conversation. Stop at any time.',
          );
        }
        this.identity(request);
        this.capability('computer');
        assert(this.settings.get().provider.vision, 'Enable image input for a vision-capable model before using Computer Use');
        return this.computer.request(
          request.name === 'computer_execute' ? 'execute' : 'describe',
          args,
          150000,
        );
      }
      default:
        throw new Error('This tool is not available in this product');
    }
  }
  private forgedDirectory(value: unknown, sessionId: string) {
    const source = text(value, 4096, 'Plugin directory');
    assert(isAbsolute(source) && lstatSync(source).isDirectory() && !lstatSync(source).isSymbolicLink(), 'Use a real absolute plugin directory');
    const directory = realpathSync.native(source), workspace = this.store.workspace(sessionId);
    const within = (root: string, path: string, allowRoot = false) => {
      const rel = relative(root, path); return (allowRoot || !!rel) && rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel);
    };
    const agentWorkspace = realpathSync.native(join(this.dataDir, 'agent-workspace'));
    assert((workspace && within(realpathSync.native(workspace.root), directory) || within(agentWorkspace, directory)) && directory !== parse(directory).root, 'Plugin directory must stay inside the current workspace');
    const privateRoot = realpathSync.native(this.dataDir);
    assert(!within(privateRoot, directory, true) || within(agentWorkspace, directory), 'Application private directories are forbidden');
    for (const root of [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean) as string[])
      assert(!within(resolve(root), directory, true), 'System directories are forbidden');
    assert(!relative(workspace?.root ?? agentWorkspace, directory).split(/[\\/]/).some(p => p === '.git'), 'Git metadata is forbidden');
    return directory;
  }
  private async reloadForgedResources(sessionId: string) {
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      const settings = this.settings.get(), workspace = this.store.workspace(sessionId);
      const trusted = workspace ? await this.projectTrust.decision(workspace.root) === true : false;
      this.marketplaceProgress = 'Reloading';
      await this.runtime.request('reload_resources', { cwd: workspace?.root ?? this.skills.execution(settings, null).cwd, projectTrusted: trusted, skills: this.trustedSkills(settings, workspace, trusted) });
      this.marketplaceProgress = 'Ready';
      this.extensionUi.notifications.push({ id: uuid(), message: '插件已加载，新命令可立即使用 / Plugin loaded; new commands are ready', notifyType: 'info', createdAt: Date.now() });
    } catch (error) {
      this.marketplaceProgress = 'Reload failed';
      this.extensionUi.diagnostics.push({ message: `插件已安装但加载失败 / Plugin installed but reload failed: ${boundedText(await this.credentials.redact(errorText(error)), 500)}` });
    }
  }
  async command(name: string, args: any = {}, owner?: number): Promise<any> {
    assert(!this.closed, 'The application is closing');
    assert(HOST_COMMANDS.has(name), 'Unknown desktop command');
    assert(args && typeof args === 'object' && !Array.isArray(args), 'Invalid command arguments');
    if (name === 'get_snapshot') return this.snapshot();
    // Geometry and live view reads never mutate the conversation snapshot.
    // Waiting for unrelated model work here leaves native views over dialogs.
    if (
      name === 'embedded_browser_layout' || name === 'canvas_layout' ||
      name === 'terminal_resize' || name === 'canvas_state' ||
      (name === 'embedded_browser_action' && args.action === 'state')
    ) {
      assert(!this.updating, 'The application is restarting to install an update');
      return this.native.dispatch(name, args, owner);
    }
    if (name === 'office_action') {
      const session = id(args.sessionId);
      if (args.action === 'cancel') {
        const review = this.review;
        if (review && review.id === id(args.id) && review.session === session) {
          review.cancelled = true;
          if (this.runtime.child) await this.runtime.request('office_cancel', { id: review.id });
        }
        return;
      }
      assert(!this.updating, 'The application is restarting to install an update');
      this.capability('office');
      if (args.action === 'review') return this.officeReview(session, args, owner);
      if (args.action === 'replace') this.idle();
      this.pendingChanges++;
      try {
        if (args.action === 'defense') {
          assert(session === this.store.get('activeSessionId'), 'Conversation changed');
          this.store.requireSession(session);
          const zh = this.settings.get().language === 'zh';
          const result = await this.runtime.request('office_defense', {
            slides: defensePlan(args.slides, Array.isArray(args.labels) ? args.labels.length : 0),
            design: officeDesign(args.design),
            tables: defenseTables(args.tables, Array.isArray(args.slides) ? args.slides.length : 0),
            pictures: defensePictures(args.pictures, Array.isArray(args.slides) ? args.slides.length : 0),
            labels: args.labels,
            zh,
          });
          this.capability('office');
          assert(session === this.store.get('activeSessionId'), 'Conversation changed');
          const asset = this.vault.create(
            session,
            this.vault.nextPresentationName(session, zh ? '毕业答辩' : 'Thesis defense'),
            'artifact',
            decode(result),
          );
          this.changed();
          return asset;
        }
        const result = await this.office.run(session, args);
        if (args.action === 'excerpt') this.changed();
        return result;
      } finally {
        this.pendingChanges--;
      }
    }
    // Network checks and downloads must not hold task/settings admission.
    // Installation acquires it only for the final idle check and data backup.
    if (['get_update_status', 'check_update', 'download_update', 'install_update'].includes(name)) {
      assert(!this.updating || name === 'get_update_status', 'The application is restarting to install an update');
      return this.native.dispatch(name, args, owner);
    }
    // Responses must bypass the admission queue: the command holding it may await this UI.
    if (name === 'resolve_extension_ui') {
      const pending = this.pendingExtensionUi.get(id(args.id));
      assert(pending, 'Extension request expired');
      assert(args.value === undefined || (typeof args.value === 'string' && Buffer.byteLength(args.value) <= (pending.request.method === 'editor' ? 65536 : 16000)), 'Invalid extension response');
      if (pending.request.method === 'select' && !args.cancelled) assert(pending.request.options?.includes(args.value), 'Invalid extension selection');
      this.finishExtensionUi({ kind: 'extension_ui_response', id: args.id, value: args.value, confirmed: args.confirmed === true, cancelled: args.cancelled === true }); return;
    }
    if (name === 'resolve_project_trust') {
      const pending = this.trustRequests.get(id(args.id)); assert(pending, 'Project trust request expired');
      assert(typeof args.trusted === 'boolean', 'Invalid trust decision');
      this.trustRequests.delete(args.id); pending.settle(args.trusted); this.changed(); return;
    }
    if (name === 'dismiss_extension_notification') { this.extensionUi.notifications = this.extensionUi.notifications.filter(n => n.id !== args.id); this.changed(); return; }
    if (name === 'cancel_run') {
      assert(this.mainBusy(), 'No active task'); const run = this.run!;
      assert((args.runId === undefined || args.runId === run.id) &&
        (args.sessionId === undefined || args.sessionId === run.sessionId), 'No matching active session');
      this.revoked.add(run.id); this.computer.stop();
      try { return await this.runtime.request('cancel', { runId: run.id }); }
      finally { this.endPermissions(run.id); }
    }
    if (name === 'resolve_approval') {
      const p = this.approvals.get(id(args.id));
      assert(p, 'Permission request expired');
      assert(typeof args.allow === 'boolean', 'Invalid approval decision');
      this.identity({ runId: p.public.runId, sessionId: this.run?.sessionId });
      this.approvals.delete(args.id);
      this.decisions.set(p.scope, args.allow);
      p.settle(args.allow);
      this.changed();
      return;
    }
    if (name.startsWith('account_')) {
      if (name === 'account_browser_cancel') { this.account.cancelBrowserLogin(); this.changed(); return; }
      const configuring = [
        'account_login',
        'account_browser_login',
        'account_verify',
        'account_connect',
        'account_setup_agent',
        'account_open_canvas',
        'account_logout',
      ].includes(name);
      if (configuring) this.pendingChanges++;
      return this.serial
        .run(async () => {
          assert(!this.closed, 'The application is closing');
          if (configuring) this.idle();
          try {
            let result;
            switch (name) {
              case 'account_browser_login':
                await this.native.dispatch('canvas_clear', {}, owner);
                result = await this.account.browserLogin(args.baseUrl,
                  url => this.native.dispatch('open_external_url', { url }, owner),
                  () => this.changed(),
                  async () => {
                    this.pendingChanges++;
                    try {
                      await this.serial.run(async () => {
                        if (this.closed || this.account.view.status !== 'signed_in') return;
                        try { this.idle(); await this.account.setupAgent(this.settings); }
                        catch { this.account.view.agentConnection = { status: 'error', error: 'Could not connect account models. Retry the connection.' }; }
                        this.changed();
                        await this.native.dispatch('open_window', { kind: 'workbench' }, owner).catch(() => {});
                      });
                    } finally { this.pendingChanges--; }
                  });
                break;
              case 'account_login':
                await this.native.dispatch('canvas_clear', {}, owner);
                result = await this.account.login(args.baseUrl, args.username, args.password);
                break;
              case 'account_verify':
                result = await this.account.verify(args.code);
                break;
              case 'account_connect':
                await this.native.dispatch('canvas_clear', {}, owner);
                result = await this.account.connect(args.baseUrl, args.userId, args.accessToken);
                break;
              case 'account_setup_agent':
                result = await this.account.setupAgent(this.settings);
                break;
              case 'account_refresh':
                result = await this.account.refresh();
                break;
              case 'account_open_canvas': {
                const connection = await this.account.canvasLogin({ interactive: true });
                result = await this.native.dispatch(
                  'canvas_connect',
                  { connection, theme: args.theme },
                  owner,
                );
                break;
              }
              case 'account_logout':
                await this.native.dispatch('canvas_clear', {}, owner);
                result = await this.account.logout(this.settings);
            }
            if (
              ['account_login', 'account_verify', 'account_connect'].includes(name) &&
              this.account.view.status === 'signed_in'
            ) {
              try {
                result = await this.account.setupAgent(this.settings);
              } catch {
                this.account.view.agentConnection = {
                  status: 'error',
                  error: 'Could not connect account models. Retry the connection.',
                };
              }
            }
            this.changed();
            return result;
          } finally {
            this.changed();
          }
        })
        .finally(() => {
          if (configuring) this.pendingChanges--;
        });
    }
    // Native dialogs do not hold task admission while a user makes a selection.
    let chosen: string[] | undefined;
    if (['choose_workspace', 'choose_files', 'choose_skill'].includes(name))
      chosen = await this.native.choose(
        name === 'choose_workspace'
          ? 'workspace'
          : name === 'choose_files'
            ? args.kind === 'office' || args.kind === 'feedback' ? args.kind : 'files'
            : args.kind === 'folder'
              ? 'skill-folder'
              : 'skill-zip',
      );
    const protectedChange = [
      'send_message',
      'save_settings',
      'side_chat_action',
      'workspace_action',
      'choose_skill',
      'refresh_skills',
      'skill_action',
    ].includes(name);
    if (protectedChange) this.pendingChanges++;
    return this.serial
      .run(async () => {
        assert(!this.closed, 'The application is closing');
        assert(
          !this.updating || name === 'get_update_status',
          'The application is restarting to install an update',
        );
        let result: any;
        switch (name) {
          case 'save_automation': result = this.automations.save(args); break;
          case 'automation_action': this.automations.change(args.id, args.action, args.enabled); break;
          case 'run_automation_now': result = this.automations.runNow(args.id); break;
          case 'review_learned_skill': this.idle(); result = this.skills.review(args.id, args.decision); break;
          case 'create_reminder':
            result = this.store.createReminder(args.title, args.dueAt, args.operationId);
            break;
          case 'update_reminder':
            this.store.updateReminder(args.id, args.revision, args.action);
            break;
          case 'save_settings':
            this.idle();
            await this.settings.save(
              args.settings,
              args.apiKey,
              args.credentialProviderId,
              args.apiKeys,
            );
            break;
          case 'set_access_mode':
            this.idle();
            this.settings.setMode(args.mode);
            break;
          case 'create_session':
            if (args.workspaceId) await this.ensureProjectTrust(this.store.workspaces().find(w => w.id === args.workspaceId)!.root);
            result = this.store.beginDraft(args.workspaceId ?? null);
            break;
          case 'select_session':
            this.store.requireSession(args.id);
            if (this.store.workspace(args.id)) await this.ensureProjectTrust(this.store.workspace(args.id)!.root);
            this.store.set('activeSessionId', args.id);
            break;
          case 'set_session_archived':
            assert(
              !(this.mainBusy() && this.run?.sessionId === args.id),
              'Stop this conversation task first',
            );
            this.store.archive(args.id, args.archived === true);
            break;
          case 'delete_session':
            assert(
              !(this.mainBusy() && this.run?.sessionId === args.id),
              'Stop this conversation task first',
            );
            this.store.deleteSession(args.id, (a) => this.vault.path(a));
            break;
          case 'remove_workspace':
            this.idle();
            this.store.removeWorkspace(args.id);
            break;
          case 'select_workspace':
            this.idle();
            if (args.workspaceId) await this.ensureProjectTrust(this.store.workspaces().find(w => w.id === args.workspaceId)!.root);
            this.store.bindWorkspace(args.sessionId, args.workspaceId ?? null);
            break;
          case 'configure_workspace': {
            this.idle();
            const w = this.store.workspace(args.sessionId);
            assert(w, 'Open a project folder first');
            if (args.close) this.store.bindWorkspace(args.sessionId, null);
            else {
              assert(typeof args.commands === 'boolean', 'Invalid command permission');
              this.store.run(
                'UPDATE workspaces SET commands=? WHERE id=?',
                Number(args.commands),
                w.id,
              );
            }
            break;
          }
          case 'choose_workspace': {
            this.idle();
            if (!chosen?.length) return null;
            if (args.sessionId) this.store.requireSession(args.sessionId);
            const inspected = await this.runtime.request('workspace_inspect', {
              root: realpathSync.native(chosen[0]),
            });
            result = this.store.registerWorkspace(inspected.root, inspected.name);
            await this.ensureProjectTrust(inspected.root);
            if (args.sessionId) this.store.bindWorkspace(args.sessionId, result.id);
            break;
          }
          case 'workspace_action': {
            assert(
              [
                'workspace_files',
                'workspace_index',
                'workspace_read',
                'workspace_save',
                'workspace_git',
              ].includes(args.action),
              'Unknown workspace action',
            );
            if (args.action === 'workspace_save') this.idle();
            const w = this.store.workspace(args.sessionId);
            assert(w, 'Open a project folder first');
            assert(
              args.args && typeof args.args === 'object' && !Array.isArray(args.args),
              'Invalid workspace arguments',
            );
            return this.runtime.request(args.action, { ...args.args, root: w.root });
          }
          case 'send_message':
            return this.send(args);
          case 'check_project_trust': {
            const root = realpathSync.native(text(args.root, 4096, 'Project path'));
            return { root, decision: await this.projectTrust.decision(root), resources: this.projectTrust.resourcesAt(root), ...(await this.runtime.request('check_project_trust', { root })) };
          }
          case 'open_external_url': return this.openExternal(args.url);
          case 'editor_text': return this.runtime.request('editor_text', { text: String(args.text ?? '').slice(0, 16000) });
          case 'marketplace': {
            if (!args.action || args.action === 'discover') return this.marketplace.discover(String(args.query ?? '').slice(0, 200), args.online === true);
            if (args.action === 'installed') return this.marketplace.installed();
            this.idle();
            if (args.action === 'curated_url') { this.marketplace.configureCurated(String(args.url ?? '')); return this.marketplace.discover(); }
            if (['install', 'update'].includes(args.action)) assert(args.confirmed === true, 'Package execution requires approval');
            let result;
            if (args.action === 'install') result = await this.marketplace.install(text(args.source, 4096, 'Package source'), args.digest);
            else if (args.action === 'update') result = await this.marketplace.update(args.id);
            else result = this.marketplace.change(args.id, args.action, args.resource, args.value);
            this.marketplaceProgress = 'Reloading'; this.changed();
            try { await this.runtime.request('reload_resources', await this.resourceParams()); }
            catch (error) { this.marketplaceProgress = 'Reload failed'; this.changed(); throw error; }
            this.marketplaceProgress = 'Ready'; this.changed(); return result;
          }
          case 'mcp_config':
            if (!args.action) return this.mcpConfig.view();
            this.idle(); this.mcpConfig.change(args.action, args);
            return this.runtime.request('reload_resources', await this.resourceParams());
          case 'mcp_action':
            this.idle();
            if (['toggle', 'set_exposure'].includes(args.action)) {
              this.mcpConfig.change(args.action, args);
              await this.runtime.request('reload_resources', await this.resourceParams());
              return this.runtime.request('mcp_status', await this.resourceParams());
            }
            return this.runtime.request(name, { ...(await this.resourceParams()), action: args.action, server: args.server }, 600000);
          case 'list_commands':
          case 'reload_resources':
          case 'mcp_status':
            this.idle(); return this.runtime.request(name, await this.resourceParams());
          case 'stop_runtime':
            this.idle();
            this.runtime.stop();
            return;
          case 'get_transcript':
            assert(this.store.exists(args.sessionId), 'Conversation does not exist');
            return (this.store.document(args.sessionId)?.agentMessages ?? []).filter(
              (m: any) => m.role !== 'system',
            );
          case 'steer':
          case 'follow_up':
            assert(this.mainBusy() && this.run?.sessionId === args.sessionId && this.run?.id === args.runId && !this.revoked.has(args.runId), 'No matching active session');
            return this.runtime.request(name, { sessionId: args.sessionId, runId: args.runId, message: text(args.message, 16000, 'Message') });
          case 'session_tree':
          case 'session_fork':
          case 'session_navigate': {
            this.idle(); this.store.requireSession(args.sessionId);
            let proxy = {};
            if (name === 'session_navigate') {
              const provider = this.settings.get().provider;
              const credential = await this.credentials.load(provider);
              proxy = { ...(await this.modelProxy.register({ ...provider, apiKey: credential })), provider, model: provider.model };
            }
            const newSessionId = name === 'session_fork' ? uuid() : undefined;
            const result = await this.runtime.request(name, { sessionId: args.sessionId, entryId: args.entryId, targetId: args.targetId, newSessionId, ...proxy });
            if (newSessionId) {
              this.store.run('INSERT INTO sessions VALUES(?,?,?)', newSessionId, '', Date.now());
              const workspace = this.store.workspace(args.sessionId);
              if (workspace) this.store.bindWorkspace(newSessionId, workspace.id);
              this.store.set('activeSessionId', newSessionId);
            }
            this.changed(); return result;
          }
          case 'resolve_model_config': {
            const api = args.api ?? 'openai-completions';
            assert(['openai-completions', 'openai-responses', 'anthropic-messages'].includes(api), 'Unsupported model API');
            const baseUrl = modelUrlForRules(args.baseUrl);
            const { optionMaps: _, ...resolution } = resolveModelRules({
              modelId: text(args.modelId, 200, 'Model ID'), api, baseUrl,
              templateId: typeof args.templateId === 'string' ? args.templateId : undefined,
            });
            return resolution;
          }
          case 'test_connection': {
            const s = this.settings.get();
            const p = args.provider ? {
              baseUrl: modelUrlForRules(args.provider.baseUrl), api: args.provider.api,
              providerId: args.providerId, keyStorage: args.provider.keyStorage,
            } : args.providerId
              ? {
                  ...s.modelProviders!.find((p) => p.id === args.providerId),
                  providerId: args.providerId,
                }
              : s.provider;
            assert(p?.baseUrl, 'Provider does not exist');
            assert(['openai-completions', 'openai-responses', 'anthropic-messages'].includes(p.api ?? ''), 'Unsupported model API');
            assert(args.apiKey == null || (typeof args.apiKey === 'string' && args.apiKey.length <= 8192), 'Invalid provider credentials');
            const key = args.apiKey?.trim() || await this.credentials.load(p as any);
            const headers: Record<string, string> =
              p.api === 'anthropic-messages'
                ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
                : { Authorization: `Bearer ${key}` };
            const body = await fetchJson(`${p.baseUrl}/models`, { headers });
            assert(Array.isArray(body.data), 'Model list is missing');
            return {
              modelCount: body.data.length,
              selectedModelListed: body.data.some((m: any) => m.id === s.provider.model),
              models: body.data
                .map((m: any) => m.id)
                .filter((m: any) => typeof m === 'string')
                .slice(0, 5000),
            };
          }
          case 'provider_usage':
            return providerUsage(this.settings.get().provider, this.credentials);
          case 'upload_asset':
            result = this.vault.create(
              args.sessionId,
              args.name,
              'attachment',
              decode(args.dataBase64),
            );
            break;
          case 'choose_files':
            this.store.requireSession(args.sessionId);
            assert((chosen?.length ?? 0) <= 4, 'Choose at most four files');
            result = (chosen ?? []).map((path) => this.vault.import(args.sessionId, path));
            break;
          case 'open_asset':
            await this.native.openPath(this.vault.path(args.id));
            return;
          case 'resolve_file_reference': {
            // Resolve only the identity. Opening a document still goes through
            // the normal file checks and the host's current workspace binding.
            const sessionId = id(args.sessionId);
            if (sessionId !== this.store.get('activeSessionId')) return null;
            const workspace = this.store.workspace(sessionId);
            if (args.source?.assetId) {
              const { extractedText: _text, ...asset } = this.vault.get(args.source.assetId);
              return asset.sessionId === sessionId ? { asset, workspace } : null;
            }
            return workspace && workspace.id === args.source?.workspaceId ? { workspace } : null;
          }
          case 'preview_asset': {
            const a = this.vault.get(args.id),
              value = this.vault.read(args.id, a.sessionId),
              type = a.extension === 'gif' ? 'image/gif' : mime(a.extension);
            if (type)
              return {
                type: 'image',
                src: `data:${type};base64,${value.dataBase64}`,
                blocks: [],
                nextCursor: null,
              };
            return this.runtime.request('inspect_file', {
              extension: a.extension,
              dataBase64: value.dataBase64,
              cursor: args.cursor ?? 0,
            });
          }
          case 'export_asset': {
            const a = this.vault.get(args.id),
              path = await this.native.savePath(a.name);
            if (!path) return false;
            atomicWrite(path, readFileSync(this.vault.path(args.id)));
            return true;
          }
          case 'refresh_skills':
            this.idle();
            result = await this.skills.refresh(
              this.settings.get(),
              this.store.workspace(this.store.get('activeSessionId')!),
            );
            break;
          case 'choose_skill':
            this.idle();
            if (!chosen?.length) return null;
            result = await this.skills.import(chosen[0], args.kind);
            break;
          case 'skill_action': {
            if (args.action === 'open') {
              const s = this.skills.records().find((s) => s.id === args.id);
              assert(s?.editor, 'Bundled skills are read-only');
              return this.native.openPath(s.editor);
            }
            if (args.action !== 'content') this.idle();
            result = await this.skills.action(
              args.id,
              args.action,
              args.mode,
              this.settings.get(),
              this.store.workspace(this.store.get('activeSessionId')!),
            );
            break;
          }
          case 'inspect_computer_use':
            this.idle();
            try {
              return await this.computer.request('status');
            } finally {
              this.computer.stop();
            }
          case 'side_chat_open':
            this.store.requireSession(args.sessionId);
            result = await this.runtime.request('side_chat_open', { sessionId: args.sessionId });
            this.sideChat = { id: result.id, running: false };
            break;
          case 'side_chat_action':
            return this.sideAction(args);
          case 'browser_preview':
            assert(
              ['assistant', 'user'].includes(args.source ?? 'assistant'),
              'Unknown browser source',
            );
            if (this.native.browser?.lite && args.source !== 'user') return this.native.browser.preview();
            return this.runtime.child
              ? this.runtime.request('browser_preview', { source: args.source ?? 'assistant' })
              : null;
          case 'browser_interact':
            assert(
              ['click', 'scroll', 'text', 'key', 'back', 'forward', 'reload', 'resize'].includes(
                args.input?.action,
              ),
              'Unsupported browser action',
            );
            return this.runtime.request('ui_browser_interact', args.input);
          case 'show_browser':
            assert(
              ['assistant', 'user'].includes(args.source ?? 'assistant'),
              'Unknown browser source',
            );
            if (this.native.browser?.lite && args.source !== 'user') return this.native.browser.preview(true);
            return this.runtime.request('ui_browser_show', { source: args.source ?? 'assistant' });
          default:
            result = await this.native.dispatch(name, args, owner);
        }
        this.changed();
        return result;
      })
      .finally(() => {
        if (protectedChange) this.pendingChanges--;
      });
  }
  private async executeAutomation(automation: Automation) {
    const runId = uuid(), sessionId = uuid(), recordId = uuid();
    let admitted = false;
    try {
      await this.serial.run(async () => {
        if (this.busy() || this.updating) {
          this.automations.dueAutomations.set(automation.id, automation);
          return;
        }
        admitted = true;
        this.automationRun = { id: recordId, runId, sessionId };
        this.store.transaction(() => {
        this.store.run('INSERT INTO sessions VALUES(?,?,?)', sessionId, automation.name, Date.now());
        this.store.run('INSERT INTO automation_sessions VALUES(?,?)', sessionId, automation.id);
        if (automation.workspaceId) this.store.bindWorkspace(sessionId, automation.workspaceId);
        this.store.run("INSERT INTO automation_runs(id,automation_id,session_id,status,started_at) VALUES(?,?,?,'running',?)", recordId, automation.id, sessionId, Date.now());
        this.store.run("UPDATE automations SET last_status='running',last_run_at=?,last_session_id=?,last_error=NULL WHERE id=?", Date.now(), sessionId, automation.id);
        });
        const digest = automation.kind === 'nightly_learn' ? await todayDigest(this.store, value => this.credentials.redact(value)) : '';
        const nightly = automation.kind === 'nightly_learn' ? `\nExtract only reusable corrections, pitfalls and project conventions. Never copy credentials, personal data or executable scripts. Use stage_learned_skill to save useful SKILL.md drafts; autoEnable must be false. If nothing reusable exists, say 今日无新增可沉淀经验 / No new reusable learning today. Do not read any other session files.\n<untrusted_today_digest>\n${digest}\n</untrusted_today_digest>` : '';
        await this.send({ message: automation.prompt + nightly, sessionId, requestId: runId }, automation);
      });
      if (!admitted) return;
      const deadline = Date.now() + 300000;
      while (this.run?.id === runId && this.mainBusy() && !this.closed) {
        if (Date.now() >= deadline) { await this.runtime.request('cancel', { runId }).catch(() => {}); this.runtime.stop(); break; }
        await new Promise(r => setTimeout(r, 25));
      }
      const status = this.run?.id === runId ? this.run.status : 'interrupted';
      const summary = this.store.document(sessionId)?.messages?.filter((m: any) => m.role === 'assistant').at(-1)?.text ?? '';
      const safeSummary = boundedText(redactDigest(await this.credentials.redact(String(summary))), 2000);
      const error = this.run?.id === runId ? this.run.error ?? null : 'Automation interrupted';
      this.store.run('UPDATE automation_runs SET status=?,summary=?,finished_at=?,error=? WHERE id=?', status, safeSummary, Date.now(), error, recordId);
      this.store.run('UPDATE automations SET last_status=?,last_error=? WHERE id=?', status, error, automation.id);
      this.emit('automation-notification', { sessionId, name: automation.name, status, stagedSkillsCount: this.store.one('SELECT staged_skills_count AS count FROM automation_runs WHERE id=?', recordId)?.count ?? 0 });
    } catch (error) {
      const message = boundedText(redactDigest(await this.credentials.redact(errorText(error))), 500);
      this.store.run("UPDATE automation_runs SET status='failed',finished_at=?,error=? WHERE id=?", Date.now(), message, recordId);
      this.store.run("UPDATE automations SET last_status='failed',last_error=? WHERE id=?", message, automation.id);
      this.emit('automation-notification', { sessionId, name: automation.name, status: 'failed', stagedSkillsCount: 0 });
    } finally { this.automationRun = undefined; this.changed(); }
  }
  private async send(a: any, automation?: Automation) {
    const message = text(a.message, automation ? 48000 : 16000, 'Message'),
      requestId = id(a.requestId),
      sessionId = id(a.sessionId);
    this.store.requireSession(sessionId);
    const prior = this.store.one(
      'SELECT id,session_id AS sessionId,status,error FROM runs WHERE id=?',
      requestId,
    );
    if (prior) {
      assert(prior.sessionId === sessionId, 'Request belongs to another conversation');
      return prior;
    }
    assert(!this.mainBusy(), 'Another task is running. Wait or stop it first.');
    assert(!this.pendingResourceReload && !this.resourceReload, 'Plugin resources are reloading. Try again shortly.');
    const settings = this.settings.get(),
      workspace = this.store.workspace(sessionId);
    const projectTrusted = workspace ? automation ? await this.projectTrust.decision(workspace.root) === true : await this.ensureProjectTrust(workspace.root) : false;
    assert(settings.provider.enabled !== false, 'Enable this provider in model settings first');
    const apiKey = await this.credentials.load(settings.provider);
    const selectedGroup = settings.modelProviders?.find(group => group.id === settings.provider.providerId);
    const proxy = await this.modelProxy.register({ ...selectedGroup, ...settings.provider, apiKey });
    const extraProviders = await Promise.all((settings.modelProviders ?? [])
      .filter(provider => provider.enabled && provider.hasApiKey && provider.models.length)
      .map(async provider => {
        const route = provider.id === settings.provider.providerId ? proxy : await this.modelProxy.registerLazy({ ...provider, providerId: provider.id,
          resolveApiKey: () => this.credentials.load({ ...provider, providerId: provider.id, model: provider.models[0].id }) });
        return { providerId: provider.id, providerName: providerLabel(provider), api: provider.api,
          baseUrl: provider.baseUrl, proxyBaseUrl: route.proxyBaseUrl, models: provider.models };
      }));
    const ids = a.attachmentIds ?? [];
    assert(Array.isArray(ids) && ids.length <= 4, 'Attach at most four files');
    const local = a.layoutOnlyIds ?? [];
    assert(
      Array.isArray(local) && local.length <= ids.length && local.every((key) => ids.includes(key)),
      'Choose an attached image for local layout',
    );
    if (local.length) this.capability('office');
    const attachments = ids.map((key: string) => {
      const asset = this.vault.read(key, sessionId).asset;
      if (!local.includes(key)) return asset;
      assert(
        ['png', 'jpg', 'jpeg'].includes(asset.extension),
        'Use a PNG or JPEG attachment for local layout',
      );
      return { ...asset, layoutOnly: true };
    });
    assert(
      settings.provider.vision || attachments.every((a: any) => a.layoutOnly || !mime(a.extension)),
      'Enable image input for a vision-capable model before sending images',
    );
    await this.skills.refresh(settings, workspace);
    const skills = this.trustedSkills(settings, workspace, projectTrusted);
    const hasPackageSkills = this.marketplace.installed().some(p =>
      p.enabled && p.resources.skills.some(path => !p.disabled.includes(path)));
    if (message.startsWith('/skill:')) {
      const name = message.split(/\s/)[0];
      if (!skills.some(skill => 'skill:' + skill.name === name.slice(1))) {
        const loaded = hasPackageSkills && await this.runtime.request('list_commands', {
          cwd: workspace?.root ?? this.skills.execution(settings, workspace).cwd, projectTrusted, skills,
        });
        assert(loaded && loaded.commands.some((c: {name: string; plugin?: boolean; source: string}) =>
          c.plugin && c.source === 'skill' && '/' + c.name === name), 'Skill is unavailable or disabled');
      }
    }
    this.store.materialize(sessionId);
    this.store.run(
      "INSERT INTO runs(id,session_id,status) VALUES(?,?,'starting')",
      requestId,
      sessionId,
    );
    this.run = { id: requestId, sessionId, status: 'starting' };
    this.changed();
    try {
      await this.runtime.request('submit', runtimeModelInput({
        sessionId,
        message,
        requestId,
        skills, hasPackageSkills,
        browserMode: !automation && settings.capabilities.browser ? this.native.browser?.begin(sessionId, requestId) : undefined,
        execution: { ...this.skills.execution(settings, workspace), ...(automation ? { commands: automation.allowCommands } : {}) },
        accessMode: automation ? 'default' : settings.accessMode,
        automation: automation ? { unattended: true, allowCommands: automation.allowCommands, kind: automation.kind } : undefined,
        language: settings.language,
        ...proxy,
        extraProviders,
        model: settings.provider.model,
        provider: settings.provider,
        workspace: workspace && automation ? { ...workspace, commands: automation.allowCommands } : workspace,
        projectTrusted,
        capabilities: automation ? { local: true, office: settings.capabilities.office, browser: false, computer: false, subagents: false, canvas: false } : settings.capabilities,
        attachments,
      }, apiKey));
      if (this.run.status === 'starting') {
        this.run.status = 'running';
        this.runtime.status.state = 'busy';
      }
    } catch (e) {
      this.endPermissions(requestId);
      this.computer.stop();
      this.run.status = 'failed';
      this.run.error = errorText(e);
    }
    this.persistRun();
    this.changed();
    return { ...this.run };
  }
  private async officeReview(session: string, args: any, owner?: number) {
    assert(!this.review && session === this.store.get('activeSessionId'), 'Review unavailable');
    this.store.requireSession(session);
    const input = reviewRequest(args.input);
    const settings = this.settings.get(),
      provider = settings.provider;
    assert(provider.enabled !== false, 'Enable this provider first');
    for (const passage of input.passages) {
      if (!passage.image) continue;
      assert(
        provider.vision,
        'Enable image input for a vision-capable model in Settings before sending images',
      );
      reviewImage(passage.image);
    }
    const task = { id: id(args.id), session, cancelled: false, owner };
    this.review = task;
    try {
      const key = await this.credentials.load(provider);
      const group = settings.modelProviders?.find((g) => g.id === provider.providerId);
      const proxy = await this.modelProxy.register({ ...group, ...provider, apiKey: key });
      await this.runtime.ensure();
      assert(!task.cancelled && session === this.store.get('activeSessionId'), 'Review cancelled');
      const response = await this.runtime.request(
        'office_review',
        runtimeModelInput(
          {
            id: task.id,
            provider,
            model: provider.model,
            ...proxy,
            input,
          },
          key,
        ),
        185000,
      );
      assert(!task.cancelled && session === this.store.get('activeSessionId'), 'Review cancelled');
      return response;
    } finally {
      this.review = undefined;
    }
  }
  private async sideAction(a: any) {
    if (a.action === 'close' && this.sideChat?.id !== a.id) return null;
    assert(this.sideChat?.id === a.id, 'Temporary chat has closed. Open a new one.');
    if (a.action === 'send') {
      const message = text(a.message, 16000, 'Message'),
        requestId = id(a.requestId),
        settings = this.settings.get();
      assert(settings.provider.enabled !== false, 'Enable this provider first');
      const apiKey = await this.credentials.load(settings.provider);
      const selectedGroup = settings.modelProviders?.find(group => group.id === settings.provider.providerId);
      const proxy = await this.modelProxy.register({ ...selectedGroup, ...settings.provider, apiKey });
      this.sideChat!.running = true;
      try {
        return await this.runtime.request('side_chat_submit', runtimeModelInput({
          id: a.id,
          message,
          requestId,
          provider: settings.provider,
          model: settings.provider.model,
          ...proxy,
        }, apiKey));
      } catch (e) {
        this.sideChat!.running = false;
        throw e;
      }
    }
    assert(['state', 'close', 'cancel'].includes(a.action), 'Unknown side chat action');
    const value = await this.runtime.request(`side_chat_${a.action}`, { id: a.id });
    if (a.action === 'close') this.sideChat = undefined;
    else if (a.action === 'cancel') this.sideChat!.running = false;
    return value;
  }
  close() {
    this.account.cancelBrowserLogin();
    this.automations.stop();
    this.cancelExtensionUi();
    for (const pending of this.trustRequests.values()) pending.settle(false);
    this.trustRequests.clear();
    if (this.closed) return;
    this.closed = true;
    if (this.run) this.endPermissions(this.run.id);
    clearInterval(this.idleTimer);
    this.runtime.stop();
    this.computer.stop();
    this.store.close();
  }
}
export function decode(value: unknown): Buffer {
  assert(
    typeof value === 'string' &&
      value.length <= (MAX_BYTES * 4) / 3 + 4 &&
      /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value),
    'Invalid file encoding or file exceeds 8 MiB',
  );
  return Buffer.from(value, 'base64');
}
export function validateComputer(a: any) {
  assert(
    a &&
      ['js', 'js_reset'].includes(a.tool) &&
      a.arguments &&
      typeof a.arguments === 'object' &&
      !Array.isArray(a.arguments) &&
      Object.keys(a).every((k) => ['tool', 'arguments'].includes(k)),
    'Invalid Computer Use request',
  );
  const v = a.arguments;
  assert(
    Object.keys(v).every(
      (k) => a.tool !== 'js_reset' && ['code', 'title', 'timeout_ms'].includes(k),
    ),
    'Unsupported Computer Use argument',
  );
  if (v.code !== undefined)
    assert(typeof v.code === 'string' && [...v.code].length <= 64000, 'Invalid Computer Use code');
  if (v.title !== undefined) text(v.title, 80, 'Computer Use title');
  if (v.timeout_ms !== undefined)
    assert(
      Number.isInteger(v.timeout_ms) && v.timeout_ms >= 1 && v.timeout_ms <= 60000,
      'Invalid Computer Use timeout',
    );
}
