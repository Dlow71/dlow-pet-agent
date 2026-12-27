import { zipSync } from 'fflate';
import { Document, Packer, Paragraph, HeadingLevel } from 'docx';
import { readOfficeArchive } from '../src/office';

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const w14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const w15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
export const marked = 'monthly visits';
export const replacement = 'monthly recorded visits';
export const noteText = '请区分人次与独立读者。';
export const replyText = '核对记录后修改。';
const run = (text: string) => '<w:r><w:t xml:space="preserve">' + text + '</w:t></w:r>';
const ref = (id: number) => '<w:r><w:commentReference w:id="' + id + '"/></w:r>';
const start = (id: number) => '<w:commentRangeStart w:id="' + id + '"/>';
const end = (id: number) => '<w:commentRangeEnd w:id="' + id + '"/>';
const date = '2026-05-20T01:00:00Z';

/** Standard OOXML, assembled independently of the feedback reader. */
export async function reviewedWord(
  mode:
    | 'normal'
    | 'collapsed'
    | 'table'
    | 'sources'
    | 'removed'
    | 'cross'
    | 'fullReply'
    | 'protected'
    | 'sameRange'
    | 'dense' = 'normal',
) {
  // Fixed Word defaults: changing Waven's new-document typography must not
  // change the meaning of these hand-authored runs and mixed-format tests.
  const parts = await readOfficeArchive(
    await Packer.toBuffer(
      new Document({
        sections: [
          { children: [new Paragraph({ text: 'Study draft', heading: HeadingLevel.TITLE })] },
        ],
      }),
    ),
  );
  const append = (name: string, tag: string, text: string) => {
    const xml = Buffer.from(parts.get(name)!).toString();
    parts.set(name, Buffer.from(xml.replace('</' + tag + '>', text + '</' + tag + '>')));
  };
  const p = (id: number, inner: string) =>
    '<w:p w14:paraId="0010000' + id + '">' + inner + '</w:p>';
  const full = mode === 'fullReply' || mode === 'sameRange';
  const content = [
    p(1, run('Study draft')),
    ...(mode === 'table'
      ? [
          '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3120"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="3120"/></w:tcPr><w:p>' +
            run('Count monthly visits only.') +
            '</w:p></w:tc></w:tr></w:tbl>',
        ]
      : []),
    p(
      2,
      run('Count ') +
        start(7) +
        (full ? start(8) : '') +
        (mode === 'collapsed'
          ? end(7) + run(replacement)
          : run('monthly ') +
            '<w:r><w:rPr><w:b/></w:rPr><w:t>visits</w:t></w:r>' +
            (full ? end(8) : '') +
            end(7)) +
        ref(7) +
        ref(8) +
        run(' only.'),
    ),
    p(3, start(9) + run('Prior note') + end(9) + ref(9)),
    p(
      4,
      run('Total ') +
        '<w:del w:id="22" w:author="Reviewer B" w:date="' +
        date +
        '"><w:r><w:delText>users</w:delText></w:r></w:del>' +
        '<w:ins w:id="23" w:author="Reviewer B" w:date="' +
        date +
        '">' +
        run('visits') +
        '</w:ins>',
    ),
    p(5, '<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Marked</w:t></w:r>'),
    ...(mode === 'dense'
      ? Array.from(
          { length: 305 },
          (_, i) =>
            '<w:p><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Unit ' +
            i +
            '</w:t></w:r></w:p>',
        )
      : []),
    ...(mode === 'dense'
      ? [
          p(6, start(20) + run('目标原句') + end(20) + ref(20) + run('目标原句')),
          p(7, start(21) + run('A &amp; B') + end(21) + ref(21)),
        ]
      : []),
    ...(mode === 'sources'
      ? [
          p(6, run('本研究采用月度到访口径［２］。')),
          p(7, run('材料索引')),
          p(8, run('[2] 第一份 · 馆藏报告')),
          p(9, run('［２］ 第二份 · 到访统计说明')),
        ]
      : []),
    ...(mode === 'cross'
      ? [p(6, run('A ') + start(10) + run('first')), p(7, run('second') + end(10) + ref(10))]
      : []),
  ].join('');
  const xml = Buffer.from(parts.get('word/document.xml')!)
    .toString()
    .replace(/<w:body>[\s\S]*?<w:sectPr/, '<w:body>' + content + '<w:sectPr');
  parts.set('word/document.xml', Buffer.from(xml));
  const notes = [
    [7, 'Reviewer A', noteText],
    [8, 'Student', replyText],
    [9, 'Reviewer C', '已经确认。'],
    ...(mode === 'dense'
      ? [
          [20, 'Reviewer', '请检查第一处。'],
          [21, 'Reviewer', 'Replace both values.'],
        ]
      : []),
    ...(mode === 'cross' ? [[10, 'Reviewer A', 'Compare both paragraphs']] : []),
  ].filter((row) => mode !== 'removed' || row[0] !== 7);
  const comments = notes
    .map(
      ([id, author, text]) =>
        '<w:comment w:id="' +
        id +
        '" w:author="' +
        author +
        '" w:date="' +
        date +
        '"><w:p w14:paraId="100000' +
        String(id).padStart(2, '0') +
        '">' +
        run(String(text)) +
        '</w:p></w:comment>',
    )
    .join('');
  const extended = notes
    .map(
      ([id]) =>
        '<w15:commentEx w15:paraId="100000' +
        String(id).padStart(2, '0') +
        '" ' +
        (id === 8 && mode !== 'sameRange' ? 'w15:paraIdParent="10000007" ' : '') +
        'w15:done="' +
        (id === 9 ? '1' : '0') +
        '"/>',
    )
    .join('');
  parts.set(
    'word/comments.xml',
    Buffer.from(
      '<w:comments xmlns:w="' + w + '" xmlns:w14="' + w14 + '">' + comments + '</w:comments>',
    ),
  );
  parts.set(
    'word/commentsExtended.xml',
    Buffer.from('<w15:commentsEx xmlns:w15="' + w15 + '">' + extended + '</w15:commentsEx>'),
  );
  append(
    'word/_rels/document.xml.rels',
    'Relationships',
    '<Relationship Id="rId81" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>' +
      '<Relationship Id="rId82" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>',
  );
  append(
    '[Content_Types].xml',
    'Types',
    '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' +
      '<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/>',
  );
  if (mode === 'protected') {
    parts.set(
      'word/settings.xml',
      Buffer.from(
        '<w:settings xmlns:w="' +
          w +
          '"><w:documentProtection w:edit="readOnly" w:enforcement="1"/></w:settings>',
      ),
    );
  }
  return zipSync(Object.fromEntries(parts));
}

/** Actual two-page PDF with text markup, an invisible reply, a duplicate popup,
 * a hidden note, a link and a rotated page with no selectable text. */
export function reviewedPdf(extra = false) {
  const utf16 = (s: string) => '<FEFF' + Buffer.from(s, 'utf16le').swap16().toString('hex') + '>';
  const stream = 'BT /F1 18 Tf 50 680 Td (monthly visits) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 550 750] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R /Annots [7 0 R 8 0 R 9 0 R 10 0 R 11 0 R 12 0 R' +
      (extra ? ' 15 0 R 16 0 R 17 0 R 18 0 R' : '') +
      '] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 550 750] /Rotate 90 /Annots [13 0 R 14 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Annot /Subtype /Highlight /Rect [48 676 184 696] /QuadPoints [48 696 184 696 48 676 184 676] /C [1 1 0] /F 4 /T (Reviewer A) /Contents ' +
      utf16(noteText) +
      ' /Popup 8 0 R >>',
    '<< /Type /Annot /Subtype /Popup /Parent 7 0 R /Rect [200 620 500 710] >>',
    '<< /Type /Annot /Subtype /Text /IRT 7 0 R /RT /R /F 32 /Rect [227 670 242 685] /T (Student) /Contents ' +
      utf16(replyText) +
      ' >>',
    '<< /Type /Annot /Subtype /Link /Rect [48 676 184 696] /Contents (Link text) /Dest [4 0 R /Fit] >>',
    '<< /Type /Annot /Subtype /Text /Rect [300 600 322 622] /F 2 /Contents (Hidden note) >>',
    '<< /Type /Annot /Subtype /FreeText /Rect [50 610 300 640] /DA (/F1 12 Tf 0 g) /Contents (Revise methods.) >>',
    '<< /Type /Annot /Subtype /Ink /Rect [50 600 160 630] /InkList [[55 605 80 620 150 610]] /C [1 0 0] >>',
    '<< /Type /Annot /Subtype /Stamp /Rect [40 520 250 580] /Name /Draft /Contents (Check draft) >>',
  ];
  if (extra)
    objects.push(
      '<< /Type /Annot /Subtype /Text /IRT 16 0 R /RT /R /Rect [0 0 22 22] /Contents (Private nested response) >>',
      '<< /Type /Annot /Subtype /Text /IRT 11 0 R /RT /R /Rect [0 0 22 22] /Contents (Private response) >>',
      '<< /Type /Annot /Subtype /Text /IRT 7 0 R /RT /R /Rect [227 670 242 685] /F 32 /T (Teacher) /State (Accepted) /StateModel (Review) /Contents (Reviewed in file) >>',
      '<< /Type /Annot /Subtype /Text /Rect [0 0 22 22] /F 32 /Contents (NoView top-level) >>',
    );
  let pdf = '%PDF-1.7\n';
  let xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  objects.forEach((obj, i) => {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  });
  return new Uint8Array(
    Buffer.from(
      pdf +
        xref +
        'trailer\n<< /Size ' +
        (objects.length + 1) +
        ' /Root 1 0 R >>\nstartxref\n' +
        pdf.length +
        '\n%%EOF\n',
    ),
  );
}
