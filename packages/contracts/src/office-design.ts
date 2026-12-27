// Host, renderer and Pi exchange identifiers only. Never accept raw CSS,
// font paths, drawing commands or templates in presentation instructions.
export const officeDesigns = ['academic', 'journal', 'brief'] as const;
export type OfficeDesign = (typeof officeDesigns)[number];
export const slideLayouts = ['auto', 'opening', 'statement', 'comparison', 'sequence'] as const;
export type SlideLayout = (typeof slideLayouts)[number];

export function officeDesign(value?: unknown): OfficeDesign {
  if (value === undefined) return 'academic';
  if (!officeDesigns.includes(value as OfficeDesign)) throw new Error('Unknown Office design');
  return value as OfficeDesign;
}

export function slideLayout(value?: unknown): SlideLayout {
  if (value === undefined) return 'auto';
  if (!slideLayouts.includes(value as SlideLayout)) throw new Error('Unknown slide layout');
  return value as SlideLayout;
}

export type DesignSpec = {
  paper: string;
  ink: string;
  muted: string;
  accent: string;
  rule: string;
  tint: string;
  series: string[];
  cover: { paper: string; ink: string; accent: string; muted: string };
};

// Hex for native Office colours; converted to CSS only by the local preview.
export const designSpecs: Record<OfficeDesign, DesignSpec> = {
  academic: {
    paper: 'FFFFFF',
    ink: '192333',
    muted: '4E5D6B',
    accent: '244E80',
    rule: 'B5C1CF',
    tint: 'EAF0F5',
    series: ['224F83', 'B75128', '21756A', '81528C', '877025'],
    cover: { paper: 'FFFFFF', ink: '152439', accent: '244E80', muted: '495A70' },
  },
  journal: {
    paper: 'FAF7EF',
    ink: '282A24',
    muted: '5D594E',
    accent: 'A53B22',
    rule: 'C5BDAC',
    tint: 'F4EDE1',
    series: ['AC4427', '29645C', '866820', '73598D', '32516D'],
    cover: { paper: 'F6EFDE', ink: '24342A', accent: 'A53B22', muted: '575549' },
  },
  brief: {
    paper: 'FAFBFD',
    ink: '101A2B',
    muted: '485568',
    accent: '1744BC',
    rule: 'B5C3DA',
    tint: 'E7EDFF',
    series: ['174BC1', 'AB4B16', '006D71', '95507A', '695DA4'],
    cover: { paper: '173DA4', ink: 'FFFFFF', accent: 'CAF5AD', muted: 'E4ECFF' },
  },
};
