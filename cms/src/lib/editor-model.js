export function editorModel(raw) {
  const match = /^<!--markdown-->/i.exec(raw),
    marker = match?.[0] || '',
    body = raw.slice(marker.length),
    breaks = body.match(/\r\n|\r|\n/g) || [],
    styles = [...new Set(breaks)];
  return {
    raw,
    marker,
    body,
    normalized: body.replace(/\r\n|\r/g, '\n'),
    mixed: styles.length > 1,
    separator: styles[0] || '\n',
    counts: {
      crlf: breaks.filter((x) => x === '\r\n').length,
      cr: breaks.filter((x) => x === '\r').length,
      lf: breaks.filter((x) => x === '\n').length,
    },
  };
}
export function serializeEditor(model, normalized, { normalizeTo } = {}) {
  if (normalized === model.normalized && !normalizeTo) return model.raw;
  if (model.mixed && !normalizeTo)
    throw new Error('混合换行：实际修改前请明确选择 LF 或 CRLF，并查看规范化说明');
  const separator = normalizeTo ?? model.separator;
  if (!['\n', '\r\n', '\r'].includes(separator)) throw new Error('无效换行选择');
  return model.marker + normalized.replace(/\n/g, separator);
}
