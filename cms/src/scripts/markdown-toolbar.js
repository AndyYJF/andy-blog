import { EditorSelection, StateEffect } from '@codemirror/state';
import { undo, redo } from '@codemirror/commands';
import { keymap } from '@codemirror/view';
import { markdownIcons } from './markdown-icons.js';
const tools = [
  ['undo', '↶', '撤销'],
  ['redo', '↷', '重做'],
  ['bold', 'B', '加粗'],
  ['italic', 'I', '斜体'],
  ['strike', 'S̶', '删除线'],
  ['inline', '‹›', '行内代码'],
  ['hr', '—', '分隔线'],
  ['quote', '❝', '引用'],
  ['heading', 'H₂', '二级标题'],
  ['ordered', '1.', '有序列表'],
  ['list', '☷', '无序列表'],
  ['task', '☑', '任务列表'],
  ['link', '↗', '链接'],
  ['image', '▧', '图片Markdown'],
  ['table', '▦', '表格'],
  ['code', '</>', '代码块'],
  ['math', '∑', '行内公式'],
  ['formula', '∫', '公式块'],
  ['mermaid', '◇', 'Mermaid图表'],
  ['netease', '♫', '网易云音乐'],
  ['bilibili', '▷', 'B站视频'],
  ['callout', 'ⓘ', '提示块'],
  ['fold', '▤', '折叠块'],
];
export function mountMarkdownToolbar({ parent, editor, readOnly, onAction = () => {} }) {
  const toolbar = document.createElement('div');
  toolbar.className = 'markdown-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Markdown插入工具');
  function change(text, placeholder) {
    const view = editor(),
      selection = view.state.selection.main,
      offset = placeholder ? text.indexOf(placeholder) : -1;
    view.dispatch({
      changes: { from: selection.from, to: selection.to, insert: text },
      selection: EditorSelection.range(
        selection.from + (offset < 0 ? text.length : offset),
        selection.from + (offset < 0 ? text.length : offset + placeholder.length),
      ),
      userEvent: 'input.toolbar',
    });
    view.focus();
  }
  function wrap(before, after, placeholder) {
    const view = editor(),
      selection = view.state.selection.main,
      selected = view.state.sliceDoc(selection.from, selection.to),
      content = selected || placeholder;
    change(before + content + after, content);
  }
  function lines(prefix) {
    const view = editor(),
      range = view.state.selection.main,
      from = view.state.doc.lineAt(range.from).from,
      to = view.state.doc.lineAt(range.to).to,
      old = view.state.sliceDoc(from, to),
      text = old
        .split('\n')
        .map((line, index) => (typeof prefix === 'function' ? prefix(index) : prefix) + line)
        .join('\n');
    view.dispatch({
      changes: { from, to, insert: text },
      selection: EditorSelection.cursor(from + text.length),
      userEvent: 'input.toolbar',
    });
    view.focus();
  }
  const actions = {
    undo: () => undo(editor()),
    redo: () => redo(editor()),
    bold: () => wrap('**', '**', '加粗文字'),
    italic: () => wrap('*', '*', '斜体文字'),
    strike: () => wrap('~~', '~~', '删除线文字'),
    inline: () => wrap('`', '`', '代码'),
    hr: () => change('\n\n---\n\n'),
    quote: () => lines('> '),
    heading: () => lines('## '),
    ordered: () => lines((index) => `${index + 1}. `),
    list: () => lines('- '),
    task: () => lines('- [ ] '),
    link: () => wrap('[', '](https://example.com/)', '链接文字'),
    image: () =>
      change('![图片描述](https://example.com/image.webp)', 'https://example.com/image.webp'),
    table: () => change('\n| 表头一 | 表头二 |\n| --- | --- |\n| 内容一 | 内容二 |\n', '内容一'),
    code: () => wrap('\n```text\n', '\n```\n', '代码内容'),
    math: () => wrap('$', '$', 'x^2'),
    formula: () => wrap('\n$$\n', '\n$$\n', 'x^2'),
    mermaid: () => change('\n```mermaid\ngraph LR\n A[开始] --> B[完成]\n```\n', '开始'),
    netease: () => change('\n{netease id="123456"}\n', '123456'),
    bilibili: () => change('\n{bilibili bvid="BV1xxxxxxxxx"}\n', 'BV1xxxxxxxxx'),
    callout: () => change('\n:::alert{type="info"}\n提示内容\n:::\n', '提示内容'),
    fold: () => change('\n:::collapse{label="展开详情"}\n详细内容\n:::\n', '详细内容'),
  };
  let group;
  for (const [key, , title] of tools) {
    if (['undo', 'bold', 'ordered', 'link', 'math', 'netease'].includes(key)) {
      group = document.createElement('div');
      group.className = 'markdown-tool-group';
      toolbar.append(group);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">${markdownIcons[key]}</svg>`;
    const shortcut = { bold: 'Ctrl/⌘+B', italic: 'Ctrl/⌘+I', link: 'Ctrl/⌘+K' }[key];
    button.title = title + (shortcut ? ` (${shortcut})` : '');
    button.setAttribute('aria-label', title);
    button.dataset.mdTool = key;
    button.disabled = readOnly;
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      onAction();
      actions[key]();
      editor().focus();
    });
    group.append(button);
  }
  parent.prepend(toolbar);
  if (!readOnly)
    editor().dispatch({
      effects: StateEffect.appendConfig.of(
        keymap.of(
          [
            ['Mod-b', 'bold'],
            ['Mod-i', 'italic'],
            ['Mod-k', 'link'],
          ].map(([key, action]) => ({
            key,
            run: () => {
              actions[action]();
              return true;
            },
          })),
        ),
      ),
    });
  return toolbar;
}
