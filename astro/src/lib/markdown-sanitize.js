import { defaultSchema } from 'rehype-sanitize';
/** Drop prior definitions for a property so a later unrestricted entry wins. */
export function withoutProp(list = [], name) {
  return list.filter((entry) => (Array.isArray(entry) ? entry[0] : entry) !== name);
}

const svgPresentation = [
  'fill',
  'stroke',
  'strokeWidth',
  'strokeLineCap',
  'strokeLineJoin',
];

/** Allowlist for CMS/directive HTML after rehypeRaw; katex/mermaid run after this. */
export const markdownSanitizeSchema = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames || []),
    'svg',
    'path',
    'g',
    'circle',
    'rect',
    'iframe',
  ],
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes?.['*'] || []), 'className'],
    a: [...withoutProp(defaultSchema.attributes?.a, 'className'), 'className', 'rel', 'target'],
    img: [
      ...withoutProp(defaultSchema.attributes?.img, 'className'),
      'className',
      'loading',
      'decoding',
    ],
    iframe: ['src', 'className', 'loading', 'allowFullScreen', 'title'],
    svg: ['viewBox', 'ariaHidden', 'className', 'width', 'height', ...svgPresentation],
    path: ['d', ...svgPresentation],
    g: [...svgPresentation],
    circle: ['cx', 'cy', 'r', ...svgPresentation],
    rect: ['x', 'y', 'width', 'height', 'rx', 'ry', ...svgPresentation],
    div: [...withoutProp(defaultSchema.attributes?.div, 'className'), 'className', 'role'],
    details: ['className', 'open'],
    summary: [...withoutProp(defaultSchema.attributes?.summary, 'className'), 'className'],
    span: ['className'],
    pre: ['className'],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: ['http', 'https', 'mailto'],
    src: ['http', 'https'],
  },
};
