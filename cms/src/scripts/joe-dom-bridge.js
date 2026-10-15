// A scoped adapter for the DOM operations used by the original Joe actions.
// It does not install jQuery or expose a global selector helper.
export function createJoeDom({ container, owner, data, onError = () => {} }) {
  let modal;
  let disposed = false;
  const cleanups = [];
  const wrap = (nodes) => new Collection(nodes);
  const select = (root, selector) => [
    ...(root.matches?.(selector) ? [root] : []),
    ...root.querySelectorAll(selector),
  ];
  class Collection {
    constructor(nodes) { this.nodes = [...nodes]; this.nodes.forEach((node, i) => { this[i] = node; }); this.length = this.nodes.length; }
    each(action) { this.nodes.forEach(action); return this; }
    append(value) {
      const nodes = value instanceof Collection ? value.nodes : typeof value === 'string' ? parse(value) : [value];
      return this.each(parent => { for (const node of nodes) { parent.append(node); if (node.matches?.('.cm-modal')) { modal = node; modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', 'Joe编辑器工具'); modal.tabIndex = -1; } } });
    }
    on(type, selector, handler) {
      if (typeof selector === 'function') { handler = selector; selector = null; }
      return this.each(node => {
        const listener = (event) => {
          const target = selector ? event.target.closest(selector) : node;
          if (!target || (selector && !node.contains(target))) return;
          try { handler.call(target, event); } catch (error) { onError(error.message); }
        };
        node.addEventListener(type, listener); cleanups.push(() => node.removeEventListener(type, listener));
      });
    }
    html(value) { if (value === undefined) return this[0]?.innerHTML; return this.each(node => { node.innerHTML = value; }); }
    val(value) { if (value === undefined) return this[0]?.value; return this.each(node => { node.value = value; }); }
    attr(name, value) { if (value === undefined) return this[0]?.getAttribute(name); return this.each(node => node.setAttribute(name, value)); }
    addClass(value) { return this.each(node => node.classList.add(...value.split(' '))); }
    removeClass(value) { return this.each(node => node.classList.remove(...value.split(' '))); }
    toggleClass(value) { return this.each(node => node.classList.toggle(value)); }
    show() { return this.each(node => { node.style.display = ''; }); }
    hide() { return this.each(node => { node.style.display = 'none'; }); }
    width(value) { if (value === undefined) return this[0]?.getBoundingClientRect().width; return this.each(node => { node.style.width = typeof value === 'number' ? value + 'px' : value; }); }
    siblings() { return wrap([...new Set(this.nodes.flatMap(node => [...(node.parentElement?.children || [])].filter(other => other !== node)))]); }
    stop() { return this; }
    animate(values) { return this.each(node => node.scrollTo({ ...values, left: values.scrollLeft, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })); }
    click() { return this.each(node => node.click()); }
  }
  function parse(html) { const template = document.createElement('template'); template.innerHTML = html.trim(); return [...template.content.children]; }
  function $(value) {
    if (typeof value !== 'string') return wrap(value ? [value] : []);
    if (value.trim().startsWith('<')) return wrap(parse(value));
    if (value === 'body') return wrap([document.body]);
    if (value.startsWith('.cm-modal')) return wrap(modal ? select(modal, value) : []);
    return wrap(select(container, value).concat(owner && owner !== container ? select(owner, value).filter(node => !container.contains(node)) : []));
  }
  $.ajax = async ({ url, success }) => {
    try { const result = data[url]; if (!result) throw new Error('此工具数据尚未提供'); await Promise.resolve(); if (!disposed) success(result); }
    catch (error) { if (!disposed) onError(error.message); }
  };
  return {
    $, get modal() { return modal; },
    dispose() { disposed = true; cleanups.forEach(cleanup => cleanup()); modal?.remove(); },
  };
}
