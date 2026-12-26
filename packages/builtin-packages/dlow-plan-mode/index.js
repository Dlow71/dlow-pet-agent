// Standard Pi extension. No Host imports or privileged registration.
const readOnly = new Set(['read', 'read_file', 'read_feedback', 'ls', 'find', 'grep', 'workspace_files', 'workspace_index', 'workspace_instructions', 'tool_search']);
export default function planMode(pi) {
  let state = { enabled: false, steps: [] };
  const save = ctx => { pi.appendEntry('dlow-plan', state); render(ctx); };
  const render = ctx => { ctx.ui.setStatus('dlow-plan', state.enabled ? '规划中 / Plan Mode' : undefined); ctx.ui.setWidget('dlow-plan', state.enabled ? ['计划 / Plan', ...state.steps.map((step, i) => `${i + 1}. ${step}`)] : undefined); };
  pi.on('session_start', (_event, ctx) => {
    const entry = ctx.sessionManager.getBranch().filter(e => e.type === 'custom' && e.customType === 'dlow-plan').at(-1);
    if (entry?.data) state = entry.data; render(ctx);
  });
  pi.on('before_agent_start', (event) => state.enabled ? { systemPrompt: event.systemPrompt + '\nPlanning mode: inspect only. Produce a numbered plan with goals, affected files, verification and risks. Do not modify files or execute commands. Ask the user to review with /plan review.' } : undefined);
  pi.on('tool_call', event => {
    if (state.enabled && !readOnly.has(event.toolName)) return { block: true, reason: '规划态禁止写入或执行。请先用 /plan review 审批计划。 / Planning mode: approve with /plan review before execution.' };
  });
  pi.on('agent_end', (event, ctx) => {
    if (!state.enabled) return;
    const last = event.messages.filter(m => m.role === 'assistant').at(-1);
    const text = (last?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    const steps = text.split('\n').filter(line => /^\s*\d+[.)]\s+/.test(line)).map(line => line.replace(/^\s*\d+[.)]\s+/, '').slice(0, 500));
    if (steps.length) { state.steps = steps.slice(0, 30); save(ctx); }
  });
  pi.registerCommand('plan', { description: '规划、审批与执行 / Plan, review and execute', handler: async (args, ctx) => {
    if (args.trim() === 'off') { state.enabled = false; save(ctx); return; }
    if (!state.enabled) { state = { enabled: true, steps: [] }; save(ctx); ctx.ui.notify('规划模式已开启。说明目标，完成后使用 /plan review。 / Plan mode enabled. Describe your goal, then /plan review.'); return; }
    const choice = await ctx.ui.select('计划审批 / Review plan', ['开始执行 / Execute', '继续修改 / Revise', '取消 / Cancel']);
    if (choice === '开始执行 / Execute') {
      if (!state.steps.length) { ctx.ui.notify('请先生成结构化计划。 / Generate a numbered plan first.', 'warning'); return; }
      if (await ctx.ui.confirm('开始执行 / Execute plan', state.steps.join('\n'))) { state.enabled = false; save(ctx); ctx.ui.setEditorText('请按已批准的计划开始执行，并逐项验证。 / Execute the approved plan and verify each step.'); }
    } else if (choice === '取消 / Cancel') { state.enabled = false; save(ctx); }
    else if (choice === '继续修改 / Revise') ctx.ui.setEditorText('请修改计划： / Revise the plan: ');
  } });
}
