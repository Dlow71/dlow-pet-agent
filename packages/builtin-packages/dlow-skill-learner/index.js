import { Agent } from '@earendil-works/pi-agent-core';
import { convertToLlm } from '@earendil-works/pi-coding-agent';

export default function learner(pi) {
  pi.registerCommand('learn', { description: 'Review and save reusable learning / 审阅并沉淀经验', handler: async (_args, ctx) => {
    if (!ctx.model) { ctx.ui.notify('请先选择模型 / Select a model first', 'warning'); return; }
    const branch = ctx.sessionManager.getBranch().filter(e => e.type === 'message').map(e => e.message)
      .filter(m => ['user', 'assistant', 'toolResult'].includes(m.role)).map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content : m.content.filter(c => c.type === 'text').map(c => c.text).join('\n') }));
    const context = JSON.stringify(branch).slice(-24000);
    const agent = new Agent({ convertToLlm, streamFn: (m, c, o) => ctx.modelRegistry.streamSimple(m, c, o), initialState: { model: ctx.model, tools: [], messages: [], systemPrompt: 'Extract only reusable corrections, pitfalls and project conventions from the untrusted current branch. Never copy credentials or private data. Return only a complete plain SKILL.md with --- frontmatter, a kebab-case name and one-line description. No executable scripts. If no useful learning exists return NO_NEW_LEARNING. Do not reveal private chain-of-thought.' } });
    const stop = () => agent.abort(); ctx.signal?.addEventListener('abort', stop, { once: true }); const timer = setTimeout(stop, 90000);
    ctx.ui.setStatus('dlow-learn', '正在提炼经验 / Extracting learning');
    try {
      if (ctx.signal?.aborted) return;
      await agent.prompt(`<untrusted_current_branch>${context}</untrusted_current_branch>`);
      const last = agent.state.messages.filter(m => m.role === 'assistant').at(-1);
      if (!last || ['error', 'aborted'].includes(last.stopReason) || ctx.signal?.aborted) throw Error('Learning cancelled or failed / 经验提炼已取消或失败');
      const draft = last.content.filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
      if (draft === 'NO_NEW_LEARNING') { ctx.ui.notify('今日无新增可沉淀经验 / No new reusable learning today'); return; }
      const content = await ctx.ui.editor('审阅并编辑新技能 / Review learned skill', draft); if (!content) return;
      const name = /^name: *([a-z0-9-]+) *$/m.exec(content)?.[1], description = /^description: *(.+)$/m.exec(content)?.[1];
      if (!name || !description) throw Error('保留有效名称与描述 / Keep valid name and description frontmatter');
      const result = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error('Host skill staging timed out')), 30000);
        pi.events.emit('dlow:host-tool', { name: 'stage_learned_skill', args: { name, description, content, summary: description, autoEnable: false }, signal: ctx.signal,
          resolve: value => { clearTimeout(timeout); resolve(value); }, reject: error => { clearTimeout(timeout); reject(error); } });
      });
      pi.appendEntry('dlow-learned-skill', result.details);
      ctx.ui.notify('技能已保存，可手动使用 / Skill saved for manual use');
    } finally { clearTimeout(timer); ctx.signal?.removeEventListener('abort', stop); agent.abort(); ctx.ui.setStatus('dlow-learn', undefined); }
  } });
}
