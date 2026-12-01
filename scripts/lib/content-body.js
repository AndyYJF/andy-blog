import { convertShortcodes } from './shortcodes.js';
import { normalizeHeadings } from './headings.js';
import { remapFenceLangs } from './fence-langs.js';
import { normalizeJoeTaskMarkers } from './joe-task-markers.js';
import {
  repairKnownContent,
  normalizeIncidentalTrailingWhitespace,
} from './content-presentation.js';
export function prepareArticleBody(item, { translation = false, text = item.text } = {}) {
  const sourceFormat = /^<!--markdown-->/i.test(String(item.text || '')) ? 'markdown' : 'html';
  let body = String(text || '')
    .replace(/^<!--markdown-->\s*/i, '')
    .replace(/\r\n/g, '\n');
  const repaired = translation ? { text: body, count: 0 } : repairKnownContent(item, body);
  body = repaired.text;
  const joeTasks = normalizeJoeTaskMarkers(body, { sourceFormat });
  body = joeTasks.text;
  const headings = normalizeHeadings(body);
  body = headings.text;
  const converted = convertShortcodes(body, item.cid);
  body = converted.text;
  const fences = remapFenceLangs(body);
  body = fences.text;
  if (sourceFormat === 'markdown') body = normalizeIncidentalTrailingWhitespace(body);
  return {
    body,
    sourceFormat,
    shortcodeHits: converted.hits,
    headingFixes: headings.count,
    fenceRemaps: fences.remaps,
    contentRepairs: repaired.count,
    joeTaskMarkers: joeTasks.count,
  };
}
