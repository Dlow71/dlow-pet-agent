export type OfficeFormat = 'docx' | 'pptx' | 'xlsx';
export type OfficeSource = { assetId: string } | { workspaceId: string; path: string };
export type OfficeVersion = {
  id: string;
  created: number;
  kind: 'draft' | 'manual' | 'revision' | 'restore' | 'original';
  base: string;
  size: number;
};
export type DiskIssue = 'busy' | 'changed' | 'readonly' | 'missing';
export type OfficeFile = {
  issue?: DiskIssue;
  name: string;
  bytes: Uint8Array;
  base: string;
  versions: OfficeVersion[];
};
export function officeFormat(name: string): OfficeFormat | undefined {
  return /\.(docx|pptx|xlsx)$/i.exec(name)?.[1].toLowerCase() as OfficeFormat | undefined;
}
export const referenceFile = /\.(docx|pptx|xlsx|md|txt|csv|pdf)$/i;

export interface Passage {
  label: string;
  text: string;
  editable: boolean;
  display?: string;
  draft?: string;
}
export interface OfficeRequest {
  defense?: boolean;
  format: OfficeFormat;
  instruction: string;
  language: 'zh' | 'en';
  passages: Passage[];
}
export interface OfficeAnswer {
  summary: string;
  changes: { id: number; before: string; after: string; reason: string; sources: number[] }[];
  sources: number[];
}
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid review data');
}
const short = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= max &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);

// Whitelist fields on both sides of IPC. Only temporary, one-based ordinals cross the model boundary.
export function reviewRequest(value: OfficeRequest): OfficeRequest {
  check(
    value &&
      ['docx', 'xlsx', 'pptx'].includes(value.format) &&
      ['zh', 'en'].includes(value.language),
  );
  check(
    short(value.instruction, 4000) &&
      Array.isArray(value.passages) &&
      value.passages.length > 0 &&
      value.passages.length <= 80,
  );
  const passages = value.passages.map((p) => {
    check(p && short(p.label, 300) && short(p.text, 12000) && typeof p.editable === 'boolean');
    check(p.display === undefined || short(p.display, 2000));
    check(p.draft === undefined || (p.editable && short(p.draft, 12000)));
    return {
      label: p.label,
      text: p.text,
      editable: p.editable,
      ...(p.draft ? { draft: p.draft } : {}),
      ...(p.display ? { display: p.display } : {}),
    };
  });
  const request = {
    ...(value.defense === true ? { defense: true } : {}),
    format: value.format,
    instruction: value.instruction,
    language: value.language,
    passages,
  };
  check(
    passages.filter((p) => p.editable).length <= 24 &&
      new TextEncoder().encode(JSON.stringify(request)).length <= 64000,
  );
  return request;
}

export function reviewAnswer(input: OfficeRequest, raw: string): OfficeAnswer {
  check(typeof raw === 'string' && raw.length < 128000);
  let data: OfficeAnswer;
  try {
    data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
  } catch {
    throw new Error('Invalid review data');
  }
  check(
    data && short(data.summary, 8000) && Array.isArray(data.changes) && data.changes.length <= 24,
  );
  const used = new Set<number>();
  return {
    summary: data.summary,
    sources: sources(input, data.sources),
    changes: data.changes.map((c) => {
      check(c && Number.isInteger(c.id) && !used.has(c.id));
      used.add(c.id);
      return reviewChange(input, c);
    }),
  };
}
export type OfficeChange = OfficeAnswer['changes'][number];
function sources(input: OfficeRequest, ids: number[] = []) {
  check(
    Array.isArray(ids) &&
      ids.length <= input.passages.length &&
      ids.every((i) => Number.isInteger(i) && !!input.passages[i - 1]),
  );
  return [...new Set(ids)];
}
export function reviewChange(input: OfficeRequest, c: OfficeChange): OfficeChange {
  check(c && Number.isInteger(c.id));
  const p = input.passages[c.id - 1];
  check(
    p?.editable &&
      c.before === p.text &&
      short(c.after, 12000) &&
      c.before !== c.after &&
      !/[\r\n\t]/.test(c.after) &&
      short(c.reason, 1600),
  );
  return {
    id: c.id,
    before: c.before,
    after: c.after,
    reason: c.reason,
    sources: sources(input, c.sources),
  };
}
