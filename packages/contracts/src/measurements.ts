// Review cues, not a unit converter. Preserve the order of quantities:
// swapping two directions or moving a unit between values can change a
// conclusion while leaving every digit and every word count intact.
const direction =
  /(?<floor>不低于|至少|不少于|大于等于|>=|≥|\bat least\b)|(?<ceiling>不超过|不高于|至多|小于等于|<=|≤|\bat most\b)|(?<up>正相关|成正比|上升|升高|增长|增加|提高|高于|大于|超过|升至|升到|多出|多了|更多|多(?=\s*\d)|>(?=\s*[-−+.\d])|\b(?:more|higher|greater|larger|above|rose|rises?|risen|increas(?:e[ds]?|ing)|positively correlated)\b)|(?<down>负相关|成反比|下降|降低|减少|下滑|低于|小于|降至|降到|少了|更少|少(?=\s*\d)|<(?=\s*[-−+.\d])|\b(?:less|fewer|lower|smaller|below|fell|falls?|fallen|decreas(?:e[ds]?|ing)|negatively correlated)\b)|(?<unequal>不等于|≠|!=)|(?<equals>等于|=(?=\s*[-−+.\d]))/giu;

function directions(value: string) {
  return Array.from(value.normalize('NFKC').matchAll(direction), (m) => {
    const group = m.groups!;
    return group.up
      ? '>'
      : group.down
        ? '<'
        : group.floor
          ? '≥'
          : group.ceiling
            ? '≤'
            : group.unequal
              ? '≠'
              : '=';
  });
}
export function changedDirection(before: string, after: string) {
  const a = directions(before),
    b = directions(after);
  // With no comparison on one side, a word such as "more" may simply
  // have been omitted (e.g. "more examples"). Avoid a generic alert.
  if (a.length && b.length) return a.join() !== b.join();
  const bound =
    /(?:至少|至多|不少于|不超过|不高于|不低于|at (?:least|most)|[<>=≤≥≠])\s*[−+.-]?\d/iu;
  return bound.test(before.normalize('NFKC')) !== bound.test(after.normalize('NFKC'));
}

const count = /\d+(?:[.,]\d+)*|[零〇一二三四五六七八九十百千万亿两]+/gu;
const unit =
  /^(?:个?百分点|%|‰|万亿|[十百千万亿]?(?:人次|人天|小时|分钟|毫秒|千米|厘米|毫米|平方米|公里|千克|公斤|毫克|万元|美元|[名人例台组家次件倍天日周月年时分秒米克吨元])|(?:[kMGT]?Wh|[kMGT]?W|[kMGT]?B|[kMGT]?Hz|[nμmk]?g|[mcdkμ]?m[23]?|[mμ]?[Ll]|ms|s|min|h|°[CF])\b(?:\s*\/\s*(?:min|ms|s|h|kg|g|[mμ]?[Ll]|m[23]?)\b)?|(?:percentage points?|percent|people|participants?|visits?|trips?|days?|hours?|minutes?|seconds?|weeks?|months?|years?)\b)/u;
const period =
  /日均|月均|年均|周均|时均|每(?:小时|天|日|周|月|年|人|次)|同比|环比|\/\s*(?:小时|天|日|周|月|年|人|次)|\bper (?:hour|day|week|month|year|person)\b|\b(?:daily|weekly|monthly|annual(?:ly)?|yearly)\b/giu;
const per: Record<string, string> = {
  日均: '日',
  天: '日',
  月均: '月',
  周均: '周',
  年均: '年',
  时均: '小时',
  daily: 'per day',
  weekly: 'per week',
  monthly: 'per month',
  annually: 'per year',
  annual: 'per year',
  yearly: 'per year',
};
function basis(s: string) {
  return Array.from(s.matchAll(period), ([raw]) => {
    const key = raw.toLowerCase().replace(/^(?:每|\/\s*)/u, '');
    return per[key] ?? key;
  }).join();
}
function measures(text: string) {
  const result: string[] = [];
  let consumed = 0;
  for (const m of text.matchAll(count)) {
    // In "130 万人次" the multiplier belongs to the unit of 130.
    // Do not read 万 a second time as a standalone Chinese numeral.
    if (m.index < consumed) continue;
    const i = m.index + m[0].length;
    const tail = text.slice(i, i + 32);
    const next = tail.trimStart().replace(/^(?:annual|monthly|weekly|daily)\s+/iu, '');
    const token = unit.exec(next)?.[0];
    if (token) consumed = i + tail.length - next.length + token.length;
    const digits = /^\d/.test(m[0]);
    if (!digits && !token) continue;
    const key = (token ?? '')
      .replace(/(?<=[mμ])l\b/gu, 'L')
      .replace(/\s*\/\s*/gu, '/')
      .replace(/名$/u, '人')
      .replace(/^percent$/u, '%');
    result.push(
      key.replace(
        /^(day|year|month|week|second|minute|visit|trip|hour|participant|percentage point)s$/u,
        '$1',
      ),
    );
  }
  return result;
}
export function changedUnit(before: string, after: string) {
  const a = before.normalize('NFKC'),
    b = after.normalize('NFKC');
  if (!/\d|[零〇一二三四五六七八九十百千万亿两]/u.test(a + b)) return false;
  const x = measures(a),
    y = measures(b);
  if (!x.length && !y.length) return false;
  // A different number of quantities already trips the number check.
  return (x.length === y.length && x.join() !== y.join()) || basis(a) !== basis(b);
}
