import { replyLength, replyCount, type ReplyRequest } from '../../contracts/src/word-replies';
import { officeDesigns, slideLayouts } from '../../contracts/src/office-design';
import { deskFormat, type OfficeLink } from '../../contracts/src/office';
import { createHash } from 'node:crypto';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { CapabilityContext } from './index';
import type { ReviewCache } from './office';
import { wordFormatOptions, type FormatRequest } from './word-format-options';
import { documentCursor, documentQuery, plainTextPage } from './document-page';

const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const string = { type: 'string' };

const integer = { type: 'integer', minimum: 0 };
const dataRow = {
  type: 'array',
  maxItems: 100,
  items: { anyOf: [string, { type: 'number' }, { type: 'boolean' }] },
};
const sheetRows = {
  type: 'array',
  maxItems: 1000,
  items: {
    ...dataRow,
    items: {
      anyOf: [
        ...dataRow.items.anyOf,
        object({ expression: { type: 'string', maxLength: 8192 } }, ['expression']),
      ],
    },
  },
};
const figureFields = { imageAssetId: string, alt: { type: 'string', maxLength: 320 } };
const result = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  additionalProperties: true,
});
const artifact = result({ id: string, name: string, extension: string, size: integer });
const nextCursor = { anyOf: [integer, { type: 'null' }] };
const location = {
  assetId: string,
  path: { type: 'string', maxLength: 4096 },
  version: {
    type: 'string',
    description: 'Optional project file version from a previous read. Reject changes.',
  },
};
const reader = object({
  ...location,
  cursor: integer,
  query: { type: 'string', minLength: 1, maxLength: 160 },
});
type Source = { assetId?: string; path?: string; version?: string };
type Query = Source & {
  cursor?: number;
  query?: string;
  recalculate?: boolean;
  includeNotes?: boolean;
  outline?: boolean;
  checks?: boolean;
  layout?: boolean;
};

function receipt(value: object, link?: OfficeLink) {
  // Direct calls receive JSON text. The same tool called from native Pi
  // codemode returns the object so scripts never need to parse display text.
  const json = JSON.stringify(value);
  return {
    content: [{ type: 'text' as const, text: json }],
    structuredContent: JSON.parse(json),
    details: {
      size: json.length,
      ...(link && deskFormat(link.name)
        ? { document: 'checks' in value ? { ...link, submission: true } : link }
        : {}),
    },
  };
}

export function documentTools(context: CapabilityContext, cache: ReviewCache): AgentTool[] {
  async function read(
    { assetId, path, version }: Source,
    signal?: AbortSignal,
    continuing = false,
  ) {
    signal?.throwIfAborted();
    if (!!assetId === !!path)
      throw new Error('Choose exactly one attachment assetId or project-relative path');
    if (assetId) {
      if (version !== undefined) throw new Error('Version is only needed for project files');
      const source = await context.callHost('read_asset', { assetId }, signal);
      signal?.throwIfAborted();
      return {
        extension: source.asset.extension as string,
        name: source.asset.name as string,
        bytes: Buffer.from(source.dataBase64, 'base64'),
        project: false,
        result: (value: object) => receipt(value, { source: { assetId }, name: source.asset.name }),
      };
    }
    if (!path || !context.readProjectDocument)
      throw new Error('Select a project or attach this document first');
    const bytes = await context.readProjectDocument(path, signal);
    signal?.throwIfAborted();
    const current = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
    const prior = continuing ? cache.versions?.get(path) : undefined;
    if ((version !== undefined && version !== current) || (prior && prior !== current))
      throw new Error(
        'Project file changed. Read it again from the beginning and verify the target before continuing.',
      );
    return {
      result(value: object) {
        (cache.versions ??= new Map()).set(path, current);
        return receipt(
          { ...value, version: current },
          context.projectId
            ? {
                source: { workspaceId: context.projectId, path },
                name: path.split('/').pop()!,
                version: current,
              }
            : undefined,
        );
      },
      bytes,
      extension: path.split('.').pop()!.toLowerCase(),
      name: path.split('/').pop()!,
      project: true,
    };
  }
  return [
    {
      name: 'read_file',
      label: 'Read a file / 读取文档',
      description:
        'Read an attachment (assetId) or selected project file (relative path). Use a literal query to narrow results before paging with nextCursor. Office and PDF return blocks with part, zero-based paragraph, page, slide, sheet, cell, value or formula. With a query, PDF and text files return matching lines. Long paragraphs return excerpts. Fragment offsets are UTF-16. Reuse version to avoid mixed revisions. Use read_feedback for annotations. XLSX formulas show stored results by default. Set recalculate=true to check them locally and compare savedValue. DOCX outline=true returns styled headings only. DOCX layout=true includes text, layoutId, page settings in mm and common body format per paragraph. Inspect both the template and draft before formatting. Missing or mixed properties and actual page rendering need review. For submission review, DOCX checks=true alone returns counts and locations of field risks, comments, revisions and identity metadata flags without names or text. It cannot certify anonymity or layout. Tables include 1-based table, row and column. Set includeNotes=true to include Word footnotes and endnotes or PPTX speaker notes. Read image descriptions as text only. Chart series contain plotted cache values, not live workbook values. Check warnings and hidden flags.',
      parameters: object({
        ...reader.properties,
        recalculate: { type: 'boolean' },
        includeNotes: { type: 'boolean' },
        outline: { type: 'boolean' },
        checks: { type: 'boolean' },
        layout: { type: 'boolean' },
      }),
      outputSchema: result({
        type: string,
        version: string,
        totalBlocks: integer,
        blocks: { type: 'array', items: { type: 'object' } },
        text: string,
        feedback: { type: 'object' },
        checks: { type: 'object' },
        layoutId: string,
        layout: { type: 'object' },
        nextCursor,
      }),
      execute: async (_id, args, signal) => {
        const input = args as Query;
        const cursor = documentCursor(input.cursor);
        documentQuery(input.query);
        const { extension, name, bytes, project, result } = await read(input, signal, cursor > 0);
        if (input.recalculate && extension !== 'xlsx')
          throw new Error('Recalculation requires an XLSX workbook');
        if (input.includeNotes && !['docx', 'pptx'].includes(extension))
          throw new Error('Notes require DOCX or PPTX');
        if (input.outline && extension !== 'docx')
          throw new Error('An outline requires a DOCX file');
        if (input.layout && (extension !== 'docx' || input.checks))
          throw Error('Choose a DOCX source. Use layout separately from checks.');
        if (input.checks) {
          if (extension !== 'docx' || cursor || input.query || input.outline || input.includeNotes)
            throw new Error('Use checks alone with a DOCX source');
          const { readOfficeArchive } = await import('./office-archive');
          const { inspectSubmission } = await import('./word-checks');
          const parts = await readOfficeArchive(bytes, project);
          signal?.throwIfAborted();
          const { summary } = inspectSubmission(parts);
          return result({ type: 'docx', checks: summary });
        }
        const options = {
          query: input.query,
          project,
          signal,
          recalculate: input.recalculate,
          includeNotes: input.includeNotes,
          outline: input.outline,
          layout: input.layout,
        };
        if (extension === 'pdf') {
          const { readPdf } = await import('./office');
          return result(await readPdf(bytes, cursor, signal, cache, options));
        }
        if (['docx', 'xlsx', 'pptx'].includes(extension)) {
          const { readOffice } = await import('./office');
          return result(await readOffice(bytes, cursor, cache, options));
        }
        if (!['txt', 'md', 'csv', 'json'].includes(extension))
          throw new Error('Choose TXT, MD, CSV, JSON, DOCX, XLSX, PPTX or PDF');
        return result(plainTextPage(bytes, name, cursor, input.query));
      },
    },
    {
      name: 'read_feedback',
      label: 'Read comments and revisions / 读取批注和修订',
      description:
        'Read Word comments, resolved flags and revisions or PDF annotations. Choose one assetId or project-relative path. Optional literal query matches reviewer, thread text, quote, kind or state. Continue using nextCursor independently of read_file. The total includes replies and tracked changes. Use threadCount, replyCount, resolvedCount and revisionCount to distinguish them. Items contain id, parentId for replies, body (reviewer text), quote (marked passage), nearby (context only) and one-based PDF page or Word paragraph. For a single marked passage, prefer reviewId and commentId in edit_office over converting paragraph numbers. Visual or partial marks need verification. If reviewId is available, edit_office can attempt replies to open Word comments in a new copy. Do this only when requested.',
      parameters: reader,
      outputSchema: result({
        format: string,
        reviewId: string,
        version: string,
        total: integer,
        items: { type: 'array', items: { type: 'object' } },
        nextCursor,
        partial: { type: 'boolean' },
      }),
      execute: async (_id, args, signal) => {
        const input = args as Query;
        const cursor = documentCursor(input.cursor);
        documentQuery(input.query);
        const { extension, bytes, project, result } = await read(input, signal, cursor > 0);
        const { readFeedback } = await import('./office');
        return result(
          await readFeedback(bytes, extension, cursor, project, signal, cache, input.query),
        );
      },
    },
    {
      name: 'edit_office',
      label: 'Edit an Office copy',
      outputSchema: result({
        artifact,
        changes: integer,
        recalculated: integer,
        chartUpdates: integer,
        chartReview: { type: 'boolean' },
        editedCommentIds: { type: 'array', items: string },
        repliesAdded: integer,
        originalPreserved: { type: 'boolean' },
      }),
      description:
        'Choose one assetId or project path (up to 8 MiB). Edit a DOCX/PPTX by literal text replacement, or XLSX by cell edits. To revise marked Word text, give top-level reviewId from read_feedback and replacements with commentId, find and replace. Use one exact phrase unique within each open root quote, one replacement per comment, no other selectors. Re-read the copy to verify. Only when asked to put replies inside a Word copy, use replies alone with reviewId from read_feedback and open root comment IDs. These replies are labelled Waven. Read the output with read_feedback. Never infer approval or claim changes without evidence. For DOCX layout only, use formatting alone with the target layoutId and up to 500 zero-based body paragraph numbers across groups. Copy only intended properties from a sample format into set. Use one line spacing and one first-line indent unit per group. Skip formatBlocked and mixed properties. Read the result with layout=true. Preserve the original and save a new output copy. Read the file first. Preserve the author’s voice, evidence, caveats, terminology and citations. Revise only what the task needs. Match one unique phrase or set all for a global edit. Use part, zero-based paragraph and optional UTF-16 offset to disambiguate. PPTX speaker notes require an explicit notes part and paragraph. Existing package parts and surrounding formatting are retained; replacement text inherits its starting run style. XLSX cells take one of value, formula (SUM/AVERAGE/MIN/MAX range) or expression (local A1 arithmetic starting with = and supported functions). Formula caches are recalculated locally.',
      parameters: object(
        {
          ...location,
          outputName: string,
          reviewId: { ...string, description: 'For comment-targeted replacements only.' },
          replies: object(
            {
              reviewId: string,
              items: {
                type: 'array',
                minItems: 1,
                maxItems: replyCount,
                items: object(
                  {
                    commentId: string,
                    text: { type: 'string', minLength: 1, maxLength: replyLength },
                  },
                  ['commentId', 'text'],
                ),
              },
            },
            ['reviewId', 'items'],
          ),
          formatting: object(
            {
              layoutId: string,
              groups: {
                type: 'array',
                minItems: 1,
                maxItems: 40,
                items: object(
                  {
                    paragraphs: {
                      type: 'array',
                      minItems: 1,
                      maxItems: 500,
                      items: integer,
                      uniqueItems: true,
                    },
                    set: { ...object(wordFormatOptions), minProperties: 1 },
                  },
                  ['paragraphs', 'set'],
                ),
              },
            },
            ['layoutId', 'groups'],
          ),
          replacements: {
            type: 'array',
            maxItems: 40,
            items: object(
              {
                find: string,
                replace: string,
                commentId: string,
                all: { type: 'boolean' },
                part: string,
                paragraph: integer,
                offset: integer,
              },
              ['find', 'replace'],
            ),
          },
          cells: {
            type: 'array',
            maxItems: 1000,
            items: object(
              {
                sheet: string,
                cell: string,
                value: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
                expression: {
                  type: 'string',
                  maxLength: 8192,
                  description:
                    'Local calculation, e.g. =ROUND((C2-B2)/B2,4). No external or network data.',
                },
                formula: object(
                  {
                    function: { type: 'string', enum: ['SUM', 'AVERAGE', 'MIN', 'MAX'] },
                    range: string,
                  },
                  ['function', 'range'],
                ),
              },
              ['sheet', 'cell'],
            ),
          },
        },
        ['outputName'],
      ),
      replay: 'never',
      execute: async (id, args, signal) => {
        const input = args as Source & {
          outputName: string;
          formatting?: FormatRequest;
          replies?: ReplyRequest;
          reviewId?: string;
          replacements?: import('./office').TextReplacement[];
          cells?: import('./office').CellEdit[];
        };
        const { bytes, extension } = await read(input, signal, true);
        if (!['docx', 'pptx', 'xlsx'].includes(extension))
          throw new Error('Choose an editable DOCX, PPTX or XLSX. PDF feedback is read-only.');
        const { editOffice } = await import('./office');
        const edited = await editOffice(bytes, input);
        signal?.throwIfAborted();
        if (!input.outputName.toLowerCase().endsWith(`.${edited.type}`))
          throw new Error('Keep the same Office output extension');
        const artifact = await context.callHost(
          'create_artifact',
          {
            name: input.outputName,
            dataBase64: Buffer.from(edited.bytes).toString('base64'),
            ...(input.assetId || (context.projectId && input.path)
              ? {
                  origin: {
                    source: input.assetId
                      ? { assetId: input.assetId }
                      : { workspaceId: context.projectId, path: input.path },
                    checksum: createHash('sha256').update(bytes).digest('hex'),
                  },
                }
              : {}),
            operationId: context.operationId(id),
          },
          signal,
        );
        return receipt(
          {
            artifact,
            changes: edited.changes,
            ...(input.formatting ? { formattedParagraphs: edited.changes } : {}),
            ...(input.replies ? { repliesAdded: edited.changes } : {}),
            ...(input.reviewId
              ? { editedCommentIds: input.replacements!.map((r) => r.commentId!) }
              : {}),
            originalPreserved: true,
            recalculated: edited.recalculated,
            chartUpdates: edited.chartUpdates,
            chartReview: edited.chartReview,
            ...(edited.chartReview
              ? { warning: 'Some chart caches cannot be checked. Review chart data before use.' }
              : {}),
          },
          { source: { assetId: artifact.id }, name: artifact.name },
        );
      },
    },
    {
      name: 'create_office',
      label: 'Create an Office file',
      outputSchema: artifact,
      description:
        'Create editable Office files. Prefer charts to screenshots of data. For Word, choose diagrams whose labels remain legible on dark pages, e.g. an opaque light plot background. Use academic for research (default), journal for editorial prose, brief for a bold data briefing. Match the author’s register. Prefer concrete observations and precise limits. Skip stock introductions, inflated claims and repetitive summaries. DOCX accepts paragraphs or blocks (heading with level, subtitle, lead, paragraph, note, plain-text equation with optional number in caption, reference, header-first table, image). For a thesis start with an optional cover (text is a short label above the file title, optional subtitle and details lines). Include contents (text is its label, level is the deepest heading, default 2). Check cached page numbers in Word after layout changes. XLSX accepts header-first rows or named sheets (10000 cells total). Strings are literal. Use {expression:"=C2/B2"} for a locally verified formula (up to 1000). Supply column formats in order, e.g. integer or percent (0.25 displays as 25.00%). PPTX slides need one specific claim or question in the title, optional takeaway, bullets (may be empty) and optional caption for units/source. Avoid restating a title. Put spoken details, qualifications and sources in notes. Default layout adapts to content. Use comparison for two peers, sequence only for 2–4 ordered steps, auto for charts. An opening may include one image. For 2–3 contrasting figures use measures with labels, exact values and optional detail, empty bullets, auto layout, no media. For an editable table use table.rows (header first, 2–8 × 2–6, one short line per cell) with optional highlightRow (1 = first data row), auto layout, empty bullets, no measures or media. Use an inspected PNG/JPEG imageAssetId for a Word figure or instead of a slide chart. Charts use 2–24 short labels and 1–5 named series of matching length. Verify units and values. Use edit_office for existing templates.',
      parameters: object(
        {
          format: { type: 'string', enum: ['docx', 'xlsx', 'pptx'] },
          design: { type: 'string', enum: officeDesigns },
          outputName: string,
          title: string,
          paragraphs: { type: 'array', maxItems: 200, items: string },
          blocks: {
            type: 'array',
            minItems: 1,
            maxItems: 400,
            items: object(
              {
                kind: {
                  type: 'string',
                  enum: [
                    'cover',
                    'contents',
                    'heading',
                    'subtitle',
                    'lead',
                    'paragraph',
                    'note',
                    'equation',
                    'table',
                    'image',
                    'reference',
                  ],
                },
                text: string,
                level: { type: 'integer', minimum: 1, maximum: 3 },
                subtitle: { type: 'string', maxLength: 100 },
                details: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 72 } },
                pageBreakBefore: { type: 'boolean' },
                rows: {
                  type: 'array',
                  minItems: 2,
                  maxItems: 200,
                  items: { ...dataRow, maxItems: 10 },
                },
                caption: { type: 'string', maxLength: 280 },
                ...figureFields,
              },
              ['kind'],
            ),
          },
          rows: sheetRows,
          sheetName: string,
          sheets: {
            type: 'array',
            minItems: 1,
            maxItems: 12,
            items: object(
              {
                name: { type: 'string', minLength: 1, maxLength: 31 },
                rows: sheetRows,
                formats: {
                  type: 'array',
                  maxItems: 100,
                  items: { type: 'string', enum: ['auto', 'integer', 'decimal', 'percent'] },
                },
                freezeFirstColumn: { type: 'boolean' },
                filter: { type: 'boolean' },
                summaryRow: {
                  type: 'boolean',
                  description:
                    'Last row already contains totals. Emphasize it and exclude it from filtering.',
                },
              },
              ['name', 'rows'],
            ),
          },
          slides: {
            type: 'array',
            maxItems: 20,
            items: object(
              {
                title: string,
                bullets: { type: 'array', maxItems: 10, items: string },
                takeaway: { type: 'string', maxLength: 150 },
                layout: { type: 'string', enum: slideLayouts },
                caption: { type: 'string', maxLength: 220 },
                table: object(
                  {
                    rows: {
                      type: 'array',
                      minItems: 2,
                      maxItems: 8,
                      items: {
                        type: 'array',
                        minItems: 2,
                        maxItems: 6,
                        items: { anyOf: [{ type: 'string', maxLength: 80 }, { type: 'number' }] },
                      },
                    },
                    highlightRow: { type: 'integer', minimum: 1, maximum: 7 },
                  },
                  ['rows'],
                ),
                measures: {
                  type: 'array',
                  minItems: 2,
                  maxItems: 3,
                  items: object(
                    {
                      label: { type: 'string', maxLength: 80 },
                      value: { type: 'string', maxLength: 40 },
                      detail: { type: 'string', maxLength: 120 },
                    },
                    ['label', 'value'],
                  ),
                },
                notes: { type: 'string', maxLength: 6000 },
                ...figureFields,
                chart: object(
                  {
                    kind: { type: 'string', enum: ['line', 'column', 'bar'] },
                    labels: {
                      type: 'array',
                      minItems: 2,
                      maxItems: 24,
                      items: { type: 'string', maxLength: 32 },
                    },
                    series: {
                      type: 'array',
                      minItems: 1,
                      maxItems: 5,
                      items: object(
                        {
                          name: { type: 'string', maxLength: 48 },
                          values: {
                            type: 'array',
                            items: { type: 'number' },
                            minItems: 2,
                            maxItems: 24,
                          },
                        },
                        ['name', 'values'],
                      ),
                    },
                  },
                  ['kind', 'labels', 'series'],
                ),
              },
              ['title', 'bullets'],
            ),
          },
        },
        ['format', 'outputName', 'title'],
      ),
      replay: 'never',
      execute: async (id, args, signal) => {
        const input = args as Parameters<typeof import('./office').createOffice>[0] & {
          outputName: string;
        };
        if (!input.outputName.toLowerCase().endsWith(`.${input.format}`))
          throw new Error('Output name must match the requested Office format');
        const { createOffice } = await import('./office');
        const bytes = await createOffice(input, async (assetId) => {
          signal?.throwIfAborted();
          const { asset, dataBase64 } = await context.callHost('read_asset', { assetId }, signal);
          signal?.throwIfAborted();
          return { extension: asset.extension, bytes: Buffer.from(dataBase64, 'base64') };
        });
        signal?.throwIfAborted();
        const created = await context.callHost(
          'create_artifact',
          {
            name: input.outputName,
            dataBase64: Buffer.from(bytes).toString('base64'),
            operationId: context.operationId(id),
          },
          signal,
        );
        return receipt(created, { source: { assetId: created.id }, name: created.name });
      },
    },
    {
      name: 'write_text_file',
      label: 'Save a text output',
      outputSchema: artifact,
      description:
        'Create a real TXT, Markdown, CSV or JSON output in the application vault. Outputs never overwrite an original user file.',
      parameters: object({ outputName: string, text: { type: 'string', maxLength: 100000 } }, [
        'outputName',
        'text',
      ]),
      replay: 'never',
      execute: async (id, args, signal) => {
        const input = args as { outputName: string; text: string };
        if (!/\.(txt|md|csv|json)$/i.test(input.outputName))
          throw new Error('Use a text output extension');
        return receipt(
          await context.callHost(
            'create_artifact',
            {
              name: input.outputName,
              dataBase64: Buffer.from(input.text).toString('base64'),
              operationId: context.operationId(id),
            },
            signal,
          ),
        );
      },
    },
  ];
}
