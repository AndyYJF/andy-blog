export const PREVIEW_THEME_KEY = 'astro-preview-theme-v2';

export function previewThemeFromStorage(storage) {
  try {
    const saved = storage?.getItem?.(PREVIEW_THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* ignore */
  }
  return 'light';
}
