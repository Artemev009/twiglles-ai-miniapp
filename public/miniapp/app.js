'use strict';
import { createWorkspaceTransport, WorkspaceError } from './transport.js?v=1';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const tg = window.Telegram?.WebApp;
const isAdmin = member => member?.role==='owner'||member?.role==='admin';
const statuses = ['Идея','Запланировано','В работе','Готово','Опубликовано'];
const checkLabels = { script:'Подготовить сценарий', shoot:'Снять материал', design:'Сделать монтаж', approval:'Согласовать', publish:'Опубликовать' };
let state = { member:null, members:[], entries:[] }, currentId=null, view='home', mode='week', offset=0, selectedDate=null, editingReference=null, busy=false, loadPromise=null, mutationEpoch=0;
const baselines=new WeakMap();
const pendingIds=new Map();
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function safeUrl(value) { try { const u=new URL(value); return ['https:','http:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } }
function hostname(value) { try { return new URL(value).hostname; } catch { return 'Ссылка'; } }
function plural(n,one,few,many){return n%100>=11&&n%100<=14?many:n%10===1?one:n%10>=2&&n%10<=4?few:many;}
function key(date) { return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`; }
function dateLabel(date, options={day:'numeric',month:'long'}) { return new Date(`${date}T12:00:00`).toLocaleDateString('ru-RU',options); }
function entries(kind) { return state.entries.filter(e=>e.kind===kind).map(e=>({...e.body,id:e.id,authorId:e.created_by,createdAt:e.created_at})); }
function current() { return entries('content').find(e=>e.id===currentId); }
function toast(message) { $('#toast').textContent=message; $('#toast').classList.add('show'); clearTimeout(toast.timer); toast.timer=setTimeout(()=>$('#toast').classList.remove('show'),3500); }
const request=createWorkspaceTransport({auth:()=>tg?.initData});
function setConnection(message,reopen=false) {
  const panel=$('#connectionStatus');panel.replaceChildren(document.createTextNode(message));panel.hidden=!message;
  if(message&&tg?.initData){const button=document.createElement('button');button.type='button';button.className='text-action';button.textContent=reopen?'Открыть заново':'Повторить';button.onclick=()=>reopen?tg.openTelegramLink('https://t.me/twiglles_ai_editor_bot?startapp'):refresh(true);panel.appendChild(button);}
}
function handleAccess(error){
  if(![401,403].includes(error.status))return;
  for(const form of $$('form'))saveDraft(form);
  $$('dialog[open]').forEach(dialog=>dialog.close());state={member:null,members:[],entries:[]};currentId=null;
  $('#detailForm').reset();$('#commentForm').reset();showView('home',true);renderAll();
  setConnection(error.status===401?'Сессия Telegram истекла. Откройте Mini App заново.':error.data?.access==='blocked'?'Администратор закрыл доступ к пространству.':'Доступ временно недоступен. Повторите вход через Telegram.',error.status===401);
}
function refresh(initial=false) {
  if(loadPromise)return loadPromise;
  const epoch=mutationEpoch;
  loadPromise=(async()=>{
    try {const next=await request();if(!Array.isArray(next.entries)||!Array.isArray(next.members)||!next.member)throw new WorkspaceError('Некорректный ответ сервера',502);if(epoch!==mutationEpoch)return false;if(JSON.stringify(next)!==JSON.stringify(state)){state=next;renderAll();}setConnection('');return true;}
    catch(error){if([401,403].includes(error.status))handleAccess(error);else setConnection(initial?'Не удалось загрузить данные. Повторим автоматически.':'Нет связи с сервером. Показаны последние загруженные данные.');return false;}
    finally{loadPromise=null;if(epoch!==mutationEpoch&&tg?.initData)void refresh();}
  })();return loadPromise;
}
function retryKey(){return `twiglles-retries:${state.member?.id||'guest'}`;}
function pendingRequest(fingerprint){if(pendingIds.has(fingerprint))return pendingIds.get(fingerprint);let pending={};try{const stored=JSON.parse(localStorage.getItem(retryKey())||'{}');if(stored&&typeof stored==='object'&&!Array.isArray(stored))pending=stored;}catch{}const requestId=typeof pending[fingerprint]==='string'?pending[fingerprint]:globalThis.crypto?.randomUUID?.()||`${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;pending[fingerprint]=requestId;pendingIds.set(fingerprint,requestId);try{localStorage.setItem(retryKey(),JSON.stringify(pending));}catch{}return requestId;}
async function mutation(action,body,extra={}) {
  if(!state.member)throw new Error('Дождитесь загрузки рабочего пространства или откройте его заново.');
  const fingerprint=JSON.stringify([action,body,extra]),requestId=pendingRequest(fingerprint);
  let receipt;
  try {receipt=await request('POST',{action,body,...extra,requestId});}
  catch(error){handleAccess(error);throw error;}
  mutationEpoch++;
  pendingIds.delete(fingerprint);
  try{const pending=JSON.parse(localStorage.getItem(retryKey())||'{}');delete pending[fingerprint];localStorage.setItem(retryKey(),JSON.stringify(pending));}catch{}
  if(receipt.entry){const entry=receipt.entry;state.entries=state.entries.filter(e=>e.id!==entry.id);if(!entry.body.deleted)state.entries.unshift(entry);renderAll();}
  if(action==='approve'||action==='revoke')await refresh();else void refresh();
  return receipt;
}
async function submit(form,work) {
  if(busy)return;busy=true;saveDraft(form);
  const button=form.querySelector('button.submit-button,button[type="submit"],button:not([type])'),label=button?.textContent;
  if(button){button.disabled=true;button.textContent='Сохраняем…';}
  try{await work();markClean(form);}
  catch(error){if(error.status===409){await refresh();showConflict(form);}toast(error.message);}
  finally{busy=false;if(button){button.disabled=false;button.textContent=label;}updateClosingConfirmation();}
}
function showView(name,force=false) {
  if(!force&&view==='detail'&&name!=='detail'&&!leaveDetail())return;
  view=name;$$('.view').forEach(el=>el.classList.toggle('active',el.id===`view-${name}`));$$('.nav-item[data-go]').forEach(el=>el.classList.toggle('active',el.dataset.go===(name==='detail'?'plan':name)));$('#welcome').hidden=name!=='home';$('#welcome').style.display=name==='home'?'block':'none';window.scrollTo(0,0);if(tg?.BackButton)name==='home'?tg.BackButton.hide():tg.BackButton.show();updateClosingConfirmation();
}
function openDialog(id) {if(!state.member&&id!=='#quickMenu'){toast('Дождитесь загрузки данных или проверьте доступ.');return;}$('#quickMenu').close();if(id==='#ideaDialog'){const form=$('#ideaForm');form.reset();prepareDraft(form,'idea:new');}$(id).showModal();updateClosingConfirmation();}
function formFields(form){return [...form.elements].filter(el=>el.matches('input,select,textarea')&&!['submit','button'].includes(el.type));}
function snapshot(form){return formFields(form).map(el=>({key:el.name||el.id,value:el.value,checked:el.checked||false,type:el.type}));}
function applySnapshot(form,fields){for(const saved of fields){const el=formFields(form).find(el=>(el.name||el.id)===saved.key&&(!['checkbox','radio'].includes(el.type)||el.value===saved.value));if(!el)continue;if(['checkbox','radio'].includes(el.type))el.checked=Boolean(saved.checked);else el.value=saved.value;}}
function dirty(form){return baselines.has(form)&&JSON.stringify(snapshot(form))!==baselines.get(form);}
function draftKey(form){return form.dataset.draftScope?`twiglles-draft:${state.member?.id||'guest'}:${form.dataset.draftScope}`:null;}
function saveDraft(form){const id=draftKey(form);if(!id||!dirty(form))return true;try{localStorage.setItem(id,JSON.stringify({fields:snapshot(form),revision:form.dataset.revision}));return true;}catch{return false;}}
function markClean(form){baselines.set(form,JSON.stringify(snapshot(form)));const id=draftKey(form);if(id)try{localStorage.removeItem(id);}catch{}form.querySelectorAll('.draft-notice,.conflict-notice').forEach(el=>el.remove());updateClosingConfirmation();}
function prepareDraft(form,scope,restore=true){
  form.dataset.draftScope=scope;baselines.set(form,JSON.stringify(snapshot(form)));form.querySelectorAll('.draft-notice,.conflict-notice').forEach(el=>el.remove());
  if(restore)try{const saved=JSON.parse(localStorage.getItem(draftKey(form))||'null');if(saved&&Array.isArray(saved.fields)){applySnapshot(form,saved.fields);if(saved.revision!==undefined)form.dataset.revision=saved.revision;const notice=document.createElement('div');notice.className='draft-notice';notice.textContent='Восстановлен черновик. Изменения ещё не отправлены команде. ';const discard=document.createElement('button');discard.type='button';discard.className='text-action';discard.textContent='Сбросить черновик';discard.onclick=()=>{if(confirm('Сбросить несохранённый черновик?')){applySnapshot(form,JSON.parse(baselines.get(form)));if(form.id==='detailForm')form.dataset.revision=String(current()?.revision||0);if(form.id==='referenceForm')form.dataset.revision=String(entries('reference').find(e=>e.id===editingReference)?.revision||0);markClean(form);}};notice.appendChild(discard);form.prepend(notice);}}catch{}
  updateClosingConfirmation();
}
function activeForms(){return [...$$('dialog[open] form'),...(view==='detail'?[$('#detailForm'),$('#commentForm')]:[])];}
function updateClosingConfirmation(){try{if(activeForms().some(dirty))tg?.enableClosingConfirmation?.();else tg?.disableClosingConfirmation?.();}catch{}}
function leaveDetail(){const forms=[$('#detailForm'),$('#commentForm')];if(!forms.some(dirty))return true;const stored=forms.map(saveDraft).every(Boolean);return confirm(stored?'Изменения ещё не сохранены для команды. Черновик останется на этом устройстве. Выйти?':'Изменения не сохранены. Не удалось сохранить черновик на устройстве. Выйти без сохранения?');}
function closeDialog(dialog){if(busy){toast('Дождитесь завершения сохранения.');return;}const form=dialog.querySelector('form');if(form&&dirty(form)){const stored=saveDraft(form);if(!confirm(stored?'Закрыть форму? Несохранённый черновик останется на этом устройстве.':'Закрыть форму без сохранения? Черновик не удалось сохранить.'))return;}dialog.close();updateClosingConfirmation();}
function showConflict(form){
  if(form.querySelector('.conflict-notice'))return;
  const notice=document.createElement('div');notice.className='conflict-notice';notice.setAttribute('role','alert');notice.textContent=saveDraft(form)?'Другой участник обновил материал. Ваш текст сохранён в черновике. ':'Другой участник обновил материал. Скопируйте свой текст перед загрузкой новой версии: черновик на устройстве недоступен. ';const button=document.createElement('button');button.type='button';button.className='text-action';button.textContent='Загрузить актуальную версию';button.onclick=()=>{if(!confirm('Загрузить актуальную версию вместо вашего несохранённого черновика?'))return;const id=draftKey(form);if(id)try{localStorage.removeItem(id);}catch{}if(form.id==='detailForm')openContent(currentId,{restore:false,force:true});else{const ref=entries('reference').find(e=>e.id===editingReference);if(ref)openReference(ref,{restore:false});else toast('Референс уже убран из библиотеки.');}};notice.appendChild(button);form.prepend(notice);notice.scrollIntoView({block:'center',behavior:'smooth'});
}
function statusClass(s){return ['Готово','Готово к публикации','Опубликовано'].includes(s)?'status-ready':s==='В работе'?'status-review':'status-editing';}
function contentCard(item) { return `<article class="plan-card" tabindex="0" role="button" data-content="${item.id}" aria-label="${esc(item.title)}"><div class="plan-card-top"><span class="tag tag-purple">${esc(item.format)}</span><span class="status ${statusClass(item.status)}">${esc(item.status)}</span></div><h3>${esc(item.title)}</h3><div class="plan-footer"><span class="person-dot">${esc(item.assignee?.slice(0,1)||'У')}</span>${esc(item.assignee||'Не назначен')}<span class="muted"> · ${esc(dateLabel(item.date))}</span></div></article>`; }
function renderHome() {
  const recent=state.entries.filter(e=>['content','reference','idea'].includes(e.kind)).slice(0,3);
  $('#activityList').innerHTML=recent.map(e=>`<button class="activity-row" ${e.kind==='content'?`data-content="${e.id}"`:`data-go="${e.kind==='idea'?'ideas':'references'}"`}><span class="activity-thumb">${e.kind==='reference'?'↗':'✦'}</span><span><b>${esc(e.body.title||hostname(e.body.url))}</b><small>${esc(e.body.updatedBy||e.body.addedBy||e.body.owner||'Команда')} · ${e.kind==='reference'?'добавлено в библиотеку':'добавлено в план'}</small></span></button>`).join('')||'<p class="empty-note">Сохраните первую ссылку или создайте публикацию.</p>';
  let summary=$('#weekSummary');if(!summary){summary=document.createElement('p');summary.id='weekSummary';summary.className='week-summary';$('.menu-list').after(summary);}
  const start=new Date();start.setDate(start.getDate()-(start.getDay()+6)%7);const end=new Date(start);end.setDate(end.getDate()+6);const week=entries('content').filter(e=>e.date>=key(start)&&e.date<=key(end));
  summary.textContent=`На этой неделе: ${week.length} ${plural(week.length,'публикация','публикации','публикаций')} · ${week.filter(e=>['Готово','Опубликовано','Готово к публикации'].includes(e.status)).length} готово`;
}
function renderIdeas() {
  const all=entries('idea');$('#allCount').textContent=all.length;const filter=$('#view-ideas .filter-chip.selected')?.textContent.trim().split(' ')[0]||'Все';
  const list=all.filter(e=>filter==='Все'||(filter==='Новые'&&e.status==='На разбор')||(filter==='Новости'&&e.type==='Новость')||(filter==='Практика'&&e.type==='Практика'));
  $('#ideaList').innerHTML=list.map(e=>`<article class="idea-card"><span class="tag tag-purple">${esc(e.type)}</span><h3>${esc(e.title)}</h3><p>${esc(e.detail||'')}</p><div class="idea-footer"><span>${esc(e.owner||'Команда')}</span><button class="text-action" data-promote="${e.id}">Добавить в план</button></div></article>`).join('')||'<p class="empty-note">Здесь пока нет идей.</p>';
}
function renderReferences() {
  const q=$('#referenceSearch').value.toLowerCase().trim(), category=$('.reference-filters .selected')?.textContent||'Все';
  const list=entries('reference').filter(e=>(category==='Все'||(e.category||e.type)===(category))&&`${e.title} ${e.description||''} ${e.url} ${e.category||''}`.toLowerCase().includes(q));
  const grid=$('.reference-grid');grid.innerHTML=list.map(e=>`<article class="reference-card"><a class="reference-open" href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener noreferrer" aria-label="Открыть оригинальную ссылку"><div class="ref-art art-violet"><span class="big-type">${esc(hostname(e.url).replace('www.',''))}</span><i>↗</i></div></a><div class="ref-body"><span class="tag tag-purple">${esc(e.category||e.type||'Ссылка')}</span><h3>${esc(e.title||hostname(e.url))}</h3><p>${esc(e.description||'')}</p><small>${esc(e.addedBy||state.members.find(m=>m.id===e.authorId)?.name||'Команда')} · ${esc(e.createdAt?dateLabel(e.createdAt.slice(0,10)):'')}</small><div class="ref-actions"><button class="text-action" data-edit-ref="${e.id}">Изменить</button><button class="text-action" data-ref-content="${e.id}">В план</button>${isAdmin(state.member)||e.authorId===state.member?.id?`<button class="text-action" data-delete-ref="${e.id}">Убрать</button>`:''}</div></div></article>`).join('')||`<p class="empty-note">${q?'Ничего не найдено.':'Добавьте ссылку — она станет доступна всей команде.'}</p>`;
}
function renderPlan() {
  const today=new Date(),start=new Date(today.getFullYear(),today.getMonth(),today.getDate());
  if(mode==='month')start.setMonth(start.getMonth()+offset,1);else start.setDate(start.getDate()-(start.getDay()+6)%7+offset*7);
  const end=new Date(start);if(mode==='month')end.setMonth(end.getMonth()+1,0);else end.setDate(end.getDate()+6);
  const section=$('#view-plan'),grid=$('.week-grid');grid.classList.toggle('month-grid',mode==='month');grid.hidden=mode==='list';$('.month-switch').hidden=mode==='list';
  $('.month-switch b').textContent=mode==='month'?start.toLocaleDateString('ru-RU',{month:'long',year:'numeric'}):`${dateLabel(key(start))} — ${dateLabel(key(end))}`;
  let days='';if(mode==='month')days=Array.from({length:(start.getDay()+6)%7},()=>'<span></span>').join('');
  for(let d=new Date(start);d<=end;d.setDate(d.getDate()+1)){const k=key(d),has=entries('content').some(e=>e.date===k);days+=`<button data-date="${k}" class="${k===(selectedDate||key(today))?'today':''}" aria-label="${esc(dateLabel(k))}"><b>${esc(d.toLocaleDateString('ru-RU',{weekday:'short'}))}</b><small>${d.getDate()}</small>${has?'<i class="calendar-dot"></i>':''}</button>`;}
  grid.innerHTML=days;$$('#view-plan .plan-card,#view-plan .day-label,#view-plan .empty-day').forEach(e=>e.remove());
  const list=entries('content').filter(e=>(mode==='list'||(e.date>=key(start)&&e.date<=key(end)))&&(!selectedDate||mode==='list'||e.date===selectedDate)).sort((a,b)=>a.date.localeCompare(b.date));
  if(!list.length)section.insertAdjacentHTML('beforeend','<div class="empty-day"><b>Публикаций пока нет</b><small>Нажмите +, чтобы добавить контент</small></div>');
  let last='';for(const item of list){if(last!==item.date){section.insertAdjacentHTML('beforeend',`<div class="day-label">${esc(dateLabel(item.date,{weekday:'short',day:'numeric',month:'long'}))}</div>`);last=item.date;}section.insertAdjacentHTML('beforeend',contentCard(item));}
}
function focusPublicationDate(date){const monday=value=>{const d=new Date(value);d.setHours(12,0,0,0);d.setDate(d.getDate()-(d.getDay()+6)%7);return d;};mode='week';offset=Math.round((monday(`${date}T12:00:00`)-monday(new Date()))/604800000);selectedDate=date;$$('[data-plan-mode]').forEach(button=>button.classList.toggle('selected',button.dataset.planMode==='week'));renderPlan();}
function renderTeam(){
  $('#teamList').innerHTML=state.members.map(m=>`<article class="team-member"><span class="team-avatar">${esc(m.name.slice(0,1))}</span><span><b>${esc(m.name)}</b><small>${isAdmin(m)?'Администратор':m.status==='approved'?'Участник':m.status==='blocked'?'Доступ закрыт':'Участник'}</small></span><span class="member-count">${entries('content').filter(e=>e.assignee===m.name).length} публикаций</span>${isAdmin(state.member)&&!isAdmin(m)?`<button class="text-action" data-member="${esc(m.id)}" data-action="${m.status==='approved'?'revoke':'approve'}">${m.status==='approved'?'Закрыть доступ':'Открыть доступ'}</button>`:''}</article>`).join('')||'<p class="empty-note">Участники появятся после входа в Telegram.</p>';
  let invite=$('#teamInvite');if(!invite){invite=document.createElement('a');invite.id='teamInvite';invite.className='primary-button team-invite';invite.textContent='Поделиться ссылкой';invite.href='https://t.me/share/url?url='+encodeURIComponent('https://t.me/twiglles_ai_editor_bot?startapp');$('#teamList').after(invite);}
}
function renderComments(){ $('#commentList').innerHTML=entries('comment').filter(c=>c.contentId===currentId).reverse().map(c=>`<div class="comment"><span class="person-dot violet">${esc(c.name?.slice(0,1)||'У')}</span><p><b>${esc(c.name||'Участник')}</b><small>${esc(c.text)}</small></p></div>`).join('')||'<p class="empty-note">Обсудите идею с командой.</p>'; }
function renderAll(){renderHome();renderIdeas();renderReferences();renderPlan();renderTeam();if(view==='detail'){renderComments();const item=current(),form=$('#detailForm');if(!busy&&item&&Number(form.dataset.revision)!==(item.revision||0)){if(dirty(form)||dirty($('#commentForm')))showConflict(form);else openContent(currentId,{restore:false,force:true});}}}
function memberOptions(select,value){select.innerHTML=state.members.filter(m=>m.status==='approved').map(m=>`<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('');if(value&&![...select.options].some(o=>o.value===value))select.add(new Option(value,value));select.value=value||state.member?.name||'';}
function referenceChoices(target,selected=[]){target.innerHTML=entries('reference').map(r=>`<label class="check-row"><input type="checkbox" name="referenceIds" value="${r.id}" ${selected.includes(r.id)?'checked':''}><span>${esc(r.title||hostname(r.url))}</span></label>`).join('')||'<p class="empty-note">Добавьте ссылку в библиотеку.</p>';}
function openContentForm(from,ref){if(!state.member){toast('Дождитесь загрузки рабочего пространства.');return;}const form=$('#contentForm');form.reset();form.elements.title.value=from?.title||ref?.title||'';form.elements.description.value=from?.detail||ref?.description||'';form.elements.date.value=selectedDate||key(new Date());memberOptions(form.elements.assignee);referenceChoices($('#contentReferences'),ref?[ref.id]:[]);form.dataset.ideaId=from?.id||'';prepareDraft(form,`content:${from?'idea-'+from.id:ref?'ref-'+ref.id:'new'}`);openDialog('#contentDialog');}
function openContent(id,{restore=true,force=false}={}){const item=entries('content').find(e=>e.id===Number(id));if(!item){toast('Публикация больше недоступна.');return;}if(!force&&view==='detail'&&!leaveDetail())return;currentId=item.id;$('#detailTitle').textContent=item.title;$('#detailType').textContent=item.format;const form=$('#detailForm');for(const field of ['title','description','format','status','date','copy'])form.elements[field].value=item[field]||'';form.dataset.revision=String(item.revision||0);memberOptions(form.elements.assignee,item.assignee);$('#detailChecks').innerHTML=Object.entries(checkLabels).map(([id,label])=>`<label class="check-row"><input type="checkbox" name="check-${id}" ${item.checks?.[id]?'checked':''}><span>${label}</span></label>`).join('');referenceChoices($('#detailReferences'),item.referenceIds||[]);$('#detailUpdated').textContent=item.updatedBy?`Последнее изменение: ${item.updatedBy}`:'';prepareDraft(form,`detail:${item.id}`,restore);$('#commentForm').reset();prepareDraft($('#commentForm'),`comment:${item.id}`,restore);renderComments();showView('detail',true);}
function openReference(ref,{restore=true}={}){if(!state.member){toast('Дождитесь загрузки рабочего пространства.');return;}editingReference=ref?.id||null;const f=$('#referenceForm');f.reset();f.dataset.revision=String(ref?.revision||0);$('#referenceDialog h2').textContent=ref?'Редактировать референс':'Добавить референс';$('#referenceUrl').value=ref?.url||'';$('#referenceTitle').value=ref?.title||'';$('#referenceDescription').value=ref?.description||'';$('#referenceType').value=ref?.category||'Видео';prepareDraft(f,`reference:${editingReference||'new'}`,restore);openDialog('#referenceDialog');}
document.addEventListener('click',async event=>{
  const b=event.target.closest('button,a,[data-content]');if(!b)return;
  if(b.dataset.go){event.preventDefault();showView(b.dataset.go);}
  if(b.classList.contains('brand')){event.preventDefault();showView('home');return;}
  if(b.dataset.closeDialog)closeDialog($('#'+b.dataset.closeDialog));
  if(b.dataset.content)openContent(b.dataset.content);
  if(b.id==='archiveContent'&&currentId&&confirm('Убрать публикацию из плана?')){try{await mutation('updateContent',{deleted:true},{entryId:currentId,expectedRevision:Number($('#detailForm').dataset.revision)||0});markClean($('#detailForm'));markClean($('#commentForm'));currentId=null;showView('plan',true);toast('Публикация убрана из плана');}catch(e){if(e.status===409){await refresh();showConflict($('#detailForm'));}toast(e.message);}}
  if(b.dataset.promote)openContentForm(entries('idea').find(e=>e.id===Number(b.dataset.promote)));
  if(b.dataset.refContent)openContentForm(null,entries('reference').find(e=>e.id===Number(b.dataset.refContent)));
  if(b.dataset.editRef)openReference(entries('reference').find(e=>e.id===Number(b.dataset.editRef)));
  if(b.dataset.deleteRef&&confirm('Убрать референс из библиотеки?')){try{const ref=entries('reference').find(e=>e.id===Number(b.dataset.deleteRef));await mutation('deleteReference',{}, {entryId:Number(b.dataset.deleteRef),expectedRevision:ref?.revision||0});toast('Референс убран');}catch(e){if(e.status===409)await refresh();toast(e.message);}}
  if(b.dataset.member){try{await mutation(b.dataset.action,{}, {id:b.dataset.member});toast('Доступ обновлён');}catch(e){toast(e.message);}}
  if(b.dataset.planMode){mode=b.dataset.planMode;offset=0;selectedDate=null;$$('[data-plan-mode]').forEach(e=>e.classList.toggle('selected',e===b));renderPlan();}
  if(b.dataset.date){selectedDate=selectedDate===b.dataset.date?null:b.dataset.date;renderPlan();}
  if(b.closest('.month-switch')){offset+=b.getAttribute('aria-label')?.includes('Предыдущая')?-1:1;selectedDate=null;renderPlan();}
  if(b.closest('.reference-filters')){ $$('.reference-filters button').forEach(e=>e.classList.toggle('selected',e===b));renderReferences();}
  if(b.closest('#view-ideas .filter-row')){$$('#view-ideas .filter-chip').forEach(e=>e.classList.toggle('selected',e===b));renderIdeas();}
  if(b.dataset.quick){$('#quickMenu').close();if(b.dataset.quick==='reference')openReference();else if(b.dataset.quick==='idea')openDialog('#ideaDialog');else openContentForm();}
  if(b.tagName==='A'&&b.href.startsWith('http')&&tg?.initData){event.preventDefault();try{if(new URL(b.href).hostname==='t.me')tg.openTelegramLink(b.href);else tg.openLink(b.href);}catch{toast('Не удалось открыть ссылку. Попробуйте ещё раз.');}}
});
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.matches('[data-content]'))openContent(e.target.dataset.content);});
$('#quickAdd').onclick=()=>openDialog('#quickMenu');$('#planAdd').onclick=()=>openContentForm();$('#addIdea').onclick=()=>openDialog('#ideaDialog');
for(const id of ['#addReference','#addReferenceHero'])$(id).onclick=()=>openReference();
$('#referenceSearch').oninput=renderReferences;
$('#referenceForm').onsubmit=e=>{e.preventDefault();const f=e.currentTarget;submit(f,async()=>{const url=safeUrl($('#referenceUrl').value.trim());if(!url)throw new Error('Введите корректную ссылку http или https');const body={url,title:$('#referenceTitle').value.trim(),description:$('#referenceDescription').value.trim(),category:$('#referenceType').value};await mutation(editingReference?'updateReference':'addReference',body,editingReference?{entryId:editingReference,expectedRevision:Number(f.dataset.revision)||0}:{});$('#referenceDialog').close();showView('references');toast('Референс сохранён для команды');});};
$('#ideaForm').onsubmit=e=>{e.preventDefault();const f=e.currentTarget;submit(f,async()=>{const source=$('#ideaSource').value.trim();if(source&&!safeUrl(source))throw new Error('Проверьте ссылку');await mutation('addIdea',{title:$('#ideaTitle').value.trim(),type:$('#ideaType').value,source,detail:'',status:'На разбор'});$('#ideaDialog').close();f.reset();showView('ideas');toast('Идея сохранена');});};
$('#contentForm').onsubmit=e=>{e.preventDefault();const f=e.currentTarget;submit(f,async()=>{const data=Object.fromEntries(new FormData(f));const body={title:data.title.trim(),description:data.description.trim(),format:data.format,date:data.date,assignee:data.assignee,type:'Идея',status:'Идея',copy:'',source:'',checks:{},referenceIds:[...f.querySelectorAll('[name="referenceIds"]:checked')].map(e=>Number(e.value)),sourceIdeaId:Number(f.dataset.ideaId)||null};await mutation('addContent',body);$('#contentDialog').close();focusPublicationDate(body.date);showView('plan');toast('Публикация добавлена');});};
$('#detailForm').onsubmit=e=>{e.preventDefault();const f=e.currentTarget;submit(f,async()=>{const data=Object.fromEntries(new FormData(f)),body={title:data.title.trim(),description:data.description.trim(),format:data.format,date:data.date,assignee:data.assignee,status:data.status,copy:data.copy,checks:Object.fromEntries(Object.keys(checkLabels).map(k=>[k,f.elements['check-'+k].checked])),referenceIds:[...f.querySelectorAll('[name="referenceIds"]:checked')].map(e=>Number(e.value))};const receipt=await mutation('updateContent',body,{entryId:currentId,expectedRevision:Number(f.dataset.revision)||0});f.dataset.revision=String(receipt.entry.body.revision);$('#detailTitle').textContent=body.title;focusPublicationDate(body.date);toast('Изменения сохранены');});};
$('#commentForm').onsubmit=e=>{e.preventDefault();const f=e.currentTarget;submit(f,async()=>{if(!currentId)throw new Error('Выберите публикацию');await mutation('addComment',{contentId:currentId,text:$('#commentInput').value.trim()});$('#commentInput').value='';renderComments();toast('Комментарий добавлен');});};
for(const dialog of $$('dialog')){dialog.addEventListener('cancel',e=>{e.preventDefault();closeDialog(dialog);});dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeDialog(dialog);}});}
function back(){const opened=$$('dialog[open]').at(-1);if(opened)closeDialog(opened);else showView(view==='detail'?'plan':'home');}
for(const form of $$('form'))for(const event of ['input','change'])form.addEventListener(event,()=>{saveDraft(form);updateClosingConfirmation();});
window.addEventListener('beforeunload',event=>{const forms=activeForms();forms.forEach(saveDraft);if(forms.some(dirty)){event.preventDefault();event.returnValue='';}});
if(tg){tg.ready();tg.expand();try{tg.setHeaderColor('#090910');tg.setBackgroundColor('#090910');if(tg.isVersionAtLeast('7.10'))tg.setBottomBarColor('#090910');}catch{}tg.BackButton?.onClick(back);const safe=()=>{document.documentElement.style.setProperty('--tg-safe-bottom',`${Math.max(tg.safeAreaInset?.bottom||0,tg.contentSafeAreaInset?.bottom||0)}px`);};tg.onEvent('safeAreaChanged',safe);tg.onEvent('contentSafeAreaChanged',safe);safe();}
if(window.visualViewport){const keyboard=()=>document.body.classList.toggle('keyboard-open',innerHeight-window.visualViewport.height>130);window.visualViewport.addEventListener('resize',keyboard);}
showView('home');renderAll();
if(tg?.initData){refresh(true);setInterval(()=>{if(!document.hidden&&!busy)refresh();},15000);document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!busy)refresh();});window.addEventListener('online',()=>refresh());}
else{setConnection('Откройте рабочее пространство через Telegram');const a=document.createElement('a');a.className='telegram-launch';a.href='https://t.me/twiglles_ai_editor_bot?startapp';a.textContent='Открыть в Telegram';$('#connectionStatus').appendChild(a);}

const icons={"home":"<path d=\"m3 10 9-7 9 7v11h-6v-8H9v8H3z\"/>","plan":"<rect x=\"3\" y=\"5\" width=\"18\" height=\"16\" rx=\"3\"/><path d=\"M7 3v5m10-5v5M3 11h18m-13 4h1m6 0h1m-8 3h1m6 0h1\"/>","references":"<path d=\"m12 3 10 6-10 6L2 9zM2 14l10 6 10-6M2 18l10 6 10-6\"/>","team":"<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.87\"/><circle cx=\"9\" cy=\"7\" r=\"4\"/><path d=\"M16 3a4 4 0 0 1 0 8\"/>","link":"<path d=\"M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2m3 6a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2\"/>"};
function icon(name){return `<svg viewBox="0 0 24 26" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||""}</svg>`;}
for(const name of ["home","plan","references","team"])document.querySelectorAll(`.nav-item[data-go="${name}"]>span,.menu-card[data-go="${name}"]>.menu-icon`).forEach(el=>el.innerHTML=icon(name));
document.querySelector(".hero-link-icon").innerHTML=icon("link");
