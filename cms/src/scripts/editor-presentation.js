export function mountEditorPresentation({ card, source, preview, refreshPreview, measureEditor }) {
  const media = matchMedia('(max-width:800px)'),
    controls = document.createElement('div');
  controls.className = 'editor-view-switch';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', '编辑器视图');
  const buttons = new Map();
  let mode;
  const storageKey = () => (media.matches ? 'cms-editor-view-mobile' : 'cms-editor-view-desktop');
  function apply(value) {
    mode = value;
    card.dataset.view = value;
    for (const [key, button] of buttons) button.setAttribute('aria-pressed', String(key === value));
    source.inert = value === 'preview';
    preview.inert = value === 'edit';
    if (value !== 'preview') measureEditor?.();
    if (value !== 'edit') refreshPreview();
  }
  function preferred() {
    try {
      const value = localStorage.getItem(storageKey());
      if (['edit', 'preview', 'split'].includes(value) && !(media.matches && value === 'split'))
        return value;
    } catch {}
    return media.matches ? 'edit' : 'split';
  }
  for (const [key, label] of [
    ['edit', '编辑'],
    ['preview', '预览'],
    ['split', '分栏'],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.dataset.editorView = key;
    button.addEventListener('click', () => {
      apply(key);
      try {
        localStorage.setItem(storageKey(), key);
      } catch {}
    });
    buttons.set(key, button);
    controls.append(button);
  }
  const responsive = () => apply(preferred());
  media.addEventListener('change', responsive);
  card.querySelector(':scope>.toolbar').prepend(controls);
  apply(preferred());
  return {
    togglePreview() { apply(mode === 'edit' ? (media.matches ? 'preview' : 'split') : 'edit'); },
    ensureEditor() {
      if (mode === 'preview') apply('edit');
    },
    dispose() {
      media.removeEventListener('change', responsive);
    },
  };
}
