import { changedDirection } from './measurements';

// Local editing prompts. A match is a question about this passage, never
// an authorship score. Do not substitute, remove or send text automatically.
export const writingTips = {
  scene: 'Could you open with the specific change or question?',
  throat: 'Try reading the sentence without this introduction.',
  value: 'Which result supports this assessment, and for whom?',
  repeated: 'Several sentences open the same way. Is the repetition deliberate?',
  breath: 'Could the reader pause between the observation and its explanation?',
} as const;
export type WritingHint = {
  kind: keyof typeof writingTips;
  start: number;
  end: number;
};
const patterns: [WritingHint['kind'], RegExp][] = [
  [
    'scene',
    /在(?:当今|如今)(?:这个)?[^，。！？\n]{0,22}(?:的时代|的今天|的大背景下)|随着[^，。！？\n]{1,22}(?:的)?(?:飞速发展|日新月异|不断发展|日益普及)[，,]|\bin today['’]s (?:rapidly (?:evolving|changing)|fast[- ]paced|ever[- ]changing) (?:world|era|age|landscape)\b/giu,
  ],
  [
    'throat',
    /(?:值得(?:一提|注意|强调)的是|需要(?:特别|着重)?指出的是|众所周知)[，,:：]?|\bit(?: is|['’]s) (?:worth (?:noting|mentioning)|important to note) that\b/giu,
  ],
  [
    'value',
    /具有(?:十分|非常|极其)?(?:重要|重大|深远)的?(?:(?:理论|现实|实践)(?:意义)?(?:和|及|与))?(?:理论|现实|实践)?意义|为[^，。！？\n]{1,16}(?:注入了?新的?活力|提供了?有力(?:的)?支撑)|(?:具有|发挥了?)不可忽视的(?:重要)?作用|\b(?:plays? (?:a |an )?(?:pivotal|crucial|vital) role|holds? (?:immense|great) significance|serves? as a testament to)\b/giu,
  ],
];
const quotes = /“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|《[^》\n]*》|"[^"\n]*"|`[^`\n]*`/gu;
const repeated =
  /(?:^|[。！？]\s*)(本文|本研究|本项目|通过|此外|同时|我们|该研究)|(?:^|[.!?]\s+)(this (?:paper|study|project)|we|moreover|furthermore|in addition)\b/giu;

function ownText(text: string) {
  return text.replace(quotes, (part) => ' '.repeat(part.length));
}

export function writingHints(text: string): WritingHint[] {
  if (text.length < 5) return [];
  const plain = ownText(text);
  const matches: WritingHint[] = [];
  for (const [kind, pattern] of patterns) {
    for (const hit of plain.matchAll(pattern)) {
      const start = hit.index;
      if (!/[“「『《"`]/.test(text.slice(start, start + hit[0].length))) {
        matches.push({ kind, start, end: start + hit[0].length });
        break;
      }
    }
  }
  const counts = new Map<string, number>();
  for (const match of plain.matchAll(repeated)) {
    const lead = (match[1] ?? match[2]).toLowerCase();
    const count = (counts.get(lead) ?? 0) + 1;
    if (count === 3) {
      const end = match.index + match[0].length;
      matches.push({ kind: 'repeated', start: end - lead.length, end });
      break;
    }
    counts.set(lead, count);
  }
  if (text.length > 100) {
    for (const sentence of plain.matchAll(/[^。！？!?\n.]+/gu)) {
      const s = sentence[0];
      if (s.length < 100) continue;
      const dense = (s.match(/[，,、；;]/g)?.length ?? 0) >= 3;
      if (!dense) continue;
      if (
        (s.match(/[\u3400-\u9fff]/g)?.length ?? 0) < 94 &&
        (s.match(/[a-zA-Z]+/g)?.length ?? 0) < 49
      )
        continue;
      const start = sentence.index + s.length - s.trimStart().length;
      matches.push({ kind: 'breath', start, end: sentence.index + s.trimEnd().length });
      break;
    }
  }
  return matches.sort((a, b) => a.start - b.start);
}

// Compare changes, not the author's use of a phrase in isolation. Review
// suggestions remain available, but changes to the strength or direction of
// a finding need an explicit decision even if every numeral is unchanged.
const caution =
  /可能|或许|尚不|倾向于|似乎|有待|初步|仅限于?|不能排除|未必|提示|在本(?:研究|样本)中|\b(?:may|might|could|possibly|suggests?|appears?|preliminary|in this sample|unclear|uncertain)\b/gi;
const negative =
  /未(?:能|见|发现|观察到|达到|显示|检出|证明|说明|表明|支持|证实)|不(?:能|足以|显著|存在|表明|代表|支持|相关|等于|一定|意味着)|无(?:显著|法|明显|关|差异)|没有|并非|\b(?:no|not|never|cannot|without|insufficient|n['’]t)\b|\w+n['’]t\b/gi;
const stronger = [
  /(?:导致|造成|引发|促成|因果关系)|\b(?:causes?|caused|leads? to|led to|results? in|resulted in)\b/gi,
  /(?:证实|证明|必然|必定|毫无疑问|无疑|首次|唯一|彻底|完全解决)|\b(?:confirms?|proves?|proved|definitively|undoubtedly|certainly|always|first[- ]ever)\b/gi,
  /显著(?:性|差异|改善|提升|增加|下降|效果|相关|影响|降低|增长|提高|减少|优于)|\b(?:statistically significant|significantly)\b/gi,
];
const number = (s: string, pattern: RegExp) => s.match(pattern)?.length ?? 0;
function positive(s: string, pattern: RegExp) {
  let n = 0;
  for (const hit of s.matchAll(pattern)) {
    const context = s
      .slice(Math.max(0, hit.index - 35), hit.index)
      .split(/[，。!?！？,.\n]/)
      .pop()!;
    if (
      !number(context, negative) &&
      !number(context, caution) &&
      !/(?:不|未|非|无|避免|排除|是否|does not|may have)\s*$/i.test(context)
    )
      n++;
  }
  return n;
}
export function checkClaim(before: string, after: string) {
  if (before === after) return false;
  if (
    number(before, caution) > number(after, caution) ||
    number(before, negative) !== number(after, negative)
  )
    return true;
  return (
    changedDirection(before, after) ||
    stronger.some((p) => positive(after, p) > positive(before, p))
  );
}
export function wordingAdded(before: string, after: string) {
  const signs = (s: string) =>
    writingHints(s).filter((h) => h.kind === 'scene' || h.kind === 'throat' || h.kind === 'value');
  const added = signs(after);
  if (!added.length) return false;
  const initial = signs(before);
  return added.some((h) => !initial.some((other) => other.kind === h.kind));
}
