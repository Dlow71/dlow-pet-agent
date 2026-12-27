export type OfficeFormat = 'docx' | 'pptx' | 'xlsx';
export type DeskFormat = OfficeFormat | 'pdf';
export function deskFormat(name: string): DeskFormat | undefined {
  return /\.pdf$/i.test(name) ? 'pdf' : officeFormat(name);
}
// A cached, visible field error is a hint, not proof of a missing target.
export function possibleFieldError(text: string) {
  return /(?:未找到引用源|未定义书签|未定義書籤|找不到參照來源|未找到目录项|reference source not found|bookmark not defined|no table of contents entries found)/i.test(
    text,
  );
}

export type OfficeSource = { assetId: string } | { workspaceId: string; path: string };
export type ResearchSource = {
  name: string;
  source: OfficeSource;
  // Numbered only among same-name imports in this conversation. Originals,
  // pins and checklist state always use the actual source identifier.
  imported?: {
    at: number;
    size: number;
    artifact: boolean;
    variant: number;
    variants: number;
    copy: number;
    copies: number;
  };
};
export type SourceCatalog = {
  assets: ResearchSource[];
  truncated: boolean;
  pins: ResearchSource[];
};
export const sourceCatalogLimit = 2000;
export const sourceLimit = 12;
/** Link from a tool result, pinned to the source seen during the read. */
export type OfficeLink = {
  source: OfficeSource;
  name: string;
  version?: string;
  feedbackId?: string;
  feedback?: boolean;
  submission?: boolean;
};
export type OfficeVersion = {
  id: string;
  created: number;
  kind: 'draft' | 'manual' | 'revision' | 'restore' | 'original';
  base: string;
  checksum: string;
  size: number;
};
export type DiskIssue = 'busy' | 'changed' | 'readonly' | 'missing';
export type OfficeOrigin = { source: OfficeSource; checksum: string };
export type OfficeFile = {
  hasOriginal?: boolean;
  reviewOnly?: boolean;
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
  /** An explicitly selected, previewed PDF crop. Base64 JPEG, reference only. */
  image?: string;
}
export interface OfficeRequest {
  defense?: boolean;
  /** One-based position of the excerpt used only for voice and register. */
  styleSample?: number;
  format: DeskFormat;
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

const encodedLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
// Catch oversized groups while collecting passages, before a user writes a
// detailed instruction. The final serialized request is checked independently.
export function fitsReviewScope(passages: Passage[]) {
  return (
    passages.every((p) => p.text.length <= 12000) &&
    encodedLength(
      passages.map(({ label, text, editable, display }) => ({ label, text, editable, display })),
    ) <= 63700
  );
}

// Whitelist fields on both sides of IPC. Only temporary, one-based ordinals cross the model boundary.
export function reviewPassages(
  value: Pick<OfficeRequest, 'format' | 'defense' | 'passages'>,
): Passage[] {
  check(value && ['docx', 'xlsx', 'pptx', 'pdf'].includes(value.format));
  check(Array.isArray(value.passages) && value.passages.length > 0 && value.passages.length <= 80);
  let imageBytes = 0,
    images = 0;
  const passages = value.passages.map((p) => {
    check(p && short(p.label, 300) && short(p.text, 12000) && typeof p.editable === 'boolean');
    check(value.format !== 'pdf' || !p.editable);
    if (p.image !== undefined) {
      check(
        !p.editable &&
          !value.defense &&
          (value.format === 'docx' || value.format === 'pdf') &&
          typeof p.image === 'string' &&
          p.image.length <= 1_500_000 &&
          p.image.length % 4 === 0 &&
          /^\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(p.image),
      );
      images++;
      imageBytes += p.image.length;
    }
    check(p.display === undefined || short(p.display, 2000));
    check(p.draft === undefined || (p.editable && short(p.draft, 12000)));
    return {
      label: p.label,
      text: p.text,
      editable: p.editable,
      ...(p.draft ? { draft: p.draft } : {}),
      ...(p.image ? { image: p.image } : {}),
      ...(p.display ? { display: p.display } : {}),
    };
  });
  check(images <= 3 && imageBytes <= 3_000_000 && passages.filter((p) => p.editable).length <= 24);
  return passages;
}

export function reviewRequest(value: OfficeRequest): OfficeRequest {
  check(value && ['zh', 'en'].includes(value.language) && short(value.instruction, 4000));
  const passages = reviewPassages(value);
  const sample = value.styleSample;
  if (sample !== undefined) {
    check(
      Number.isInteger(sample) &&
        !value.defense &&
        (value.format === 'docx' || value.format === 'pptx'),
    );
    const p = passages[sample - 1];
    check(
      p &&
        !p.editable &&
        !p.image &&
        !p.display &&
        !p.draft &&
        passages.some((item) => item.editable),
    );
  }
  const request = {
    ...(value.defense === true ? { defense: true } : {}),
    ...(sample !== undefined ? { styleSample: sample } : {}),
    format: value.format,
    instruction: value.instruction,
    language: value.language,
    passages,
  };
  check(
    new TextEncoder().encode(
      JSON.stringify(request, (key, value) => (key === 'image' ? undefined : value)),
    ).length <= 64000,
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
      ids.every((i) => Number.isInteger(i) && i !== input.styleSample && !!input.passages[i - 1]),
  );
  return [...new Set(ids)];
}
export function reviewChange(input: OfficeRequest, c: OfficeChange): OfficeChange {
  check(c && Number.isInteger(c.id));
  const p = input.passages[c.id - 1];
  check(
    p?.editable &&
      c.id !== input.styleSample &&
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
