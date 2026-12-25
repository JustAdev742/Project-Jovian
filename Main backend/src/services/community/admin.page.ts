/**
 * The page the community is run from: votes, events, announcements, and which modes are on offer.
 *
 * Same look as the fleet doctor (doctor.dashboard.ts). The server sends an empty page and one block of
 * state; the script below draws it and redraws it after every change. Everything shown goes through
 * textContent, never innerHTML, because titles and player names are other people's text.
 *
 * It does not poll. An admin tab left open would otherwise keep the server awake for nobody; the page
 * refreshes when it is looked at again and after each change.
 */
import { page, renderLockedPage } from '../doctor/doctor.dashboard';

const CSS = `
header .meta form,header .meta button{line-height:inherit;vertical-align:baseline}
header .meta button.link{padding-top:0;padding-bottom:0;min-height:0}
.head{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between;margin:44px 0 14px}
.head h2{margin:0}
.items{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
.items>li{padding:16px 0;border-bottom:1px solid var(--line)}
.items h3{margin:0;font-size:17px;overflow-wrap:anywhere}
.row{display:flex;flex-wrap:wrap;gap:4px 14px;align-items:baseline}
.facts{color:var(--dim);font-size:14px;margin:4px 0 0}
.items p.body{color:var(--body);font-size:15px;margin:6px 0 0;white-space:pre-line}
.warn{color:#FBBF24}
.state-wait{color:#FBBF24;font-weight:600}
.state-wait::before{content:"■";font-size:11px;margin-right:6px}
.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
button.btn{font:inherit;font-size:15px;color:var(--fg);background:var(--raised);border:1px solid var(--control);border-radius:6px;padding:7px 14px;min-height:40px;cursor:pointer}
button.btn:hover{border-color:#94A3B8;background:var(--muted)}
button.btn.main{background:var(--focus);border-color:var(--focus);color:var(--bg);font-weight:600}
button.btn.main:hover{background:var(--focus-hover);border-color:var(--focus-hover)}
button.btn.risky{color:#FCA5A5}
button.btn[aria-busy=true],button.btn:disabled{opacity:.6;cursor:progress}
.tally{display:grid;grid-template-columns:minmax(0,max-content) minmax(60px,320px) max-content;gap:6px 14px;align-items:center;margin:10px 0 0;font-size:15px}
.tally>span{min-width:0;overflow-wrap:anywhere}
.tally .bar{height:10px;border-radius:0 4px 4px 0;background:var(--muted)}
.tally .bar i{display:block;height:100%;border-radius:inherit;background:var(--focus)}
.tally .n{font-variant-numeric:tabular-nums;color:var(--dim)}
.chips{display:flex;flex-wrap:wrap;gap:8px;list-style:none;margin:0;padding:0}
.chips li{border:1px solid var(--line);border-radius:6px;padding:6px 12px;font-size:15px;display:flex;flex-wrap:wrap;align-items:center;overflow-wrap:anywhere;min-width:0}
.chips small{color:var(--dim);font-size:14px;margin-left:6px}
.switch{display:flex;gap:12px;align-items:flex-start;padding:12px 0;max-width:78ch}
.switch input,.checks input,.kinds input{width:18px;height:18px;margin:3px 0 0;accent-color:var(--focus);flex:none}
.switch strong{display:block;font-weight:600}
dialog{color:var(--fg);background:var(--bg);border:1px solid var(--control);border-radius:10px;padding:0;width:min(680px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overscroll-behavior:contain}
dialog::backdrop{background:rgba(2,6,23,.72)}
dialog form{padding:22px 24px 0}
dialog h2{margin:0 0 16px}
.f{margin:0 0 16px;border:0;padding:0;min-width:0}
.f>label,.f>legend{display:block;font-size:15px;font-weight:600;margin:0 0 4px;padding:0}
.f .hint{font-size:14px;color:var(--dim);margin:4px 0 0}
.f input[type=text],.f input[type=number],.f input[type=datetime-local],.f input[type=search],.f select,.f textarea{font:inherit;width:100%;color:var(--fg);background:var(--raised);border:1px solid var(--control);border-radius:6px;padding:8px 10px;min-height:42px;color-scheme:dark}
.f textarea{min-height:88px;resize:vertical}
.f input:hover,.f select:hover,.f textarea:hover{border-color:#94A3B8}
.f select option,.f select optgroup{background:var(--raised);color:var(--fg)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:0 16px}
.checks{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:2px 14px}
.checks.scroll{max-height:220px;overflow:auto;border:1px solid var(--line);border-radius:6px;padding:8px 12px;margin-top:8px}
.checks small{display:block;font-size:14px}
.checks label,.kinds label{display:flex;gap:9px;align-items:flex-start;padding:5px 0;font-size:15px}
.kinds{display:flex;flex-wrap:wrap;gap:4px 22px}
.choice{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;margin:0 0 8px}
.foot{position:sticky;bottom:0;display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;background:var(--bg);border-top:1px solid var(--line);margin:0 -24px;padding:14px 24px}
.foot .left{margin-right:auto}
.alert:empty{display:none}
.alert{margin:0 0 14px;overflow-wrap:anywhere}
.table-wrap{position:relative}
#toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);max-width:calc(100vw - 32px);background:var(--muted);border:1px solid var(--control);border-radius:8px;padding:10px 16px;font-size:15px}
#toast:empty{display:none}
summary{cursor:pointer;color:var(--focus);padding:6px 0}
@media (max-width:560px){.two{grid-template-columns:1fr}.tally{grid-template-columns:minmax(0,1fr) max-content;grid-auto-flow:row dense}.tally .bar{grid-column:1/-1}.tally .n{grid-column:2}}
`;

const BODY = `<header>
  <div class="meta"><span>Nova community</span><span id="zone"></span><a href="/nova/api/doctor/dashboard">Fleet doctor</a><a href="/nova/api/dashboard">Server incidents</a>
  <form method="post" action="/nova/api/dashboard/logout" style="display:inline"><button type="submit" class="link">Sign out</button></form></div>
  <h1 class="verdict" id="verdict">Loading…</h1><p class="dim lede" id="lede"></p></header>
<main id="main">
  <section aria-labelledby="h-votes"><div class="head"><h2 id="h-votes" tabindex="-1">Votes</h2><button type="button" class="btn" data-key="new-vote" id="new-vote">New vote</button></div><ul class="items" id="votes"></ul></section>
  <section aria-labelledby="h-events"><div class="head"><h2 id="h-events" tabindex="-1">Events</h2><button type="button" class="btn" data-key="new-event" id="new-event">New event</button></div><ul class="items" id="events"></ul></section>
  <section aria-labelledby="h-news"><div class="head"><h2 id="h-news" tabindex="-1">Announcements</h2><button type="button" class="btn" data-key="new-news" id="new-news">New announcement</button></div><ul class="items" id="news"></ul></section>
  <section aria-labelledby="h-modes"><div class="head"><h2 id="h-modes" tabindex="-1">Modes players can pick</h2><div class="acts" style="margin:0"><button type="button" class="btn" data-key="feature" id="feature">Feature a mode</button><button type="button" class="btn" data-key="always" id="always">Change the always-on modes</button></div></div><ul class="chips" id="modes"></ul></section>
  <section aria-labelledby="h-host"><div class="head"><h2 id="h-host" tabindex="-1">Match servers</h2></div>
    <p class="dim">Both start switched off because they haven’t been tested in a real match yet. A change reaches each match server the next time it starts.</p><div id="switches"></div></section>
  <section aria-labelledby="h-audit"><div class="head"><h2 id="h-audit" tabindex="-1">Recent changes</h2></div><details><summary>Show the last 40</summary><div class="table-wrap" tabindex="0" role="region" aria-label="Recent changes, scrolls sideways on narrow screens"><table><thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Change</th><th scope="col">Details</th></tr></thead><tbody id="audit"></tbody></table></div></details></section>
</main>
<dialog id="dlg" aria-label="Editor"></dialog><p id="toast" role="status"></p>
<noscript><p class="alert">This page needs JavaScript.</p></noscript>`;

const SCRIPT = String.raw`
(function(){
  var BASE='/nova/api/admin/community',$=function(id){return document.getElementById(id)},S=JSON.parse($('state').textContent),loadedAt=Date.now(),dlg=$('dlg'),ids=0;
  function add(e,k){if(k==null||k===false)return;if(Array.isArray(k))k.forEach(function(x){add(e,x)});else e.appendChild(typeof k==='object'?k:document.createTextNode(String(k)))}
  function h(tag,p){var e=document.createElement(tag),k,late={};for(k in p||{}){var v=p[k];if(v==null||v===false)continue;if(k==='class')e.className=v;else if(k.slice(0,2)==='on')e.addEventListener(k.slice(2),v);else if(k==='value'||k==='checked')late[k]=v;else e.setAttribute(k,v===true?'':v)}
    for(var i=2;i<arguments.length;i++)add(e,arguments[i]);for(k in late)e[k]=late[k];return e}
  function fill(id){var e=$(id);e.textContent='';for(var i=1;i<arguments.length;i++)add(e,arguments[i])}
  var fmt=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}),brief=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}),rel=new Intl.RelativeTimeFormat(undefined,{numeric:'auto'});
  function time(iso){if(!iso)return 'no time set';var s=(Date.parse(iso)-Date.now())/1000,a=Math.abs(s),r=a<3600?rel.format(Math.round(s/60),'minute'):a<172800?rel.format(Math.round(s/3600),'hour'):rel.format(Math.round(s/86400),'day');return h('time',{datetime:iso},fmt.format(new Date(iso))+' ('+r+')')}
  function many(n,one,more){return n+' '+(n===1?one:more||one+'s')}
  function names(list){return new Intl.ListFormat(undefined,{type:'conjunction'}).format(list)}
  function modeName(m){var f=S.hostable.filter(function(x){return x.mode===m})[0];return f?f.label:m}
  function toLocal(iso){if(!iso)return '';var d=new Date(iso);d.setMinutes(d.getMinutes()-d.getTimezoneOffset());return d.toISOString().slice(0,16)}
  function toIso(v){return v?new Date(v).toISOString():''}
  function inHours(n){var d=new Date(Date.now()+n*36e5);d.setMinutes(0,0,0);return d.toISOString()}

  // ── talking to the server ──
  function call(url,opt){return fetch(BASE+url,Object.assign({credentials:'same-origin'},opt)).catch(function(){throw new Error('Can’t reach the server. Nothing was changed.')}).then(function(r){return r.json().catch(function(){return {}}).then(function(j){
    if(r.status===403)throw new Error('Your sign-in has ended. Reload this page to sign in again.');if(!r.ok||j.ok===false)throw new Error(j.message||'The server answered '+r.status+'.');return j})})}
  function post(url,body){return call(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body||{})})}
  function refresh(){return call('/state').then(function(s){S=s;loadedAt=Date.now();draw()})}
  var toastTimer;function toast(t){$('toast').textContent=t;clearTimeout(toastTimer);toastTimer=setTimeout(function(){$('toast').textContent=''},8000)}
  function busy(b,on){if(b){b.disabled=on;b.setAttribute('aria-busy',String(on))}}
  /** Do it, say so, show the new state. Errors go in the open dialog, or the toast. */
  function run(b,url,body,done){busy(b,true);return post(url,body).then(function(){if(dlg.open)dlg.close();toast(done);return refresh()}).catch(function(e){var a=dlg.open&&$('dlg-error');if(a){a.textContent=e.message;a.scrollIntoView({block:'nearest'})}else toast(e.message)}).then(function(){busy(b,false);if(b&&dlg.open)b.focus()})}

  // ── dialogs ──
  function field(label,input,hint){var id='f'+(++ids);input.id=id;if(hint)input.setAttribute('aria-describedby',id+'h');return h('div',{class:'f'},h('label',{for:id},label),input,hint&&h('p',{class:'hint',id:id+'h'},hint))}
  function group(label,hint){var id='g'+(++ids);return h('fieldset',{class:'f','aria-describedby':hint?id:null},h('legend',null,label),[].slice.call(arguments,2),hint&&h('p',{class:'hint',id:id},hint))}
  /** Leaving a form with something typed in it takes a second press. 'Close' dialogs have nothing to lose. */
  var leave=function(){dlg.close()};
  dlg.addEventListener('cancel',function(e){leave(e)});
  function open(title,fields,buttons,submit){var dirty=false,warned=false,back=h('button',{type:'button',class:'btn left',onclick:function(){leave()}},buttons.close||'Go back');
    leave=function(e){if(!dirty||warned||buttons.close)return dlg.close();if(e)e.preventDefault();warned=true;back.textContent='Discard changes';$('dlg-error').textContent='What you typed isn’t saved. Press “Discard changes” to lose it, or carry on editing.';back.focus()};
    var form=h('form',{onsubmit:function(e){e.preventDefault();$('dlg-error').textContent='';submit(e.submitter||form.querySelector('button.main'))}},h('h2',{id:'dlg-title'},title),fields,h('p',{class:'alert',id:'dlg-error',role:'alert'}),h('div',{class:'foot'},back,buttons.list));form.addEventListener('input',function(){dirty=true;if(warned){warned=false;back.textContent='Go back';$('dlg-error').textContent=''}});dlg.textContent='';dlg.appendChild(form);dlg.setAttribute('aria-labelledby','dlg-title');dlg.showModal()}
  function confirm(title,text,label,url,done,body){open(title,h('p',null,text),{list:h('button',{type:'submit',class:'btn main'},label)},function(b){run(b,url,body,done)})}
  function input(type,value,more){return h('input',Object.assign({type:type,value:value==null?'':value,autocomplete:'off'},more))}
  function area(value,max){return h('textarea',{maxlength:max,value:value||''})}
  var SIZES=['','Solo','Duos','Trios','Squads'];
  function modeSelect(value){return h('select',{'aria-label':'Mode',value:value||S.hostable[0].mode},[1,2,3,4].map(function(n){var l=S.hostable.filter(function(m){return m.size===n});return l.length?h('optgroup',{label:SIZES[n]},l.map(function(m){return h('option',{value:m.mode},m.label+(m.modifiers?' *':''))})):null}))}
  var STAR='Modes marked * have special rules. Nova hosts them, but some of those rules may not work yet.';
  function modeChecks(legend,chosen,hint){var boxes=S.hostable.map(function(m){var solo=hint==='always'&&m.mode==='Playlist_DefaultSolo';return h('label',null,h('input',{type:'checkbox',value:m.mode,checked:solo||chosen.indexOf(m.mode)>=0,disabled:solo}),h('span',null,m.label+(m.modifiers?' *':'')))});
    var find=input('search','',{'aria-label':'Find a mode',placeholder:'Find a mode…',oninput:function(){var q=find.value.trim().toLowerCase();boxes.forEach(function(b){b.hidden=!!q&&b.textContent.toLowerCase().indexOf(q)<0})}});
    var g=group(legend,STAR,find,h('div',{class:'checks scroll',tabindex:'0',role:'group','aria-label':'Modes'},boxes));g.values=function(){return boxes.map(function(b){return b.firstChild}).filter(function(i){return i.checked}).map(function(i){return i.value})};return g}

  function voteForm(v){
    var kind=v?v.kind:'mode',opts=(v?v.options:[{},{}]).map(function(o){return {label:o.label||'',mode:o.mode||null}}),rows=h('div'),count=h('p',{class:'hint',role:'status'});
    var title=input('text',v&&v.title,{maxlength:100,required:true,placeholder:'Which mode next?'}),desc=area(v&&v.description,400);
    var opens=input('datetime-local',v?toLocal(v.opensAt):''),closes=input('datetime-local',toLocal(v?v.closesAt:inHours(48)),{required:true});
    var days=input('number',v?v.minAccountDays:1,{min:0,max:365,oninput:check}),played=input('number',v?v.minPlayDays:1,{min:0,max:60,oninput:check});
    var hours=field('Hours the winner stays on',input('number',v?v.featureHours:168,{min:1,max:720}),'168 hours is a week.'),wait=input('number',v?v.applyDelayMinutes:60,{min:0,max:10080});
    var timer;function check(){clearTimeout(timer);timer=setTimeout(function(){call('/qualify?days='+(+days.value||0)+'&played='+(+played.value||0)).then(function(j){count.textContent=j.count?many(j.count,'player')+' could vote if it opened now.':'Nobody could vote yet with these rules. Lower them, or open the vote later.';count.className='hint'+(j.count?'':' warn')}).catch(function(){count.textContent=''})},250)}
    function unused(){var left=S.hostable.filter(function(m){return S.baseModes.indexOf(m.mode)<0&&!opts.some(function(o){return o.mode===m.mode})});return (left.filter(function(m){return /^Playlist_Default/.test(m.mode)})[0]||left.filter(function(m){return !m.modifiers})[0]||left[0]||S.hostable[0]).mode}
    function choices(){rows.textContent='';if(kind==='mode')opts.forEach(function(o){if(!o.mode)o.mode=unused()});opts.forEach(function(o,i){var el=kind==='mode'?modeSelect(o.mode):input('text',o.label,{maxlength:60});el.setAttribute('aria-label','Choice '+(i+1));el.addEventListener('input',function(){o[kind==='mode'?'mode':'label']=el.value});
        rows.appendChild(h('div',{class:'choice'},el,h('button',{type:'button',class:'btn','aria-label':'Remove choice '+(i+1),disabled:opts.length<=2,onclick:function(){opts.splice(i,1);choices();rows.querySelector('input,select').focus()}},'Remove')))});
      if(opts.length<6)rows.appendChild(h('button',{type:'button',class:'btn',onclick:function(){opts.push({label:'',mode:null});choices();var all=rows.querySelectorAll('.choice input,.choice select');all[all.length-1].focus()}},'Add a choice'));hours.hidden=kind!=='mode'}
    function pick(value,text){return h('label',null,h('input',{type:'radio',name:'kind',value:value,checked:kind===value,onchange:function(){kind=value;choices()}}),h('span',null,text))}
    choices();check();
    var go=h('button',{type:'submit',class:'btn main'});function name(){go.textContent=v&&v.status==='scheduled'?'Save vote':Date.parse(toIso(opens.value))>Date.now()?'Schedule vote':'Start vote'}opens.addEventListener('input',name);name();
    open(v?'Edit vote':'New vote',[group('What are players choosing?',null,h('div',{class:'kinds'},pick('mode','A mode, which switches on when it wins'),pick('poll','Anything else'))),field('Question',title),field('Details (optional)',desc),
      group('Choices',kind==='mode'?STAR:null,rows),h('div',{class:'two'},field('Opens',opens,'Leave empty to open it straight away.'),field('Closes',closes)),
      h('div',{class:'two'},field('Account age needed, in days',days),field('Days played needed',played)),count,h('div',{class:'two'},hours,field('Minutes to review before it takes effect',wait))],
      {list:[h('button',{type:'submit',class:'btn',value:'draft'},'Save as draft'),go]},
      function(b){var draft=b.value==='draft';run(b,'/votes'+(v?'/'+v.id:''),{title:title.value,description:desc.value,kind:kind,options:opts.map(function(o){return kind==='mode'?{mode:o.mode}:{label:o.label}}),opensAt:toIso(opens.value),closesAt:toIso(closes.value),minAccountDays:days.value,minPlayDays:played.value,featureHours:hours.querySelector('input').value,applyDelayMinutes:wait.value,draft:draft,rev:v?v.rev:undefined},draft?'Draft saved. Players can’t see it.':'Vote saved.')})}

  function eventForm(e){var title=input('text',e&&e.title,{maxlength:80,required:true}),sum=input('text',e&&e.summary,{maxlength:160}),body=area(e&&e.body,2000),starts=input('datetime-local',toLocal(e&&e.startsAt),{disabled:e&&e.status==='live'}),ends=input('datetime-local',toLocal(e&&e.endsAt)),modes=modeChecks('Modes switched on during the event',e?e.modes:[]);
    open(e?'Edit event':'New event',[field('Name',title),field('One-line summary',sum,'Shown in the launcher and in the game’s news.'),field('Details (optional)',body),h('div',{class:'two'},field('Starts',starts,'Leave both empty to keep it as a draft.'),field('Ends',ends)),modes],{list:h('button',{type:'submit',class:'btn main'},'Save event')},
      function(b){run(b,'/events'+(e?'/'+e.id:''),{title:title.value,summary:sum.value,body:body.value,startsAt:e&&e.status==='live'?e.startsAt:toIso(starts.value),endsAt:toIso(ends.value),modes:modes.values(),rev:e?e.rev:undefined},'Event saved.')})}

  var PLACES=[['launcher','Launcher','On the Community screen.'],['news','Lobby news','On the news page in the game’s lobby.'],['urgent','Urgent notice','A notice that pops up in the game. Only two show at once.'],['login','Sign-in message','Shown while the game signs in.'],['matchmaking','Mode screen','One line above the list of modes, cut to 60 characters.']];
  function newsForm(a){var title=input('text',a&&a.title,{maxlength:80,required:true}),body=area(a&&a.body,600),starts=input('datetime-local',toLocal(a&&a.startsAt)),ends=input('datetime-local',toLocal(a&&a.endsAt)),first=h('input',{type:'checkbox',checked:!!a&&a.priority>0}),on=a?a.surfaces:['launcher','news'];body.required=true;
    var boxes=PLACES.map(function(p){return h('label',null,h('input',{type:'checkbox',value:p[0],checked:on.indexOf(p[0])>=0}),h('span',null,p[1],h('small',{class:'dim'},p[2])))});
    open(a?'Edit announcement':'New announcement',[field('Title',title),field('Message',body),group('Where it appears',null,h('div',{class:'checks'},boxes)),h('div',{class:'two'},field('Starts',starts,'Leave empty to start now.'),field('Ends',ends,'Leave empty to keep it until you delete it.')),h('div',{class:'f checks'},h('label',null,first,h('span',null,'Show it above other announcements')))],{list:h('button',{type:'submit',class:'btn main'},'Publish')},
      function(b){run(b,'/announcements'+(a?'/'+a.id:''),{title:title.value,body:body.value,surfaces:boxes.map(function(x){return x.firstChild}).filter(function(i){return i.checked}).map(function(i){return i.value}),startsAt:toIso(starts.value),endsAt:toIso(ends.value),priority:first.checked?(a&&a.priority||5):0},Date.parse(toIso(starts.value))>Date.now()?'Announcement scheduled.':'Announcement published.')})}

  function review(v){call('/votes/'+v.id+'/ballots').then(function(j){var why=input('text','',{maxlength:200}),done=['applied','cancelled'].indexOf(v.status)>=0,label=function(id){return (v.options.filter(function(o){return o.id===id})[0]||{}).label||'?'};
      open('Ballots in “'+v.title+'”',[j.ballots.length?[h('p',{class:'dim'},'A flag is a reason to look, not proof of cheating.'),!done&&field('Reason for removing a ballot',why,'Kept in the record of changes.'),h('div',{class:'table-wrap f',tabindex:'0',role:'region','aria-label':'Ballots'},h('table',null,h('thead',null,h('tr',null,['Player','Choice','When','Flags',''].map(function(t){return h('th',{scope:'col'},t||h('span',{class:'sr-only'},'Remove'))}))),h('tbody',null,j.ballots.map(function(b){return h('tr',null,h('td',{translate:'no'},b.name),h('td',null,label(b.optionId)),h('td',null,h('time',{datetime:b.castAt},brief.format(new Date(b.castAt)))),h('td',{class:b.flags.length?'warn':'dim'},b.voided?'Removed: '+b.voided:b.flags.join(', ')||'None'),h('td',null,!b.voided&&!done&&h('button',{type:'button',class:'btn risky','aria-label':'Remove '+b.name+'’s ballot',onclick:function(e){if(!why.value.trim()){$('dlg-error').textContent='Write a reason first.';why.focus();return}$('dlg-error').textContent='';if(e.currentTarget.textContent==='Remove'){e.currentTarget.textContent='Confirm removal';e.currentTarget.setAttribute('aria-label','Confirm removing '+b.name+'’s ballot. This can’t be undone.');return}run(e.currentTarget,'/votes/'+v.id+'/void',{accountId:b.accountId,reason:why.value},'Ballot removed.')}},'Remove')))}))))]:h('p',null,'Nobody has voted yet.')],{close:'Close',list:null},function(){})}).catch(function(e){toast(e.message)})}

  // ── drawing ──
  function btn(key,label,fn,cls){return h('button',{type:'button',class:'btn '+(cls||''),'data-key':key,onclick:fn},label)}
  function state(kind,text){return h('span',{class:'state state-'+kind},text)}
  var EV={draft:['quiet','Draft'],scheduled:['quiet','Scheduled'],live:['live','Live'],ended:['quiet','Ended'],cancelled:['quiet','Cancelled']};
  var VO={draft:['quiet','Draft'],scheduled:['quiet','Scheduled'],open:['live','Voting open'],closed:['wait','Result waiting'],needs_decision:['wait','Needs your decision'],applied:['quiet','Finished'],cancelled:['quiet','Cancelled']};
  function item(title,st,parts,acts){return h('li',null,h('div',{class:'row'},h('h3',null,title),state(st[0],st[1])),parts,acts.length?h('div',{class:'acts'},acts):null)}
  function facts(){var out=h('p',{class:'facts row'});[].slice.call(arguments).filter(Boolean).forEach(function(x){out.appendChild(h('span',null,x))});return out}
  function none(text){return h('li',{class:'dim'},text)}

  function voteItem(v){var total=v.options.reduce(function(n,o){return n+(v.counts[o.id]||0)},0),early=v.status==='draft'||v.status==='scheduled',k=v.id,u='/votes/'+k,win=v.options.filter(function(o){return o.id===v.winner})[0],acts=[];
    if(early)acts.push(btn(k+'open','Open now',function(){confirm('Open this vote now?',many(v.wouldQualify,'player')+' can vote. Once it opens, the question and choices can’t be changed.','Open vote',u+'/open','Voting is open.')}),btn(k+'edit','Edit',function(){voteForm(v)}));
    if(v.status==='open')acts.push(btn(k+'close','Close voting now',function(){confirm('Close voting now?',many(total,'ballot')+' so far. Voting can’t be reopened.','Close voting',u+'/close','Voting closed.')}));
    if(v.status==='needs_decision')v.options.forEach(function(o){acts.push(btn(k+o.id,'Choose '+o.label,function(){confirm('Make “'+o.label+'” the winner?',v.kind==='mode'?'It switches on for '+many(v.featureHours,'hour')+' once the review time is over.':'Players will see it as the result.','Choose it',u+'/decide','Winner chosen.',{optionId:o.id})},'main'))});
    if(v.status==='closed')acts.push(btn(k+'apply','Apply the result now',function(){confirm('Apply the result now?','“'+win.label+'” won.'+(v.kind==='mode'?' It switches on for '+many(v.featureHours,'hour')+'.':''),'Apply result',u+'/apply','Result applied.')},'main'));
    if(!early)acts.push(btn(k+'ballots','Check ballots',function(){review(v)}));
    if(['applied','cancelled'].indexOf(v.status)<0)acts.push(btn(k+'cancel','Cancel vote',function(){confirm('Cancel this vote?','It disappears for players and nothing is switched on. This can’t be undone.','Cancel vote',u+'/cancel','Vote cancelled.')},'risky'));
    var due=new Date(Date.parse(v.closesAt)+v.applyDelayMinutes*6e4).toISOString();
    return item(v.title,VO[v.status],[v.description&&h('p',{class:'body'},v.description),
      facts(v.status==='draft'?null:h('span',null,early?'Opens ':'Opened ',time(v.opensAt)),h('span',null,early||v.status==='open'?'Closes ':'Closed ',time(v.closesAt)),v.status==='closed'&&h('span',null,'“'+win.label+'” takes effect ',time(due)),v.status==='applied'&&win&&'Winner: '+win.label),
      early?h('p',{class:'facts'+(v.wouldQualify?'':' warn')},v.wouldQualify?many(v.wouldQualify,'player')+' could vote if it opened now.':'Nobody could vote yet: no player meets its rules.'):facts(many(total,'ballot')+' from '+many(v.electorate,'player')+' who could vote'),
      early?facts('Choices: '+names(v.options.map(function(o){return o.label}))):h('div',{class:'tally'},v.options.map(function(o){var n=v.counts[o.id]||0,b=h('i');b.style.width=(total?n/total*100:0)+'%';return [h('span',null,o.label),h('span',{class:'bar','aria-hidden':'true'},b),h('span',{class:'n'},String(n))]}))],acts)}

  function eventItem(e){var k=e.id,u='/events/'+k,acts=[],over=e.status==='ended'||e.status==='cancelled';
    if(e.status==='draft'||e.status==='scheduled')acts.push(btn(k+'start','Start now',function(){confirm('Start this event now?',e.modes.length?names(e.modes.map(modeName))+' switched on for players straight away.':'Players will see it as live.','Start event',u+'/start','Event started.')}));
    if(!over)acts.push(btn(k+'edit','Edit',function(){eventForm(e)}));
    if(e.status==='live')acts.push(btn(k+'end','End now',function(){confirm('End this event now?','Its modes switch off for new matches. Matches already running carry on.','End event',u+'/end','Event ended.')},'risky'));
    else if(!over)acts.push(btn(k+'cancel','Cancel event',function(){confirm('Cancel this event?','It disappears for players. This can’t be undone.','Cancel event',u+'/cancel','Event cancelled.')},'risky'));
    return item(e.title,EV[e.status],[e.summary&&h('p',{class:'body'},e.summary),facts(e.startsAt&&h('span',null,over||e.status==='live'?'Started ':'Starts ',time(e.startsAt)),e.endsAt&&h('span',null,over?'Ended ':'Ends ',time(e.endsAt)),many(e.going,'player')+' said they’re coming',(over||e.status==='live')&&many(e.players,'player')+' played'),e.modes.length?facts('Modes: '+names(e.modes.map(modeName))):null],acts)}

  function newsItem(a){var now=new Date().toISOString(),st=a.startsAt>now?['quiet','Scheduled']:a.endsAt&&a.endsAt<=now?['quiet','Ended']:['live','Showing'];
    return item(a.title,st,[h('p',{class:'body'},a.body),facts(names(a.surfaces.map(function(s){return PLACES.filter(function(p){return p[0]===s})[0][1]})),a.endsAt?h('span',null,'Ends ',time(a.endsAt)):'No end time')],[btn(a.id+'edit','Edit',function(){newsForm(a)}),btn(a.id+'del','Delete',function(){confirm('Delete this announcement?','It disappears everywhere. This can’t be undone.','Delete','/announcements/'+a.id+'/delete','Announcement deleted.')},'risky')])}

  function draw(){
    var from=document.activeElement,key=from&&from.getAttribute('data-key'),home=key&&from.closest('section'),live=S.events.filter(function(e){return e.status==='live'}),voting=S.votes.filter(function(v){return v.status==='open'}),stuck=S.votes.filter(function(v){return v.status==='needs_decision'});
    var on=[live.length&&many(live.length,'event')+(live.length===1?' is live':' are live'),voting.length&&(voting.length===1?'voting is open':voting.length+' votes are open')].filter(Boolean).join(' and ');
    $('verdict').textContent=stuck.length?(stuck.length===1?'“'+stuck[0].title+'” ended without a clear winner. Choose one.':stuck.length+' votes need you to choose a winner.'):on?on.charAt(0).toUpperCase()+on.slice(1)+'.':'Nothing is running right now.';
    $('lede').textContent='Players can pick '+names(S.offered.map(modeName))+'.';
    var ORDER=['needs_decision','closed','open','scheduled','draft','applied','cancelled'],byNeed=S.votes.slice().sort(function(a,b){return ORDER.indexOf(a.status)-ORDER.indexOf(b.status)});
    fill('votes',byNeed.length?byNeed.map(voteItem):none('No votes yet. A vote can choose the next mode, or ask players anything.'));
    fill('events',S.events.length?S.events.map(eventItem):none('No events yet. An event can switch modes on while it runs.'));
    fill('news',S.announcements.length?S.announcements.map(newsItem):none('No announcements yet.'));
    fill('modes',S.offered.map(function(m){var r=S.rotation.filter(function(x){return x.mode===m})[0],ev=live.filter(function(e){return e.modes.indexOf(m)>=0})[0],always=S.baseModes.indexOf(m)>=0;
      return h('li',null,modeName(m),h('small',null,always?'always on':r?['until ',time(r.endsAt)]:ev?'during “'+ev.title+'”':''),!always&&r&&[' ',h('button',{type:'button',class:'link','data-key':r.id,'aria-label':'Stop featuring '+modeName(m),onclick:function(){confirm('Stop featuring '+modeName(m)+'?','Players won’t be able to pick it for new matches.','Stop featuring','/feature/'+r.id+'/end','Mode switched off.')}},'Stop')])}));
    fill('switches',[['teams','Put players on separate teams','Without this, the game puts everyone on the same team, so players in a Solo match can’t damage each other.'],['teamEnd','End the match when one team is left','Needed for Duos and Squads. It only works together with separate teams.']].map(function(w){var id='sw-'+w[0];return h('div',{class:'switch'},h('input',{type:'checkbox',id:id,'data-key':id,'aria-describedby':id+'h',checked:S.switches[w[0]],onchange:function(e){var b={},box=e.currentTarget;b[w[0]]=box.checked;run(null,'/switches',b,(box.checked?'Switched on: ':'Switched off: ')+w[1].toLowerCase()+'.').then(function(){var now=$(id);if(now)now.checked=S.switches[w[0]]})}}),h('div',null,h('label',{for:id},h('strong',null,w[1])),h('span',{class:'dim',id:id+'h'},w[2])))}));
    fill('audit',S.audit.map(function(a){return h('tr',null,h('td',{class:'state'},time(a.at)),h('td',null,a.actor),h('td',null,a.action.replace(/:/g,' ')),h('td',null,h('code',null,String(a.detail&&a.detail!=='null'?a.detail:a.target).slice(0,300))))}));
    if(key&&!dlg.open){var again=[].filter.call(document.querySelectorAll('[data-key]'),function(e){return e.getAttribute('data-key')===key})[0]||(home&&home.querySelector('h2'));if(again)again.focus()}
  }
  $('zone').textContent='Times are in your time zone, '+Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g,' ');
  $('new-vote').onclick=function(){voteForm()};$('new-event').onclick=function(){eventForm()};$('new-news').onclick=function(){newsForm()};
  $('feature').onclick=function(){var m=modeSelect(),n=input('number',24,{min:1,max:2160});m.removeAttribute('aria-label');open('Feature a mode',[field('Mode',m,STAR),field('For how many hours?',n)],{list:h('button',{type:'submit',class:'btn main'},'Feature it')},function(b){run(b,'/feature',{mode:m.value,hours:n.value},'Mode switched on.')})};
  $('always').onclick=function(){var g=modeChecks('Modes that are always on',S.baseModes,'always');open('Always-on modes',[h('p',{class:'dim'},'Each mode needs its own match server, so more modes means fewer players in each match. Solo is always on.'),g],{list:h('button',{type:'submit',class:'btn main'},'Save modes')},function(b){run(b,'/modes',{modes:g.values()},'Modes saved.')})};
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&!dlg.open&&Date.now()-loadedAt>30000)refresh().catch(function(e){toast(e.message)})});
  draw();
})();`;

export function renderCommunityPage(state: unknown): string {
  const data = JSON.stringify(state).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return page('Nova community', `${BODY}<script type="application/json" id="state">${data}</script>`, SCRIPT, CSS);
}
export const renderCommunityLogin = (): string => renderLockedPage('/nova/api/admin/community', 'This page changes what every player sees, so it needs the admin secret (NOVA_AC_ADMIN_SECRET on the server).', 'Sign in to run the community', 'Nova community');
