import { keymap } from '@codemirror/view';
import { Transaction, StateEffect } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import tools from './vendor/joe/tools.js';
import { createJoeActions } from './vendor/joe/actions.js';
import characters from './vendor/joe/character.json';
import emoji from './vendor/joe/emoji.json';
import { createJoeDom } from './joe-dom-bridge.js';
import { markdownIcons } from './markdown-icons.js';

const supported = new Set(['undo','redo','bold','italic','delete','code-inline','hr','quote','title','ordered-list','unordered-list','link','image','table','code-block','html','time','indent','character','emoji','task-no','task-yes','bilibili','netease-single','message','collapse','cloud','alert','clean','download','fullScreen','preview','draft','publish','about']);
const methods = { undo:'handleUndo',redo:'handleRedo',hr:'handleHr',quote:'handleQuote','ordered-list':'handleOrdered','unordered-list':'handleUnordered',link:'handleLink',image:'handleImage',table:'handleTable','code-block':'handleCodeBlock',html:'handleHtml',time:'handleTime',indent:'handleIndent',bilibili:'handleBilibili',message:'handleMessage',collapse:'handleCollapse',cloud:'handleCloud',alert:'handleAlert' };

export function mountJoeEditor({ parent, editor, readOnly, sourceFormat='markdown', onAction=()=>{}, onSave=()=>{}, onPublish=()=>{}, onUpload=()=>{}, onPreview=()=>{}, onError=()=>{}, title=()=>'' }) {
  const allowed=sourceFormat==='html' ? new Set(['undo','redo','html','time','character','emoji','clean','download','fullScreen','preview','draft','publish','about']) : new Set([...supported,'math','mermaid']);
  parent.classList.add('cm-container','joe-editor');
  const split = parent.querySelector('.split'); split.classList.add('cm-mainer');
  const toolbar = document.createElement('div'); toolbar.className='cm-tools joe-tools'; toolbar.setAttribute('role','toolbar'); toolbar.setAttribute('aria-label','Joe原版编辑器工具');
  parent.prepend(toolbar);
  const bridge = createJoeDom({container:parent,owner:parent.closest('.editor-panel'),data:{characters,emoji},onError});
  const config={expressionAPI:'expression',themeURL:''};
  const Base = createJoeActions(bridge.$,config);
  let lastFocus;
  const cleanup=[];
  class Port extends Base {
    _replaceSelection(cm,text) {
      if (readOnly) return;
      if (activeType==='netease-single') text=text.replace(/\{music\s+id="([^"]*)"[^}]*\}/g,'{netease id="$1"}');
      if (activeType==='html') text=text.replace(/^!!!\n|\n!!!\n?$/gm,'');
      cm.dispatch({...cm.state.replaceSelection(text),annotations:[Transaction.userEvent.of('input.toolbar'),isolateHistory.of('full')]});
    }
    _openModal(options) {
      lastFocus=document.activeElement;
      const confirm=options.confirm;
      super._openModal({...options,confirm:()=>{
        if(activeType==='table') for(const name of ['row','column']) {const input=bridge.modal.querySelector(`[name="${name}"]`);const value=Number(input.value);if(!Number.isInteger(value)||value<1||value>20)throw new Error('表格行列请输入1–20的整数');}
        confirm?.();
      }});
      if(activeType==='netease-single') for(const name of ['color','autoplay']) bridge.modal.querySelector(`[name="${name}"]`)?.closest('.fitem').setAttribute('hidden','');
      if(activeType==='image') {
        const upload=document.createElement('button');upload.type='button';upload.className='joe-upload';upload.textContent='从本机上传图片';upload.addEventListener('click',()=>{closeModal();onUpload();});bridge.modal.querySelector('.cm-modal__wrapper-bodyer').append(upload);
      }
      bridge.modal.querySelectorAll('.fitem label').forEach((label,index)=>{const input=label.nextElementSibling;if(input?.matches('input,textarea,select')){input.id='joe-field-'+index;label.htmlFor=input.id;}});
      requestAnimationFrame(()=>{if(!bridge.modal.classList.contains('active'))return;const inputs=[...bridge.modal.querySelectorAll('input:not([type=color]),textarea,select,button,[tabindex="0"]')];(inputs.find(node=>!node.closest('[hidden]')&&node.getClientRects().length)||bridge.modal).focus();});
    }
    handleDownload(cm) { const link=document.createElement('a');const url=URL.createObjectURL(new Blob([cm.state.doc.toString()],{type:'text/markdown;charset=utf-8'}));link.href=url;link.download=(title()||'新文章')+(sourceFormat==='html'?'.html':'.md');link.click();setTimeout(()=>URL.revokeObjectURL(url),0); }
  }
  const action = new Port(); let activeType;
  const closeModal=()=>{bridge.modal?.classList.remove('active');(lastFocus?.isConnected?lastFocus:editor().contentDOM)?.focus();};
  bridge.modal.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();closeModal();}
    if(event.key==='Tab'){
      const list=[...bridge.modal.querySelectorAll('input,textarea,select,button,[tabindex="0"]')].filter(node=>!node.disabled&&!node.closest('[hidden]')&&node.getClientRects().length);
      const first=list[0],last=list.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
    }
  });
  bridge.modal.addEventListener('click',event=>{if(event.target===bridge.modal)closeModal();});
  const closeButton=bridge.modal.querySelector('.cm-modal__wrapper-header--close');closeButton.tabIndex=0;closeButton.setAttribute('role','button');closeButton.setAttribute('aria-label','关闭工具窗口');closeButton.addEventListener('keydown',event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();closeModal();}});
  const execute=(type,element)=>{
    if(!allowed.has(type))return;
    if(readOnly&&!['about','preview','fullScreen','download'].includes(type))return;
    activeType=type;
    try {
      if(!['preview','fullScreen','about','download','draft','publish'].includes(type))onAction();const cm=editor();
      if(methods[type])action[methods[type]](cm);
      else if(['bold','italic','delete','code-inline'].includes(type))action._insetAmboText(cm,{bold:'**',italic:'*',delete:'~~','code-inline':'`'}[type]);
      else if(type==='character'||type==='emoji')action._createTableLists(cm,type==='character'?'characters':'emoji',type==='character'?'星星符号':'表情',type==='character'?'字符大全':'符号表情');
      else if(type==='task-no'||type==='task-yes')action.handleTask(cm,type==='task-yes');
      else if(type==='netease-single')action.handleNetease(cm,false);
      else if(type==='draft')Promise.resolve(onSave()).catch(error=>onError(error.message));
      else if(type==='publish')Promise.resolve(onPublish()).catch(error=>onError(error.message));
      else if(type==='clean'){if(confirm('清空当前正文？可以用撤销恢复。'))action.handleClean(cm);}
      else if(type==='download')action.handleDownload(cm);
      else if(type==='fullScreen'){parent.classList.toggle('fullscreen');document.body.classList.toggle('joe-editor-fullscreen',parent.classList.contains('fullscreen'));element?.classList.toggle('active',parent.classList.contains('fullscreen'));cm.requestMeasure();}
      else if(type==='preview')onPreview();
      else if(type==='about')action._openModal({title:'Joe 编辑器',hasFooter:false,innerHtml:'<p>原版 Joe 7.7.1 编辑器工具与样式，作者 Joe。</p><p><a href="https://github.com/HaoOuBa/Joe" target="_blank" rel="noopener noreferrer">原项目</a></p><p>保存、图片上传与实时文章预览已接入当前写作后台。</p>'});
      else if(type==='math')action._openModal({title:'插入公式',innerHtml:'<div class="fitem"><label>公式</label><textarea name="formula">x^2</textarea></div><div class="fitem"><label>形式</label><select name="form"><option value="inline">行内</option><option value="block">公式块</option></select></div>',confirm:()=>{const formula=bridge.modal.querySelector('[name=formula]').value;action._replaceSelection(cm,bridge.modal.querySelector('[name=form]').value==='block'?`\n$$\n${formula}\n$$\n`:`$${formula}$`);cm.focus();}});
      else if(type==='mermaid'){action._replaceSelection(cm,'\n```mermaid\ngraph LR\n A[开始] --> B[完成]\n```\n');cm.focus();}
    }catch(error){onError(error.message);}
  };
  toolbar.addEventListener('mousedown',event=>{if(!event.target.closest('.cm-tools__dropdown, .joe-tool-toggle'))event.preventDefault();});
  for(const tool of tools){
    if(tool.type==='title'&&sourceFormat!=='html'){
      action.handleTitle(editor(),tool);
      const node=toolbar.lastElementChild;node.dataset.joeTool='title';node.setAttribute('role','button');node.tabIndex=readOnly?-1:0;node.setAttribute('aria-label',tool.title);node.setAttribute('aria-haspopup','menu');
      if(readOnly){node.inert=true;node.setAttribute('aria-disabled','true');}
      node.addEventListener('keydown',event=>{if(event.target===node&&['Enter',' '].includes(event.key)){event.preventDefault();node.click();}});
      for(const option of node.querySelectorAll('.cm-tools__dropdown-item')){option.tabIndex=readOnly?-1:0;option.setAttribute('role','menuitem');option.addEventListener('keydown',event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();option.click();}});}
      continue;
    }
    const button=document.createElement('button');button.type='button';button.className='cm-tools-item';button.innerHTML=tool.innerHTML;button.dataset.joeTool=tool.type;button.setAttribute('aria-label',tool.type==='draft'?'保存当前稿件':tool.title);button.title=(tool.type==='draft'?'保存当前稿件':tool.title)+(allowed.has(tool.type)?'':'（文章前台暂不支持此格式）');
    button.disabled=!allowed.has(tool.type)||(readOnly&&!['about','preview','fullScreen','download'].includes(tool.type));
    button.addEventListener('click',()=>execute(tool.type,button));toolbar.append(button);
  }
  for(const [type,label,icon] of [['math','插入公式','math'],['mermaid','Mermaid图表','mermaid']]){const button=document.createElement('button');button.type='button';button.className='cm-tools-item joe-extension';button.dataset.joeTool=type;button.setAttribute('aria-label',label);button.title=label;button.disabled=readOnly||!allowed.has(type);button.innerHTML=`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">${markdownIcons[icon]}</svg>`;button.addEventListener('click',()=>execute(type,button));toolbar.append(button);}
  const mobile = matchMedia('(max-width: 800px)');
  const originalTools = [...toolbar.children];
  const commonTypes = sourceFormat === 'html'
    ? ['undo', 'redo', 'html', 'time', 'preview']
    : ['undo', 'redo', 'bold', 'link', 'image'];
  const commonTools = originalTools.filter(node => commonTypes.includes(node.dataset.joeTool));
  const secondaryTools = originalTools.filter(node => !commonTools.includes(node));
  const extra = document.createElement('div');
  extra.id = 'joe-extra-tools';
  extra.className = 'joe-extra-tools';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'joe-tool-toggle';
  toggle.setAttribute('aria-controls', extra.id);

  function showExtra(expanded) {
    if (!expanded && extra.contains(document.activeElement)) toggle.focus();
    extra.hidden = !expanded;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.textContent = expanded ? '收起工具' : '更多工具';
  }
  function arrangeToolbar() {
    const focused = toolbar.contains(document.activeElement) ? document.activeElement : null;
    if (mobile.matches) {
      extra.replaceChildren(...secondaryTools);
      toolbar.replaceChildren(...commonTools, toggle, extra);
      showExtra(false);
      if (focused) (extra.contains(focused) ? toggle : focused).focus();
    } else {
      toolbar.replaceChildren(...originalTools);
      if (focused) (focused === toggle ? commonTools.find(button => !button.disabled) : focused)?.focus();
    }
  }
  toggle.addEventListener('click', () => showExtra(extra.hidden));
  extra.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      showExtra(false);
    }
  });
  arrangeToolbar();
  mobile.addEventListener('change', arrangeToolbar);
  cleanup.push(() => mobile.removeEventListener('change', arrangeToolbar));
  const resize=document.createElement('div');resize.className='joe-resize';resize.setAttribute('role','separator');resize.setAttribute('aria-label','调整编辑与预览宽度');resize.setAttribute('aria-orientation','vertical');resize.tabIndex=0;split.insertBefore(resize,split.querySelector('iframe'));
  const adjust=(value)=>{const width=Math.max(25,Math.min(75,value));parent.style.setProperty('--joe-preview-width',width+'%');resize.setAttribute('aria-valuenow',String(Math.round(width)));editor().requestMeasure();};
  resize.addEventListener('pointerdown',event=>{if(event.button!==0)return;event.preventDefault();resize.setPointerCapture(event.pointerId);const move=e=>{const box=split.getBoundingClientRect();adjust((box.right-e.clientX)/box.width*100);};const stop=()=>{resize.removeEventListener('pointermove',move);resize.removeEventListener('pointerup',stop);resize.removeEventListener('pointercancel',stop);};resize.addEventListener('pointermove',move);resize.addEventListener('pointerup',stop);resize.addEventListener('pointercancel',stop);});
  resize.addEventListener('keydown',event=>{if(['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();adjust(Number(resize.getAttribute('aria-valuenow')||50)+(event.key==='ArrowLeft'?5:-5));}});adjust(50);
  const escapeFullscreen=event=>{if(event.key==='Escape'&&bridge.modal.classList.contains('active')){event.preventDefault();closeModal();return;}if(event.key==='Escape'&&parent.classList.contains('fullscreen')){parent.classList.remove('fullscreen');document.body.classList.remove('joe-editor-fullscreen');toolbar.querySelector('[data-joe-tool=fullScreen]')?.classList.remove('active');editor().requestMeasure();}};
  document.addEventListener('keydown',escapeFullscreen);cleanup.push(()=>document.removeEventListener('keydown',escapeFullscreen));
  const pasteImage=event=>{if(readOnly)return;const item=[...(event.clipboardData?.items||[])].find(item=>/^image\/(png|jpe?g|webp)$/i.test(item.type));const file=item?.getAsFile();if(!file)return;event.preventDefault();event.stopPropagation();Promise.resolve(onUpload(file)).catch(error=>onError(error.message));};
  const contentDOM=editor().contentDOM;contentDOM.addEventListener('paste',pasteImage,true);cleanup.push(()=>contentDOM.removeEventListener('paste',pasteImage,true));
  const shortcuts=keymap.of([{key:'Mod-b',run:()=>{execute('bold');return true;}},{key:'Mod-i',run:()=>{execute('italic');return true;}},{key:'Mod-k',run:()=>{execute('link');return true;}}]);
  editor().dispatch({effects:StateEffect.appendConfig.of(shortcuts)});
  return { dispose(){cleanup.forEach(fn=>fn());bridge.dispose();toolbar.remove();resize.remove();parent.classList.remove('fullscreen');document.body.classList.remove('joe-editor-fullscreen');} };
}
