import { api, APIError, cacheKey, sessionKey, readQueue, saveOperation, removeOperation, isQueueChange, target } from './src/transport.ts'
import { setupControls, showLogin, hideLogin, showSync } from './src/controls.tsx'
import { randomMascot, mascotPhrase } from './src/mascot.ts'
import { isDisplayableRecord } from './src/records.ts'

(function(){
  'use strict';
  /* Jamais affichée à l'intérieur d'un autre site : GitHub Pages ne permet pas d'envoyer
     l'en-tête frame-ancestors, donc on refuse ici (un site piège pourrait sinon faire
     cliquer sur des boutons de l'app à l'insu de la personne). */
  if(window.top!==window.self){document.documentElement.textContent='Cette application ne peut pas s\'afficher à l\'intérieur d\'un autre site.';return}
  var S={projects:[],routines:[],shop:[],courses:[],voyages:[],debts:[]};
  var GROUPS=['Joey','Charlie','Plantes','Maison'];
  var PRIO={high:'Urgent',med:'Pas urgent',low:'Idée'}, PW={high:3,med:2,low:1}, PEMO={high:'🔥',med:'⏳',low:'💡'};
  /* Urgence d'une quête : juste un émoji ; un appui ouvre un petit menu (🔥 Urgent, ⏳ Pas urgent, 💡 Idée) */
  function prioBtn(o){var p=PRIO[o.prio]?o.prio:'med';return '<button type="button" class="prb '+p+'" data-act="prio-menu" data-id="'+esc(o.id)+'" aria-haspopup="menu" aria-label="Urgence : '+PRIO[p]+'" title="'+PRIO[p]+'">'+PEMO[p]+'</button>'}
  var NEXT={todo:'doing',doing:'done',done:'todo'};
  var loaded={};
  var cal={status:'loading',events:[]};
  var UNDO='<svg class="ico-undo" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
  var CHECK='<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function $(id){return document.getElementById(id)}
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
  function pad(n){return String(n).padStart(2,'0')}
  function iso(d){return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())}
  function parse(s){var p=s.split('-').map(Number);return new Date(p[0],p[1]-1,p[2])}
  function t0(){var d=new Date();d.setHours(0,0,0,0);return d}
  function diff(s){return Math.round((parse(s)-t0())/864e5)}
  function cap(s){return s.charAt(0).toUpperCase()+s.slice(1)}
  function safeUrl(u){u=String(u||'').trim();if(!u)return '';if(!/^https?:\/\//i.test(u))u='https://'+u;return /^https?:\/\/[^\s<>"']+$/i.test(u)?u:''}

  var CK=cacheKey,LS_KEY=sessionKey;
  function lsGet(k){try{return localStorage.getItem(k)}catch(e){return null}}
  function lsSet(k,v){try{if(v==null)localStorage.removeItem(k);else localStorage.setItem(k,v)}catch(e){}}
  var KEY=lsGet(LS_KEY),sessionEpoch=0,revisions={};

  function lockSession(message){
    KEY=null;sessionEpoch++;lsSet(LS_KEY,null);clearTimeout(cacheT);
    S={projects:[],routines:[],shop:[],courses:[],voyages:[],debts:[]};PEOPLE={p1:'',p2:''};QUEST_SCORES={p1:0,p2:0};ROUTINE_SCORES={p1:0,p2:0};
    cal={status:'loading',events:[]};W=null;HID=[];EVN={};if(typeof agHidden!=='undefined')agHidden.clear();sig='';fromCache=false;
    if(typeof weatherSlide!=='undefined'){weatherSlide=0;weatherDates=[null,null];weatherTouch=null;weatherMascots=[randomMascot(),randomMascot()]}
    vOpen=null;render();renderCal();renderWeather();showLogin(message);
  }
  async function logout(){
    if(isOffline()){alert('Reconnecte cet appareil pour le déconnecter du foyer.');return}
    var pending=readQueue();
    if(!confirm(pending.length?'Déconnecter cet appareil et effacer ses modifications locales ?':'Déconnecter cet appareil ?'))return;
    try{
      await api('logout');
      pending.forEach(removeOperation);
      lsSet(CK,null);lsSet(LS_KEY,null);location.reload();
    }catch(e){alert('La déconnexion a échoué. Réessaie une fois la connexion rétablie.')}
  }
  function authFail(e){
    if(e instanceof APIError&&e.code==='auth'){lockSession('Reconnecte-toi pour reprendre la synchronisation.');return true}
    return false;
  }
  setupControls({
    login:async function(member,code){
      await api('login',{member:member,code:code});
      var j=await api('load');
      KEY=j.member;lsSet(LS_KEY,KEY);hideLogin();
      applyLoad(j);startPolling();flush();refreshIntegrations(true);
    },
    resolve:resolveOperation
  });

  /* ---- Adaptation des enregistrements aux écrans existants ---- */
  var SHT={
    routines:{cols:['id','group','emoji','title','lastDone','everyN','everyUnit','_t']},
    shop:{cols:['id','emoji','title','budget','who','urgency','link','note','done','_t']},
    projects:{cols:['id','emoji','title','main','steps','_t']},
    courses:{cols:['id','emoji','title','qty','rayon','done','_t']},
    voyages:{cols:['id','trip','type','title','start','end','place','ref','link','notes','done','_t']},
    debts:{cols:['id','title','amount','payer','_t']}
  };
  function nrm(v){return String(v==null?'':v).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'')}
  function nDate(v){v=String(v==null?'':v).trim();if(!v)return null;var m;
    if((m=v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)))return m[1]+'-'+pad(m[2])+'-'+pad(m[3]);
    if((m=v.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/))){var y=m[3].length===2?'20'+m[3]:m[3];return y+'-'+pad(m[2])+'-'+pad(m[1])}
    if(/^\d{5}(\.\d+)?$/.test(v)){var d=new Date(Date.UTC(1899,11,30)+Math.floor(+v)*864e5);return d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate())}
    return null}
  function yes(v){return /^(oui|yes|x|vrai|true|1|ok|fait|✓|✔|✅)$/i.test(String(v==null?'':v).trim())}
  var URG={'un jour':'low',low:'low',bientot:'med',med:'med',vite:'high',high:'high',urgent:'high'};
  var URGL={low:'Un jour',med:'Bientôt',high:'Vite'};
  var DONE_RE=/^(✓|✔|✅|\[x\]|x\s)\s*/i;
  var PEOPLE={p1:'',p2:''},QUEST_SCORES={p1:0,p2:0},ROUTINE_SCORES={p1:0,p2:0}; /* prénoms : réglés dans le script Google, jamais dans le code */
  function setPeople(pp){pp=pp||{};PEOPLE={p1:String(pp.p1||'').slice(0,30),p2:String(pp.p2||'').slice(0,30)}}
  function fromRow(k,r,i){var c=SHT[k].cols,o={},t={};
    try{t=JSON.parse(r[c.indexOf('_t')]||'{}')||{}}catch(e){t={}}
    if(typeof t!=='object'||Array.isArray(t))t={};
    Object.assign(o,t);
    c.forEach(function(f,j){if(f!=='_t')o[f]=r[j]==null?'':String(r[j]).trim()});
    if(!o.createdAt)o.createdAt=9e12+i;
    if(k==='routines'){o.lastDone=nDate(o.lastDone);o.snoozeUntil=nDate(o.snoozeUntil);o.everyN=o.everyN?(Number(String(o.everyN).replace(',','.'))||''):'';o.everyUnit=/^s/i.test(o.everyUnit)?'sem':'j';o.mode='rec';
      var g=nrm(o.group);o.group=g.indexOf('plant')===0?'Plantes':(g.indexOf('kim')===0||g.indexOf('joey')===0||g.indexOf('chien')===0)?'Joey':g.indexOf('charlie')===0?'Charlie':(!g||g==='maison'||g==='menage'||g==='entretien')?'Maison':String(o.group).trim().slice(0,24)}
    if(k==='shop'){o.budget=o.budget?(Number(String(o.budget).replace(/[^\d.,]/g,'').replace(',','.'))||''):'';
      var w=nrm(o.who);o.who=(PEOPLE.p1&&w===nrm(PEOPLE.p1))?'p1':(PEOPLE.p2&&w===nrm(PEOPLE.p2))?'p2':'couple';o.urgency=URG[nrm(o.urgency)]||'med';o.done=yes(o.done)}
    if(k==='courses'){o.done=yes(o.done)}
    if(k==='debts'){o.amount=Math.round((Number(String(o.amount).replace(',','.'))||0)*100)/100;o.payer=o.payer==='p2'?'p2':'p1'}
    if(k==='voyages'){o.type=vType(o.type)||(o.trip?'activite':'voyage');o.start=nDT(o.start);o.end=nDT(o.end);o.done=yes(o.done);
      if(o.price!=null&&o.price!=='')o.price=Number(String(o.price).replace(',','.'))||'';
      if(o.type==='valise')o.items=String(o.notes||'').split(/\n/).map(function(x){return x.trim()}).filter(Boolean).map(function(x){return /^#\s*/.test(x)?{h:x.replace(/^#\s*/,'')}:{t:x.replace(DONE_RE,''),done:DONE_RE.test(x)}})}
    if(k==='projects'){o.main=yes(o.main);o.steps=String(o.steps||'').split(/\n/).map(function(x){return x.trim()}).filter(Boolean).map(function(x){return {t:x.replace(DONE_RE,''),done:DONE_RE.test(x)}})}
    return o}
  function toRow(k,o){var c=SHT[k].cols,t={};
    Object.keys(o).forEach(function(f){if(c.indexOf(f)<0&&(f!=='mode'||k==='voyages')&&f!=='items'&&o[f]!=null&&!(f==='createdAt'&&o[f]>=9e12))t[f]=o[f]});
    return c.map(function(f){var v=o[f];
      if(f==='_t')return JSON.stringify(t);
      if(k==='routines'&&f==='everyUnit')return v==='sem'?'semaines':'jours';
      if(k==='shop'&&f==='who')return (v==='p1'||v==='p2')&&PEOPLE[v]?PEOPLE[v]:'Couple';
      if(k==='shop'&&f==='urgency')return URGL[v]||'Bientôt';
      if((k==='shop'&&f==='done')||(k==='projects'&&f==='main')||(k==='courses'&&f==='done'))return v?'oui':'';
      if(k==='voyages'&&f==='type')return VT[v]||'Activité';
      if(k==='voyages'&&f==='done')return v?'oui':'';
      if(k==='voyages'&&f==='notes'&&o.type==='valise')return (o.items||[]).map(function(x){return x.h?'# '+x.h:(x.done?'✓ ':'')+x.t}).join('\n');
      if(k==='projects'&&f==='steps')return (v||[]).map(function(x){return (x.done?'✓ ':'')+x.t}).join('\n');
      if(typeof v==='number')return v;
      return v==null?'':String(v)})}

  /* Les données du foyer chargent indépendamment des services externes. */
  var sig='',busy=false,soonT=null,pollT=null;
  var integrationAt=0;
  function refreshIntegrations(force){
    if(!KEY||(!force&&Date.now()-integrationAt<60000))return;
    integrationAt=Date.now();var epoch=sessionEpoch;
    api('agenda').then(function(j){
      if(epoch!==sessionEpoch)return;
      cal={status:'ok',events:j.events,tripEvents:j.tripEvents,calendars:j.calendars};renderCal();render();cacheNow();
    }).catch(function(){if(epoch===sessionEpoch&&cal.status!=='ok'){cal={status:'error',events:[]};renderCal();render()}});
    api('weather').then(function(j){
      if(epoch!==sessionEpoch)return;
      W=j.weather;renderWeather();render();cacheNow();
    }).catch(function(){});
  }
  function applyLoad(j){
    revisions=j.revisions||{};
    var s=JSON.stringify([j.sheets,j.settings,j.people,readQueue()]);
    if(fromCache)fromCache=false;
    loaded.projects=loaded.routines=loaded.shop=loaded.courses=loaded.voyages=loaded.debts=true;
    V_OLD=false;
    if(s===sig)return;sig=s;
    setPeople(j.people);
    QUEST_SCORES={p1:Number(j.questScores&&j.questScores.p1)||0,p2:Number(j.questScores&&j.questScores.p2)||0};
    ROUTINE_SCORES={p1:Number(j.routineScores&&j.routineScores.p1)||0,p2:Number(j.routineScores&&j.routineScores.p2)||0};
    Object.keys(SHT).forEach(function(k){
      S[k]=j.sheets[k].map(function(r,i){return fromRow(k,r,i)}).filter(function(row){return isDisplayableRecord(k,row)});
    });
    var st=j.settings||{};
    HID=Array.isArray(st.hiddenEvents)?st.hiddenEvents.map(String):[];
    EVN=st.eventNames||{};
    overlayOutbox();renderCal();render();cacheNow();syncNote();
  }
  async function load(){
    if(busy||!KEY||isOffline()){syncNote();return false}
    busy=true;lastLoad=Date.now();var started=writes,epoch=sessionEpoch;
    try{
      var j=await api('load');
      if(epoch!==sessionEpoch)return false;
      if(started!==writes||flushing){soon();return false}
      KEY=j.member;lsSet(LS_KEY,KEY);applyLoad(j);refreshIntegrations(false);
      return true;
    }catch(e){
      if(epoch===sessionEpoch&&!authFail(e))syncNote('Connexion au serveur indisponible · données locales');
      return false;
    }finally{busy=false}
  }
  var lastLoad=0;
  function startPolling(){clearInterval(pollT);pollT=setInterval(function(){
    if(document.hidden)return;
    var every=(TAB==='courses'||cOpen)?15000:60000;
    if(Date.now()-lastLoad>=every-1000)load().then(flush);
  },5000)}

  /* Une clé locale par modification évite que deux onglets écrasent leur file respective. */
  var flushing=false,retryT=null,retryMs=1500,writes=0,visiblePending=new Set();
  function enqueue(op){
    var key=target(op),queue=readQueue();
    var prior=queue.filter(function(item){return target(item)===key&&visiblePending.has(item.operationId)}).at(-1);
    try{
      var operationId=crypto.randomUUID();
      saveOperation(Object.assign({},op,{
        revision:prior?prior.revision+1:(revisions[key]||0),
        operationId:operationId,
        time:Math.max(Date.now(),(queue.at(-1)?.time||0)+1),
        rejected:prior?.rejected?'conflict':undefined,
      }));
      visiblePending.add(operationId);
    }catch(e){syncNote('Stockage local indisponible. Cette modification ne peut pas être conservée.');return}
    syncNote();flush();
  }
  function isOffline(){return navigator.onLine===false}
  function retry(){
    clearTimeout(retryT);
    retryT=setTimeout(flush,retryMs);
    retryMs=Math.min(retryMs*2,60000);
  }
  async function drain(){
    var op;
    while(KEY&&!isOffline()&&(op=readQueue().find(function(item){return !item.rejected}))){
      try{
        var result=await api(op.a,op);
        revisions[target(op)]=result.revision;
        writes++;visiblePending.delete(op.operationId);
        removeOperation(op);retryMs=1500;cacheNow();
      }catch(e){
        if(e instanceof APIError&&[400,403,409,413].includes(e.status)){
          var key=target(op);
          readQueue().filter(function(item){return target(item)===key&&!item.rejected}).forEach(function(item){
            saveOperation(Object.assign({},item,{rejected:e.code==='conflict'?'conflict':'invalid'}));
          });
          sig='';continue;
        }
        throw e;
      }
    }
  }
  async function flush(){
    if(flushing||!KEY||isOffline()||!readQueue().some(function(op){return !op.rejected}))return;
    flushing=true;clearTimeout(retryT);syncNote();
    try{
      if(navigator.locks)await navigator.locks.request('dashboard-house-sync',drain);
      else await drain();
      soon();
    }catch(e){
      if(!authFail(e))retry();
    }finally{flushing=false;syncNote()}
  }
  function syncNote(message){
    var queue=KEY?readQueue():[],n=queue.filter(function(op){return !op.rejected}).length,off=isOffline();
    var txt=n?(n+' modification'+(n===1?'':'s')+' en attente'+(off?' · hors ligne':'')):(off?'Hors ligne · dernières données':'');
    var rejected=Array.from(new Map(queue.filter(function(op){return op.rejected}).map(function(op){return [target(op),op]})).values());
    showSync({text:message||txt,rejected:rejected.map(function(op){
      var key=target(op),parts=key.split(':'),item=S[parts[0]]?.find(function(item){return item.id===parts[1]});
      return {operationId:op.operationId,label:op.row?.[2]||item?.title||(parts[0]==='settings'?'Réglage Agenda':'Modification '+parts[0])};
    })});
    var cn=$('cv-net');if(cn){cn.textContent=rejected.length?'Modification à vérifier':txt;cn.hidden=!cn.textContent}
  }
  async function resolveOperation(operationId,retryOperation){
    var op=readQueue().find(function(item){return item.operationId===operationId});
    if(!op)return;
    if(!await load()){syncNote('Reconnecte-toi pour vérifier la dernière version du foyer.');return}
    var key=target(op);
    var rejected=readQueue().filter(function(item){return item.rejected&&target(item)===key});
    if(retryOperation){
      try{saveOperation(Object.assign({},op,{revision:revisions[key]||0,operationId:crypto.randomUUID(),time:Date.now(),rejected:undefined}))}
      catch(e){syncNote('Impossible de conserver la modification sur cet appareil.');return}
    }
    rejected.forEach(removeOperation);sig='';load().then(flush);syncNote();
  }
  function overlayOutbox(){
    visiblePending.clear();
    readQueue().filter(function(op){return !op.rejected}).forEach(function(op){
      visiblePending.add(op.operationId);
      if(op.a==='put'&&SHT[op.t]){var o=fromRow(op.t,op.row,0),L=S[op.t],i=L.findIndex(function(x){return x.id===o.id});if(i>=0)L[i]=o;else L.push(o)}
      else if(op.a==='del'&&SHT[op.t]){S[op.t]=S[op.t].filter(function(x){return x.id!==op.id})}
      else if(op.a==='setting'){if(op.name==='hiddenEvents')HID=op.value;else if(op.name==='eventNames')EVN=op.value}
    });
  }
  window.addEventListener('storage',function(e){
    if(e.key===LS_KEY&&!e.newValue&&KEY){lockSession('');return}
    if(KEY&&isQueueChange(e.key)){overlayOutbox();render();syncNote();load().then(flush)}
  });
  function soon(){clearTimeout(soonT);soonT=setTimeout(load,500)}
  function shWrite(k,o){enqueue({a:'put',t:k,id:o.id,row:toRow(k,o)});return Promise.resolve()}
  function shDel(k,id){enqueue({a:'del',t:k,id:id});return Promise.resolve()}
  function saveSetting(name,value){enqueue({a:'setting',name:name,value:JSON.parse(JSON.stringify(value))});return Promise.resolve()}

  function upd(key,id,data){var it=find(key,id);if(!it)return;Object.assign(it,data);render();return shWrite(key,it)}
  function steps(o){return (o.steps||[]).map(function(x){return {t:x.t,done:!!x.done}})}
  /* Renommer une mini-quête : on touche son texte, il devient un champ. Entrée ou un clic ailleurs enregistre, Échap annule. */
  function stepRen(b){
    var id=b.getAttribute('data-id'),i=Number(b.getAttribute('data-i')),pr=find('projects',id);
    if(!pr||!(pr.steps||[])[i])return;
    var inp=document.createElement('input');
    inp.className='in st-edit';inp.maxLength=120;inp.value=pr.steps[i].t;
    inp.setAttribute('data-stepedit','');inp.setAttribute('data-id',id);inp.setAttribute('data-i',String(i));inp.setAttribute('data-orig',pr.steps[i].t);
    inp.setAttribute('enterkeyhint','done');inp.setAttribute('aria-label','Renommer la mini-quête');
    b.replaceWith(inp);inp.focus();inp.select();
  }
  function stepRenEnd(inp,save,late){
    if(inp._end)return;inp._end=true;
    var id=inp.getAttribute('data-id'),orig=inp.getAttribute('data-orig'),v=inp.value.trim().slice(0,120),pr=find('projects',id),i=Number(inp.getAttribute('data-i'));
    if(save&&v&&v!==orig&&pr){
      var st=steps(pr);
      if(!st[i]||st[i].t!==orig)i=st.findIndex(function(x){return x.t===orig});
      if(i>=0&&st[i]){st[i].t=v;pr.steps=st;shWrite('projects',pr)}
    }
    /* Clic ailleurs : on attend un peu avant de redessiner, pour ne pas avaler le clic sur l'autre bouton */
    if(late)setTimeout(render,350);else{inp.blur();render()}
  }
  function find(key,id){return S[key].find(function(x){return x.id===id})}
  function empty(key,txt){return '<p class="empty">'+(loaded[key]?txt:'Chargement…')+'</p>'}

  /* care cards: "Fait il y a X jours", tinted by each item's own thresholds */
  var openId=null,confirmDel=null,projId=null;
  function splitEmoji(v){
    var m=String(v).match(/^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s*([\s\S]*)$/u);
    return m?{emoji:m[1],title:m[2].trim().slice(0,80)}:{emoji:'',title:String(v).trim().slice(0,80)};
  }
  var calFor=null,calMonth=null;
  /* Période d'une quête : un seul sélecteur. Le premier jour touché est le début,
     un second jour plus tard devient la fin. Toucher un jour avant le début recommence. */
  var qCal=null,qCalM=null;
  function qRangeTxt(o){
    var a=o.qfrom,b=o.quntil;
    if(a&&b)return fmtDay(a,{day:'numeric',month:'short'})+' → '+fmtDay(b,{day:'numeric',month:'short'});
    if(a)return fmtDay(a,{day:'numeric',month:'short'});   /* une seule date : pas de flèche */
    if(b)return '→ '+fmtDay(b,{day:'numeric',month:'short'});
    return '';
  }
  /* Calendrier de période, partagé par les quêtes et les voyages : on touche le premier
     jour, puis un second plus tard pour la fin. `act` préfixe les gestes (qcal, vcal). */
  function rangeCal(a,b,m,act,id){
    var y=m.getFullYear(),mo=m.getMonth(),startDow=(new Date(y,mo,1).getDay()+6)%7,days=new Date(y,mo+1,0).getDate(),today=iso(new Date());
    a=a||'';b=b||'';id=esc(id);
    var h='<div class="cal qcal"><div class="cal-h"><button type="button" class="lnk" data-act="'+act+'-prev" aria-label="Mois précédent">‹</button><b>'+esc(cap(m.toLocaleDateString('fr-FR',{month:'long',year:'numeric'})))+'</b><button type="button" class="lnk" data-act="'+act+'-next" aria-label="Mois suivant">›</button></div><div class="cal-g">';
    ['L','M','M','J','V','S','D'].forEach(function(d){h+='<i>'+d+'</i>'});
    for(var k=0;k<startDow;k++)h+='<span></span>';
    for(var d=1;d<=days;d++){
      var di=y+'-'+pad(mo+1)+'-'+pad(d),c='cd';
      if(di===a)c+=' r0'+(b&&b!==a?'':' only');
      else if(di===b)c+=' r1';
      else if(a&&b&&di>a&&di<b)c+=' rin';
      if(di===today)c+=' today';
      h+='<button type="button" class="'+c+'" data-act="'+act+'-pick" data-id="'+id+'" data-date="'+di+'">'+d+'</button>';
    }
    return h+'</div></div>';
  }
  function qCalHtml(o){return rangeCal(o.qfrom,o.quntil,qCalM,'qcal',o.id)}
  function calHtml(r){
    var m=calMonth,y=m.getFullYear(),mo=m.getMonth();
    var startDow=(new Date(y,mo,1).getDay()+6)%7,days=new Date(y,mo+1,0).getDate(),today=iso(new Date()),sel=r.lastDone||'';
    var nowM=new Date(),isLast=(y>nowM.getFullYear()||(y===nowM.getFullYear()&&mo>=nowM.getMonth()));
    var h='<div class="cal"><div class="cal-h"><button class="lnk" data-act="cal-prev" aria-label="Mois précédent">‹</button><b>'+esc(cap(m.toLocaleDateString('fr-FR',{month:'long',year:'numeric'})))+'</b><button class="lnk" data-act="cal-next" aria-label="Mois suivant"'+(isLast?' disabled':'')+'>›</button></div><div class="cal-g">';
    ['L','M','M','J','V','S','D'].forEach(function(d){h+='<i>'+d+'</i>'});
    for(var k=0;k<startDow;k++)h+='<span></span>';
    for(var d=1;d<=days;d++){
      var di=y+'-'+pad(mo+1)+'-'+pad(d);
      h+='<button class="cd'+(di===sel?' sel':'')+(di===today?' today':'')+'" data-act="cal-pick" data-id="'+esc(r.id)+'" data-date="'+di+'"'+(di>today?' disabled':'')+'>'+d+'</button>';
    }
    return h+'</div></div>';
  }
  function everyDays(r){var n=Number(r.everyN);if(!(n>0))return 0;return r.everyUnit==='sem'?n*7:n}
  var iconOpen=false;
  var AUTO=[[/vin|biere|apero|cocktail|cidre/,'🍷'],[/noel|sapin/,'🎄'],[/cadeau|anniv|surprise|fete/,'🎁'],[/kimchi|chou|cuisin|recette|repas|gateau|pizza|soupe|manger|diner|dejeuner|four\b/,'🍳'],[/joint|bricol|repar|perceu|visser|monter|plomb|robinet|serrure|colle/,'🔧'],[/peintur|peindre|deco|cadre|tableau|mur\b/,'🎨'],[/douche|bain|toilett/,'🛁'],[/linge|lessive|drap/,'🧺'],[/menage|nettoy|aspir|vitre|poussiere|balai|serpill/,'🧹'],[/plante|arros|rempot|jardin|fleur|monstera|lierre|pachira/,'🪴'],[/medic|veto|croquette|promen|laisse|chien|chat\b/,'💊'],[/brita|filtre|eau\b/,'💧'],[/voyage|vacances|vol\b|avion|week-?end|billet|hotel|train/,'✈️'],[/livre|lire|roman|bd\b/,'📚'],[/film|serie|cine|netflix/,'🎬'],[/musique|concert|guitare|piano/,'🎵'],[/sport|courir|gym|velo|yoga|piscine/,'🏃'],[/casque|ecouteur|enceinte|audio/,'🎧'],[/telephone|iphone|portable/,'📱'],[/ordi|clavier|ecran|souris|laptop/,'💻'],[/chaussure|basket|botte/,'👟'],[/pull|veste|manteau|robe|chemise|pantalon|vetement/,'👕'],[/canape|meuble|lampe|etagere|table|chaise|lit\b|armoire/,'🛋️'],[/impot|admin|facture|dossier|assurance|banque|papier|contrat/,'🗂️'],[/docteur|medecin|dentiste|rdv|sante|ordonnance/,'🩺'],[/voiture|garage|permis|pneu/,'🚗'],[/course|supermarche/,'🛒'],[/photo|album/,'📷'],[/jeu\b|jeux|console|switch|jouer/,'🎮'],[/ranger|tri\b|trier|rangement|cave|grenier/,'📦']];
  function autoEmoji(t){var n=nrm(t);for(var i=0;i<AUTO.length;i++)if(AUTO[i][0].test(n))return AUTO[i][1];return '✨'}
  function iconField(emoji,fieldAttr,title,place,pickAct,list,cur){
    return '<div class="ifield"><button type="button" class="ibtn'+(iconOpen?' open':'')+'" data-act="icon-toggle" aria-label="Choisir l\'icône" title="Icône">'+esc(emoji||'🙂')+'</button><input class="in" maxlength="80" '+fieldAttr+' value="'+esc(title)+'" placeholder="'+place+'" aria-label="Titre"></div>'+
      (iconOpen?'<div class="emos pop">'+list.map(function(e){return '<button type="button" class="emo'+(cur===e?' on':'')+'" '+pickAct+' data-e="'+e+'" data-v="'+e+'" aria-label="Icône '+e+'">'+e+'</button>'}).join('')+'</div>':'');
  }
  var QEMO=['🔧','🍷','🥬','🎁','🏠','🪴','🧹','🎨','📦','🛒','✈️','🎄','🍳','📚','🛠️','🎉'];
  var EMO=['🛁','💊','🦴','🐕','🪴','🌿','💧','🚿','🧹','🧺','🍽️','🗑️','🔧','🧴'];
  /* Pause : une tâche « en pause » disparaît des listes À faire jusqu'à la date snoozeUntil (stockée dans _t) */
  function snoozed(r){return !!r.snoozeUntil&&r.snoozeUntil>iso(new Date())}
  function snzDate(r){var m=String(r.snoozeUntil||'').match(/^\d{4}-(\d\d)-(\d\d)$/);return m?m[2]+'/'+m[1]:''}
  function isDue(x){return !x.r.grp&&!snoozed(x.r)&&(x.st.c==='r'||x.st.c==='o')}
  function careState(r){
    var has=!!r.lastDone, d=has?-diff(r.lastDone):null, c='n', txt='À renseigner';
    if(has){
      txt=d<=0?"Aujourd'hui":d===1?'Hier':(d>=14&&d%7===0)?'Il y a '+(d/7)+' semaines':'Il y a '+d+' jours';
      var g=Number(r.green),o=Number(r.orange),ev=everyDays(r);if(ev>0){o=ev;g=ev-(ev>=14?3:ev>=5?2:ev>=2?1:0)}
      /* g=0 est valable : une tâche « tous les 1 jour » est à jour le jour même, à faire dès le lendemain */
      if(g>0||ev>0){c=d<=g?'g':(o>0&&d<=o)?'o':(o>0?'r':'g')}
    }else if(everyDays(r)>0){c='o';txt=''} /* un rappel est réglé mais la tâche n'a jamais été faite : elle est à faire, sans rien afficher */
    if(r.forceColor&&/^[gorn]$/.test(r.forceColor))c=r.forceColor;
    if(r.customText)txt=String(r.customText).replace(/^\S+ (il y a)/i,function(){return 'Il y a'});
    return {c:c,txt:txt,snz:snoozed(r)};
  }
  /* Règle unique : le rond = marquer comme fait (ou annuler si fait aujourd'hui), le texte = ouvrir le détail */
  function careChk(r){var on=r.lastDone===iso(new Date())||careState(r).c==='g'; /* vert = à jour = déjà coché */
    return '<button class="chk care-chk'+(on?' on':'')+'" data-act="care-chk" data-id="'+esc(r.id)+'" aria-pressed="'+on+'" aria-label="'+(r.lastDone===iso(new Date())?'Annuler, pas encore fait : ':on?'À jour, refait aujourd\'hui : ':'Fait aujourd\'hui : ')+esc(r.title)+'">'+CHECK+'</button>'}
  function careToggle(id){var r=find('routines',id);if(!r)return;
    if(r.lastDone===iso(new Date())&&r.hasPrev){undoDate(id);toastMsg('Remis comme avant');return}
    var before=dueList().length;var pv=snap('routines',id,['lastDone','hasPrev','prevDone','prevForce','prevCustom','forceColor','customText','snoozeUntil']);setDate(id,iso(new Date()));offerUndo('routines',id,pv,'Marqué comme fait ✓');if(before>0&&!dueList().length)celebrate()}
  function careRow(r){
    var st=careState(r);
    return '<div class="row '+st.c+(st.snz?' snz':'')+' care" role="button" tabindex="0" aria-haspopup="dialog" data-act="care-open" data-id="'+esc(r.id)+'">'+careChk(r)+
      (r.emoji?'<span class="em" aria-hidden="true">'+esc(r.emoji)+'</span>':'<span class="dot"></span>')+
      '<div class="main"><span class="t">'+esc(r.title)+'</span><span class="sub">'+esc(st.txt)+'</span>'+(st.snz?'<span class="sub snzl">💤 En pause jusqu\'au '+snzDate(r)+'</span>':'')+'</div></div>';
  }
  var snzOther=false; /* champ « Autre… » de la pause ouvert ? */
  function snoozeHtml(r){
    var id=esc(r.id);
    if(snoozed(r))return '<div class="lab">Pause</div><div class="snzon"><span>💤 En pause jusqu\'au <b>'+snzDate(r)+'</b></span><button type="button" class="btn snzgo" data-act="snooze-clear" data-id="'+id+'">Reprendre</button></div>';
    return '<div class="lab">Pause</div><div class="snzchips">'+
      [[1,'1 jour'],[7,'1 semaine'],[30,'1 mois']].map(function(x){return '<button type="button" class="snzc" data-act="snooze" data-n="'+x[0]+'" data-id="'+id+'">'+x[1]+'</button>'}).join('')+
      '<button type="button" class="snzc ghost" data-act="snz-other" data-id="'+id+'" aria-expanded="'+snzOther+'">Autre…</button></div>'+
      (snzOther?'<div class="thr snzrow">Pendant <input class="in" type="number" min="1" max="365" inputmode="numeric" data-snzn value="10" aria-label="Nombre de jours de pause"> jours <button type="button" class="btn snzgo" data-act="snooze" data-id="'+id+'">OK</button></div>':'');
  }
  function panelHtml(r){
    var st=careState(r),un=r.everyUnit==='sem'?'sem':'j';
    return '<div class="panel" data-id="'+esc(r.id)+'">'+
      iconField(r.emoji,'data-field="name"',r.title,'Titre','data-act="pick-emoji" data-id="'+esc(r.id)+'"',EMO,r.emoji)+
      (r.lastDone&&r.lastDone!==iso(new Date())?'<div class="pstate">'+esc(st.txt)+'</div>':'')+
      (r.lastDone===iso(new Date())?'<button class="btn ghost donetoday" data-act="care-chk" data-id="'+esc(r.id)+'">✓ Fait aujourd\'hui</button>':'<button class="bigdone" data-act="done-today" data-id="'+esc(r.id)+'">✓ FAIT</button>')+
      '<div class="plinks"><button class="lnk" data-act="cal-toggle" data-id="'+esc(r.id)+'">📅 Fait une autre date</button>'+(r.hasPrev?'<button class="lnk" data-act="undo" data-id="'+esc(r.id)+'">'+UNDO+'Annuler</button>':'')+'</div>'+
      (calFor===r.id?calHtml(r):'')+
      '<hr class="sep">'+
      '<div class="lab">Rappel</div>'+
      '<div class="thr">Tous les <input class="in" type="number" min="1" max="999" data-field="everyN" value="'+esc(r.everyN||'')+'" aria-label="Fréquence"> <select class="in" data-field="everyUnit" aria-label="Unité"><option value="j"'+(un==='j'?' selected':'')+'>jours</option><option value="sem"'+(un==='sem'?' selected':'')+'>semaines</option></select></div>'+
      '<hr class="sep">'+
      snoozeHtml(r)+
      '<div class="prow"><button class="lnk del" data-act="del" data-id="'+esc(r.id)+'">Supprimer</button><button class="btn valid" data-act="sheet-close">Valider</button></div></div>';
  }
  /* La fiche est redessinée souvent (sauvegarde, rafraîchissement…). Si le contenu est identique,
     on ne remplace rien : sinon le DOM change sous le doigt et le tout premier appui est perdu. */
  var sheetGuard=false,sheetPressed=false,vPressed=false;
  function guardSheet(){
    if(sheetGuard)return;var el=$('sheet');if(!el||!Object.getOwnPropertyDescriptor)return;
    var d=Object.getOwnPropertyDescriptor(Element.prototype,'innerHTML');if(!d||!d.set)return;
    try{Object.defineProperty(el,'innerHTML',{configurable:true,get:function(){return d.get.call(this)},
      set:function(v){if(this._lastHTML===v)return;this._lastHTML=v;d.set.call(this,v)}});sheetGuard=true}catch(e){}
  }
  function renderSheet(soft){
    var sh=$('sheet');if(!sh)return;guardSheet();
    /* un doigt est posé sur la fiche : on ne la reconstruit pas sous lui, l'appui serait perdu */
    if(soft&&sheetPressed)return;
    if(!(projId&&!openId&&!grpEdit&&!evEdit&&!agOpen&&!bilPop&&!tplMgr&&!tplEdit&&!tEdit&&!wishOpen))sh.classList.remove('pagemode');
    if(soft&&(wishOpen||evEdit||tEdit||tplMgr||tplEdit||bilPop||agOpen||grpEdit))return;
    var ae=document.activeElement,refocus=false;
    if(ae&&(ae.tagName==='INPUT'||ae.tagName==='TEXTAREA')&&sh.contains(ae)){
      if(soft&&ae.value)return;
      refocus=ae.hasAttribute('data-stepinput');
    }
    if(grpEdit){sh.innerHTML='<div class="sheet-bg" data-act="sheet-close"></div><div class="sheet-card" role="dialog" aria-modal="true" aria-label="Routine"><button class="sheet-x" data-act="sheet-close" aria-label="Fermer">×</button><div class="panel"><div class="pj-title">'+(grpEdit.id==='new'?'Nouvelle routine':'Modifier la routine')+'</div>'+
      iconField(grpEdit.emoji,'data-grp="name"',grpEdit.name,'Vélo, Voiture, Potager…','data-act="grp-emo"',GEMO,grpEdit.emoji)+
      '<div class="prow">'+(grpEdit.id==='new'?'':'<button class="lnk del" data-act="grp-del">Supprimer</button>')+'<button class="btn valid" data-act="grp-save">Valider</button></div></div></div>';
      sh.hidden=false;var gqi=sh.querySelector('[data-grp]');if(gqi&&grpEdit.id==='new')gqi.focus();return}
    if(evEdit){sh.innerHTML='<div class="sheet-bg" data-act="sheet-close"></div><div class="sheet-card" role="dialog" aria-modal="true" aria-label="Renommer"><button class="sheet-x" data-act="sheet-close" aria-label="Fermer">×</button><div class="panel"><div class="pj-title">Renommer l\'événement</div><div class="lab">Nom de l’événement</div><input class="in" maxlength="120" data-evn value="'+esc(evEdit.v)+'" aria-label="Nom de l’événement">'+(evEdit.error?'<p class="ag-create-error" role="alert">'+esc(evEdit.error)+'</p>':'')+'<div class="prow"><button class="btn valid" data-act="ev-save"'+(evEdit.status==='loading'?' disabled':'')+'>'+(evEdit.status==='loading'?'Enregistrement…':'Valider')+'</button></div></div></div>';sh.hidden=false;var ei=sh.querySelector('[data-evn]');if(ei&&evEdit.status!=='loading'){ei.focus();ei.select()}return}
    if(agOpen&&!evEdit){sh.innerHTML='<div class="sheet-bg" data-act="sheet-close"></div><div class="sheet-card wide" role="dialog" aria-modal="true" aria-label="Agenda"><button class="sheet-x" data-act="sheet-close" aria-label="Fermer">×</button>'+agendaPanel()+'</div>';sh.hidden=false;return}
    if(bilPop){sh.innerHTML='<div class="sheet-bg" data-act="sheet-close"></div><div class="sheet-card" role="dialog" aria-modal="true" aria-label="Billets"><button class="sheet-x" data-act="sheet-close" aria-label="Fermer">×</button>'+bilPanel()+'</div>';sh.hidden=false;return}
    if(tplMgr||tplEdit){sh.innerHTML='<div class="sheet-bg" data-act="sheet-close"></div><div class="sheet-card wide" role="dialog" aria-modal="true" aria-label="Listes types"><button class="sheet-x" data-act="sheet-close" aria-label="Fermer">×</button>'+tplPanel()+'</div>';sh.hidden=false;return}
    if(tEdit){sh.innerHTML='<div class="sheet-bg" data-act="sheet-close"></div><div class="sheet-card wide" role="dialog" aria-modal="true" aria-label="'+esc(VT[tEdit.type]||'Voyage')+'"><button class="sheet-x" data-act="sheet-close" aria-label="Fermer">×</button>'+tPanel()+'</div>';sh.hidden=false;return}
    if(wishOpen){sh.innerHTML='<div class="sheet-bg" data-act="sheet-close"></div><div class="sheet-card wide" role="dialog" aria-modal="true" aria-label="Envie"><button class="sheet-x" data-act="sheet-close" aria-label="Fermer">×</button>'+wishPanel()+'</div>';sh.hidden=false;return}
    var r=openId?find('routines',openId):null,pj=projId?find('projects',projId):null;
    if(!r&&!pj){sh.hidden=true;sh.innerHTML='';return}
    var lbl=r?r.title:pj.title;
    sh.classList.toggle('pagemode',!r);
    sh.innerHTML=r?'<div class="sheet-bg" data-act="sheet-close"></div><div class="sheet-card" role="dialog" aria-modal="true" aria-label="'+esc(lbl)+'"><button class="sheet-x" data-act="sheet-close" aria-label="Fermer">×</button>'+panelHtml(r)+'</div>'
      :'<div class="sheet-card page" role="dialog" aria-modal="true" aria-label="'+esc(lbl)+'">'+projPanel(pj)+'</div>';
    sh.hidden=false;
    if(refocus){var si=sh.querySelector('[data-stepinput]');if(si)si.focus()}
  }

  var PL={
    monstera:'<path d="M50 118V70" stroke="#5E9B6B" stroke-width="3"/><path d="M50 72C28 70 14 52 20 30c18-2 34 10 30 42z" fill="#7DBB86"/><path d="M50 78C74 78 88 58 80 36c-20 0-34 14-30 42z" fill="#5FA56C"/><path d="M50 60C40 48 42 32 52 20c10 12 8 28-2 40z" fill="#8CCB95"/><path d="M26 44l12 8M34 36l10 10M70 48l-12 8M74 40l-12 8" stroke="#E8F6EA" stroke-width="3" stroke-linecap="round"/>',
    lierre:'<path d="M20 0C30 30 14 50 34 70S70 90 60 118" stroke="#5E9B6B" stroke-width="2.5" fill="none"/><g fill="#7DBB86"><path d="M20 20l14-4-4 14z"/><path d="M30 52l-16 2 8 12z"/><path d="M42 70l16-6-2 16z"/><path d="M62 90l-14 2 6 14z"/><path d="M52 28l14 6-12 8z"/><path d="M70 62l12 4-10 10z"/></g><g fill="#5FA56C"><path d="M24 36l12 2-6 12z"/><path d="M46 52l-14 4 10 8z"/><path d="M58 100l14-2-6 14z"/></g>',
    pachira:'<path d="M50 118V56" stroke="#9A7B5E" stroke-width="5" stroke-linecap="round"/><g fill="#7DBB86"><ellipse cx="50" cy="26" rx="6" ry="18"/><ellipse cx="32" cy="34" rx="6" ry="17" transform="rotate(-45 32 34)"/><ellipse cx="68" cy="34" rx="6" ry="17" transform="rotate(45 68 34)"/></g><g fill="#5FA56C"><ellipse cx="22" cy="52" rx="5" ry="15" transform="rotate(-70 22 52)"/><ellipse cx="78" cy="52" rx="5" ry="15" transform="rotate(70 78 52)"/><ellipse cx="42" cy="46" rx="5" ry="15" transform="rotate(-25 42 46)"/><ellipse cx="58" cy="46" rx="5" ry="15" transform="rotate(25 58 46)"/></g>',
    autre:'<path d="M50 118V60" stroke="#5E9B6B" stroke-width="3"/><g fill="#7DBB86"><ellipse cx="34" cy="50" rx="10" ry="18" transform="rotate(-35 34 50)"/><ellipse cx="66" cy="50" rx="10" ry="18" transform="rotate(35 66 50)"/><ellipse cx="50" cy="34" rx="9" ry="20"/></g>'
  };
  function plantArt(r){var t=(r.title||'').toLowerCase(),k=t.indexOf('monstera')>=0?'monstera':t.indexOf('lierre')>=0?'lierre':t.indexOf('pachira')>=0?'pachira':'autre';
    return '<svg class="pa" viewBox="0 0 100 120" preserveAspectRatio="xMidYMax meet" aria-hidden="true">'+PL[k]+'<path d="M32 104h36l-4 16H36z" fill="#E7B896"/></svg>'}
  function plantTile(r){
    var st=careState(r),lab={g:'Ça va, merci !',o:"J'ai un peu soif…",r:"J'ai soooif !",n:'À renseigner'}[st.c],
      d=(r.lastDone?st.txt:'')+(st.snz?' · 💤 pause jusqu\'au '+snzDate(r):'');
    return '<div class="ptile '+st.c+'" role="button" tabindex="0" aria-haspopup="dialog" data-act="care-open" data-id="'+esc(r.id)+'">'+plantArt(r)+careChk(r)+
      '<div class="pt"><span class="pn">'+esc(r.title)+'</span><span class="ps">'+lab+'</span><span class="pd">'+esc(d||'')+'</span></div></div>';
  }
  function sortCare(a,b){var R={r:0,o:1,n:2,g:3},ca=careState(a).c,cb=careState(b).c;if(R[ca]!==R[cb])return R[ca]-R[cb];var da=a.lastDone||'9999',db_=b.lastDone||'9999';if(da!==db_)return da<db_?-1:1;return (a.createdAt||0)-(b.createdAt||0)}
  /* Sections de routines personnalisées : une ligne « marqueur » (grp dans _t) porte le nom et l'icône */
  function customGroups(){var m={},out=[];
    S.routines.forEach(function(r){if(r.grp&&r.group){var k=nrm(r.group);if(!m[k]){m[k]=1;out.push({id:r.id,name:r.group,emoji:r.emoji||'📦',at:r.createdAt||0})}}});
    S.routines.forEach(function(r){if(!r.grp&&GROUPS.indexOf(r.group)<0&&r.group){var k=nrm(r.group);if(!m[k]){m[k]=1;out.push({id:'orph-'+k,name:r.group,emoji:'📦',at:r.createdAt||0})}}});
    return out.sort(function(a,b){return a.at-b.at})}
  function groupTasks(g){return S.routines.filter(function(r){return !r.grp&&nrm(r.group)===nrm(g)})}
  function renderCare(){
    renderRoutineScore();
    GROUPS.forEach(function(g){
      var list=S.routines.filter(function(r){return !r.grp&&r.group===g}).sort(sortCare);
      var host=$('l-'+g);if(!host)return;
      host.innerHTML=list.length?list.map(g==='Plantes'?plantTile:careRow).join(''):empty('routines','Rien ici pour le moment.');
    });
    renderCustomCare();
  }
  function renderCustomCare(){
    var host=$('l-custom');if(!host)return;
    var Gs=customGroups(),sig=JSON.stringify(Gs.map(function(g){return [g.name,g.emoji]}));
    var ae=document.activeElement,typing=ae&&host.contains(ae)&&ae.tagName==='INPUT';
    if(host.getAttribute('data-sig')!==sig&&!typing){host.setAttribute('data-sig',sig);
      host.innerHTML=Gs.map(function(g){return '<section class="card minor cgrp"><div class="ch"><span class="ic lav gic">'+esc(g.emoji)+'</span><h2>'+esc(g.name)+'</h2><button class="mini ghost gedit" data-act="grp-edit" data-id="'+esc(g.id)+'" data-name="'+esc(g.name)+'" data-e="'+esc(g.emoji)+'" aria-label="Modifier cette routine" title="Modifier">✎</button><button class="mini" data-act="care-add" data-group="'+esc(g.name)+'" aria-label="Ajouter une tâche" title="Ajouter">+</button></div>'+
        '<form class="addform care-add" data-group="'+esc(g.name)+'" hidden><input class="in" required maxlength="80" placeholder="Nouvelle tâche" aria-label="Nouvelle tâche"><button class="btn" type="submit">OK</button><button class="btn ghost" type="button" data-act="add-detail" title="Ajouter et compléter les détails" aria-label="Ajouter et compléter les détails"><svg class="ico-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></button></form>'+
        '<div class="body" data-glist="'+esc(g.name)+'"></div></section>'}).join('')+
        '<button type="button" class="card minor addgrp" data-act="grp-new">+ Nouvelle routine</button>';}
    [].forEach.call(host.querySelectorAll('[data-glist]'),function(el){
      var g=el.getAttribute('data-glist'),list=groupTasks(g).sort(sortCare);
      el.innerHTML=list.length?list.map(careRow).join(''):empty('routines','Rien ici pour le moment.')});
  }
  var grpEdit=null,GEMO=['🚲','🚗','🧽','🏋️','🎮','🧵','🛠️','🧯','📦','🧼','🐱','🎹','🖥️','🌻'];
  /* ---- Onglet « Test » : accueil en raccourcis (une phrase + des tuiles qui ouvrent chaque espace) ---- */
  /* Vue simple (raccourcis) ou détaillée (toutes les cartes) : choix gardé sur chaque appareil */
  var VIEW=lsGet('maison-view');if(VIEW!=='simple'&&VIEW!=='detail')VIEW=matchMedia('(min-width:900px) and (orientation:landscape)').matches?'detail':'simple';
  function setView(v){VIEW=v==='detail'?'detail':'simple';lsSet('maison-view',VIEW);document.body.setAttribute('data-view',VIEW);
    var tg=$('viewtg');if(tg){var toD=VIEW==='simple',lab=toD?'Passer à la vue détaillée':'Passer à la vue simple';tg.setAttribute('aria-label',lab);tg.title=lab;
      tg.setAttribute('data-to',toD?'detail':'simple');tg.innerHTML=(toD?'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/></svg>'
        :'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="7" rx="2.5"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/></svg>')+'<span>'+(toD?'Détails':'Simple')+'</span>'}
    renderHub();fitTodo();window.scrollTo(0,0)}
  var agOpen=false;
  function agendaPanel(){var nt=$('trip-next'),cl=$('l-cal');
    return '<div class="panel ag"><div class="pj-title">📅 Agenda</div>'+(nt&&!nt.hidden?nt.outerHTML.replace(' id="trip-next"',''):'')+'<div class="ag-list">'+(cl?cl.innerHTML:'')+'</div>'+
      '<div class="prow"><button class="lnk" data-act="ag-detail">Voir la vue détaillée</button><a class="btn ghost" href="https://calendar.google.com/calendar/u/0/r/week" target="_blank" rel="noopener noreferrer" data-close>Google Agenda ↗</a></div></div>'}
  function renderHub(){renderHub3()}
  /* ---- Onglet « Test » : vue simple v2 — une grande carte « Aujourd'hui » (quête, 3 choses, vacances) + un dock de raccourcis ---- */
  /* Les quêtes principales (3 au maximum) ; une période facultative limite leur présence sur l'accueil */
  function qStarted(o){return !o.qfrom||iso(new Date())>=o.qfrom}
  function qExpired(o){return !!(o.quntil&&iso(new Date())>o.quntil)}
  function qPeriod(o){if(o.qfrom&&!qStarted(o))return '⏳ à partir du '+fmtDay(o.qfrom);if(o.quntil&&!qExpired(o))return '📅 jusqu\'au '+fmtDay(o.quntil);if(o.source==='claude-connector'&&o.dueDate&&o.status!=='done')return '📅 avant le '+fmtDay(o.dueDate,{day:'numeric',month:'short',year:'numeric'});return ''}
  function qPaused(o){return !!o.paused}
  /* mise de côté : en pause, ou dont la date de début n'est pas encore arrivée */
  function qIdle(o){return qPaused(o)||!qStarted(o)}
  function mains3(){return S.projects.filter(function(p){return p.main&&p.status!=='done'&&!qPaused(p)&&qStarted(p)&&!qExpired(p)}).slice(0,3)}
  function dueList(){var R={r:0,o:1};return S.routines.map(function(r){return {r:r,st:careState(r)}}).filter(isDue).sort(function(a,b){return R[a.st.c]-R[b.st.c]})}
  /* Kimchi réagit au moment, à la météo et au voyage — pas aux choses à faire (elles sont juste en dessous) */
  /* Vue simple : une carte « Aujourd'hui » (prochainement, à faire, quête principale, vacances) + 6 raccourcis */
  /* ---- Onglet Test : accueil « scène » — Kimchi dans un décor qui suit l'heure et la météo, une jauge arc-en-ciel, puis 4 lignes ---- */
  function sceneMood(weather, forecast){var h=forecast?12:new Date().getHours(),c=weather&&weather.cond,night=weather?weather.isDay===false:(h>=20||h<7);
    if(c==='rain'||c==='storm')return night?'night rain':'rain';if(c==='snow')return 'snow';
    if(night)return 'night';if(c==='cloudy'||c==='fog')return 'grey';if(h>=18)return 'dusk';return 'day'}
  /* Décor de la carte : soleil, nuages, pluie, neige ou étoiles selon la météo, et une colline pour Kimchi */
  function sceneDeco(mood){var d='';
    if(/night/.test(mood))d+='<circle cx="292" cy="40" r="15" fill="#FFF3C4"/><circle cx="299" cy="35" r="13" fill="#5A4BA8"/><g fill="#fff" opacity=".85"><circle cx="190" cy="26" r="1.6"/><circle cx="230" cy="58" r="1.2"/><circle cx="330" cy="76" r="1.4"/><circle cx="160" cy="70" r="1.1"/></g>';
    else if(mood==='day')d+='<circle cx="300" cy="44" r="26" fill="#FFD36E"/><circle cx="300" cy="44" r="38" fill="#FFD36E" opacity=".25"/>';
    else if(mood==='dusk')d+='<circle cx="300" cy="80" r="26" fill="#FFB27A" opacity=".9"/>';
    if(/rain|grey|snow/.test(mood)||mood==='day')d+='<g fill="#fff" opacity="'+(mood==='day'?'.85':'.95')+'"><ellipse cx="225" cy="52" rx="34" ry="13"/><ellipse cx="248" cy="44" rx="22" ry="14"/>'+(mood==='day'?'':'<ellipse cx="320" cy="70" rx="30" ry="12"/><ellipse cx="300" cy="64" rx="18" ry="11"/>')+'</g>';
    if(/rain/.test(mood))d+='<g stroke="#8FB4E8" stroke-width="2.4" stroke-linecap="round" class="sc-rain"><path d="M215 72l-4 10M235 74l-4 10M255 70l-4 10M305 86l-4 10M325 88l-4 10"/></g>';
    if(mood==='snow')d+='<g fill="#fff" class="sc-rain"><circle cx="215" cy="80" r="2.5"/><circle cx="240" cy="86" r="2.5"/><circle cx="300" cy="92" r="2.5"/><circle cx="322" cy="84" r="2.5"/></g>';
    d+='<ellipse cx="290" cy="232" rx="150" ry="46" fill="'+(/night/.test(mood)?'#3B3374':mood==='snow'?'#F4F6FB':'#BFE8C9')+'"/>';
    return '<svg class="sc-svg" viewBox="0 0 360 230" preserveAspectRatio="xMaxYMax slice" aria-hidden="true">'+d+'</svg>'}
  var weatherSlide=0, weatherDates=[null,null], weatherTouch=null, weatherMascots=[randomMascot(),randomMascot()];
  // Lundi de référence pour une garde à la maison.
  var childcareHomeMonday=Date.parse('2027-01-04T00:00:00Z');
  function childcareAtHome(date){
    if(!date)return null;
    var day=new Date(date+'T00:00:00Z');
    var weekday=day.getUTCDay();
    if(!weekday||weekday===6)return null;
    var atHome=weekday===3||weekday===4;
    if(weekday===1){
      atHome=(day.getTime()-childcareHomeMonday)%(14*86400000)===0;
    }
    return atHome;
  }
  function childcareBadge(atHome,label){
    if(atHome===null)return '';
    var icon=atHome?'🏠':'🛎️';
    return '<span class="sc-childcare-badge'+(atHome?' is-home':'')+'" title="'+label+'" aria-hidden="true">'+icon+
      '<img src="assets/charlie.png" alt="" class="sc-childcare-charlie"></span>';
  }
  function weatherCard(slide){
    var weather=slide===0?W:W&&W.auxerre;
    var days=weather&&weather.days||[], date=weatherDates[slide];
    var forecast=days.slice(1).find(function(day){return day.date===date});
    var selected=forecast||weather, hours=selected&&selected.hours||[];
    var noon=forecast&&hours.find(function(slot){return slot.hour===12});
    var shown=noon?Object.assign({},forecast,noon):selected;
    var mood=sceneMood(shown, forecast), c=shown&&shown.cond;
    var hr=forecast?12:new Date().getHours(), night=/night/.test(mood);
    var city=slide===1?'Auxerre':weather&&weather.city||'Météo locale';
    var t=function(n){return Number.isFinite(n)?Math.round(n)+'°':'—'};
    var dayName=function(value, long){
      return cap(new Date(value+'T12:00:00').toLocaleDateString('fr-FR',{weekday:long?'long':'short',day:'numeric',month:long?'long':undefined}));
    };
    var phraseMood=!shown||!shown.cond?'unknown':c==='storm'?'storm':c==='rain'?'rain':c==='snow'?'snow':c==='fog'?'fog':night?'night':c==='cloudy'?'cloudy':hr>=18?'dusk':c==='partly'?'partly':'sunny';
    var weatherMascot=weatherMascots[slide], title=mascotPhrase(weatherMascot,phraseMood);
    var heading=forecast?dayName(forecast.date,true)+' · Prévision à midi':days.length?"Aujourd’hui":'';
    var wx=shown&&shown.cond
      ?'<div class="sc-wx"><span class="sc-wic">'+wIcon(shown.cond,shown.isDay)+'</span><span class="sc-temp">'+t(shown.temp)+'</span><span class="sc-wl"><b>'+esc(shown.label)+'</b>'+esc(city)+' · '+t(shown.low)+' / '+t(shown.high)+'</span></div>'
      :'<div class="sc-wx"><span class="sc-wl"><b>'+esc(city)+'</b>Météo indisponible</span></div>';
    var h='<div class="sc-weather-expanded"><section class="scene '+mood+'" aria-label="'+esc('Météo : '+city)+'">'+sceneDeco(mood)+
      '<div class="sc-weather-detail" aria-live="polite">'+(heading?'<span class="sc-weather-date">'+esc(heading)+'</span>':'')+wx+'</div>'+
      '<div class="sc-txt"><h2>'+esc(title)+'</h2></div><img class="sc-k" src="'+esc(weatherMascot.image)+'" alt="'+esc(weatherMascot.name)+'"></section>';
    if(hours.length){
      h+='<ul class="sc-weather-hours" aria-label="Prévisions horaires">'+hours.map(function(slot){
        var time=slot.hour+' h', label=time+', '+slot.label+', '+t(slot.temp);
        return '<li aria-label="'+esc(label)+'"><span>'+time+'</span>'+wIcon(slot.cond,slot.isDay)+'<b>'+t(slot.temp)+'</b></li>';
      }).join('')+'</ul>';
    }
    h+='</div>';
    if(days.length>1){
      h+='<div class="sc-weather-days" role="group" aria-label="Prévisions par jour">'+days.map(function(day,i){
        var label=i===0?"Aujourd’hui":dayName(day.date,false);
        var active=i===0?!forecast:forecast===day;
        var atHome=childcareAtHome(day.date);
        var childcareLabel=atHome===null?'':atHome?'Garde à la maison':'Garde chez la co-famille';
        return '<button type="button" data-act="weather-day" data-id="'+(i===0?'':esc(day.date))+'" aria-pressed="'+active+'" aria-label="'+esc(label+', '+day.label+', minimum '+t(day.low)+', maximum '+t(day.high)+(childcareLabel?', '+childcareLabel:''))+'">'+
          '<span>'+esc(label)+'</span>'+wIcon(day.cond,day.isDay)+'<span>'+t(day.low)+' / <b>'+t(day.high)+'</b></span>'+childcareBadge(atHome,childcareLabel)+'</button>';
      }).join('')+'</div>';
    }
    return h;
  }
  function weatherSlider(){
    var names=W&&Object.prototype.hasOwnProperty.call(W,'auxerre')?[W.city||'Météo locale','Auxerre']:[];
    if(!names.length)weatherSlide=0;
    var panels=(names.length?names:['']).map(function(_,i){
      return '<div class="sc-weather-slide"'+(i===weatherSlide?'':' inert')+'>'+weatherCard(i)+'</div>';
    }).join('');
    var dots=names.map(function(name,i){
      return '<button type="button" data-act="weather-city" data-id="'+i+'" aria-label="'+esc(name)+'" aria-pressed="'+(weatherSlide===i)+'"></button>';
    }).join('');
    return '<div id="weather-slider"><div class="sc-weather-window"><div class="sc-weather-track" data-slide="'+weatherSlide+'">'+panels+'</div></div>'+
      (dots?'<div class="sc-weather-dots" role="group" aria-label="Lieux météo">'+dots+'</div>':'')+'</div>';
  }
  function setWeatherSlide(next){
    var panel=$('weather-slider');
    if(!panel||next===weatherSlide)return;
    var track=panel.querySelector('.sc-weather-track'), dots=panel.querySelectorAll('[data-act="weather-city"]');
    if(!dots[next])return;
    if(track.children[weatherSlide].contains(document.activeElement))dots[next].focus({preventScroll:true});
    weatherSlide=next;
    track.dataset.slide=next;
    Array.from(track.children).forEach(function(slide,i){slide.inert=i!==next});
    dots.forEach(function(dot,i){dot.setAttribute('aria-pressed',String(i===next))});
  }
  function renderHub3(){var el=$('hub3');if(!el||TAB!=='home'||VIEW!=='simple')return;
    var due=dueList(),nt=nextTrip(),ts=nt&&tripState(nt);
    var h=weatherSlider();
    /* En ce moment : prochain événement, missions maison, quête principale, voyage */
    var rows='';
    mains3().forEach(function(m){var ss=m.steps||[],dn=ss.filter(function(x){return x.done}).length,id=esc(m.id);
      rows+='<div class="sc-card"><button class="sc-row in" data-act="hub-go" data-v="quetes"><span class="sc-ic">📌</span><span class="sc-m"><span class="sc-t">'+esc(m.title)+'</span><span class="sc-s">Quête principale'+(ss.length?' · '+dn+'/'+ss.length:'')+'</span>'+(ss.length?'<span class="sc-bar"><i style="width:'+Math.round(dn/ss.length*100)+'%"></i></span>':'')+'</span><span class="sc-go" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12h13M13 6l6 6-6 6"/></svg></span></button>'+
        (ss.length?'<ul class="sc-list">'+ss.map(function(x,i){return '<li class="tq-step'+(x.done?' done':'')+'"><button class="chk" data-act="ps" data-id="'+id+'" data-i="'+i+'" aria-label="'+(x.done?'Décocher : ':'Terminer : ')+esc(x.t)+'">'+CHECK+'</button><button class="tq-st" data-act="proj-open" data-id="'+id+'">'+esc(x.t)+'</button></li>'}).join('')+'</ul>':'')+'</div>'});
    var qH=rows;rows='';
    if(cal.status==='ok'){var now=new Date(),e=cal.events.filter(function(x){return x&&HID.indexOf(x.id)<0}).map(function(x){return {e:x,i:evInfo(x)}}).filter(function(x){return x.i&&x.i.n>=0&&(x.i.n>0||x.i.allDay||x.i.d>now)})[0];
      if(e)rows+='<button class="sc-ev" data-act="hub-go" data-v="agenda"><span class="k2-evd"><b>'+e.i.d.getDate()+'</b>'+esc(e.i.d.toLocaleDateString('fr-FR',{month:'short'}).replace('.',''))+'</span><span class="k2-evm"><span class="k2-evt">'+esc(eventTitle(e.e,'Événement'))+'</span><span class="k2-evs">'+esc(cap(e.i.n===0?"aujourd'hui":e.i.n===1?'demain':e.i.d.toLocaleDateString('fr-FR',{weekday:'long'})))+(e.i.allDay?'':' · '+e.i.d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'}))+'</span></span></button>'}
    var evH=rows;rows='';
    if(nt){var da=departAt(nt),cd=ts.k==='now'?'<span class="k2-now">🌴 En vacances · jour '+ts.day+' sur '+ts.tot+'</span>':ts.n===0?'<span class="k2-now">🎉 C\'est aujourd\'hui !</span>':da?'<span class="flap" role="timer" data-cd="'+da.d.getTime()+'">'+flapInner(da.d-Date.now())+'</span>':'<span class="k2-now">J-'+ts.n+'</span>';
      rows+='<button class="sc-trip" data-act="hub-go" data-v="voyage"><span class="sc-tl">'+esc(tEmo(nt)+' '+nt.title)+(ts.k==='soon'&&ts.n>0?' dans':'')+'</span>'+cd+'</button>'}
    var trH=rows;rows='';
    var mdn=S.routines.filter(function(r){return r.lastDone===iso(new Date())}).length;
    rows+='<div class="sc-card"><button class="sc-row in" data-act="hub-go" data-v="todo"><span class="sc-ic">🧹'+(due.length?'<b class="sc-badge">'+due.length+'</b>':'')+'</span><span class="sc-m"><span class="sc-t">Missions maison</span>'+(mdn?'<span class="sc-s sc-win"><span class="sc-paws" aria-hidden="true">'+new Array(Math.min(mdn,5)+1).join('🐾')+'</span>'+mdn+(mdn>1?' faites':' faite')+' aujourd\'hui, bravo !</span>':due.length?'<span class="sc-s">'+due.length+(due.length>1?' petites choses':' petite chose')+', quand tu veux</span>':'')+'</span><span class="sc-go" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12h13M13 6l6 6-6 6"/></svg></span></button>'+
      (due.length?'<ul class="sc-list">'+due.map(function(x){var r=x.r;return '<li class="sc-mi">'+careChk(r)+'<button class="tq-st" data-act="care-open" data-id="'+esc(r.id)+'">'+(r.emoji?esc(r.emoji)+' ':'')+esc(r.title)+'</button></li>'}).join('')+'</ul>':'<p class="sc-ok">Tout est fait ✨</p>')+'</div>';
    /* Ordre : agenda, missions maison, quête principale, vacances ; la semaine du départ et pendant le voyage, les vacances remontent sous l'agenda */
    var trUp=ts&&(ts.k==='now'||(ts.k==='soon'&&ts.n<=7));
    rows=trUp?evH+trH+rows+qH:evH+rows+qH+trH;
    h+='<div class="sc-sec">En ce moment</div><div class="sc-rows">'+rows+'</div>';
    h+='<button class="viewbot" type="button" data-act="view-toggle">Passer à la vue détaillée</button>';
    el.innerHTML=h}
  /* ---- Onglet Agenda : ce qui va se passer dans les prochains jours et semaines ---- */
  var agSel=null,agHidden=new Set(),agSearchSeq=0;
  var agSearch={open:false,month:new Date(new Date().getFullYear(),new Date().getMonth(),1),from:'',to:'',status:'idle',events:[],calendars:[]};
  var agCreate={open:false,status:'idle',error:'',dateField:'',month:new Date(new Date().getFullYear(),new Date().getMonth(),1),title:'',calendarId:'',start:'',end:'',allDay:false,startHour:'',startMinute:'',endHour:'',endMinute:''};
  function agTone(name){var n=nrm(name);return n.indexOf('jupiter')>=0?'jupiter':n.indexOf('pierre')>=0?'pierre':n.indexOf('perso')>=0?'perso':'other'}
  function agSearchLabel(){
    if(!agSearch.from)return 'Choisis une date ou une période';
    var a=fmtDay(agSearch.from,{day:'numeric',month:'long',year:'numeric'});
    return agSearch.to?a+' → '+fmtDay(agSearch.to,{day:'numeric',month:'long',year:'numeric'}):a;
  }
  function agSearchResults(){
    if(agSearch.status==='loading')return '<div class="ag-search-state" role="status"><span class="ag-spinner" aria-hidden="true"></span><b>Recherche dans les agendas…</b></div>';
    if(agSearch.status==='error')return '<div class="ag-search-state error" role="alert"><b>La recherche n’a pas abouti.</b><span>Vérifie la connexion puis réessaie.</span></div>';
    if(agSearch.status!=='done')return '';
    if(!agSearch.events.length)return '<div class="ag-search-state empty" role="status"><span aria-hidden="true">✓</span><b>Aucun événement prévu encore '+(agSearch.to?'sur ces dates.':'à cette date.')+'</b></div>';
    var names=new Map((agSearch.calendars||[]).map(function(c){return [c.id,c.name]}));
    var groups=new Map();
    agSearch.events.forEach(function(event){var info=evInfo(event);if(!info)return;var key=iso(info.d),list=groups.get(key)||[];list.push({event:event,info:info});groups.set(key,list)});
    var rows='';groups.forEach(function(list,date){rows+='<section class="ag-search-day"><h4>'+esc(cap(parse(date).toLocaleDateString('fr-FR',{weekday:'long',day:'numeric',month:'long'})))+'</h4>'+list.map(function(x){
      var calendarNames=(x.event.calendars||[]).map(function(id){return names.get(id)}).filter(Boolean),calendar=calendarNames.join(' · ');
      return '<article class="ag-search-event ag-tone-'+agTone(calendarNames[0]||'')+'"><span class="ag-search-time">'+(x.info.allDay?'Journée':esc(x.info.d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})))+'</span><span><b>'+esc(eventTitle(x.event,'Sans titre'))+'</b>'+(calendar?'<small>'+esc(calendar)+'</small>':'')+'</span></article>'}).join('')+'</section>'});
    return '<div class="ag-search-results" role="status"><div class="ag-search-count">'+agSearch.events.length+' événement'+(agSearch.events.length>1?'s':'')+' trouvé'+(agSearch.events.length>1?'s':'')+'</div>'+rows+'</div>';
  }
  function agSearchPanel(){
    if(!agSearch.open)return '';
    var selected=agSearch.from?'<div class="ag-search-choice"><span>'+esc(agSearchLabel())+'</span><button type="button" data-act="ag-search-clear" aria-label="Effacer les dates">×</button></div>':'<p class="ag-search-help">Choisis un jour, ou touche un second jour pour définir une période.</p>';
    return '<section class="ag-search-panel" aria-label="Rechercher des événements"><div class="ag-search-panel-head"><div><b>Rechercher une date</b><span>Dans tous les Google Agendas</span></div><button type="button" class="ag-search-close" data-act="ag-search-close" aria-label="Fermer la recherche">×</button></div>'+rangeCal(agSearch.from,agSearch.to,agSearch.month,'ag-search','')+selected+
      '<button type="button" class="btn ag-search-submit" data-act="ag-search-run"'+(!agSearch.from||agSearch.status==='loading'?' disabled':'')+'><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="M16 16l4 4"/></svg>Rechercher</button>'+agSearchResults()+'</section>';
  }
  function runAgendaSearch(){
    if(!agSearch.from)return;var seq=++agSearchSeq;
    agSearch.status='loading';agSearch.events=[];renderAgenda();
    api('agendaSearch',{from:agSearch.from,to:agSearch.to||agSearch.from}).then(function(result){if(seq!==agSearchSeq)return;agSearch.status='done';agSearch.events=result.events||[];agSearch.calendars=result.calendars||[];renderAgenda()}).catch(function(error){if(seq!==agSearchSeq)return;if(authFail(error))return;agSearch.status='error';renderAgenda()});
  }
  function agTimeSelect(name,value){
    var hours='',minutes='';
    for(var h=0;h<24;h++)hours+='<option value="'+pad(h)+'"'+(pad(h)===value.slice(0,2)?' selected':'')+'>'+pad(h)+'</option>';
    for(var m=0;m<60;m+=5)minutes+='<option value="'+pad(m)+'"'+(pad(m)===value.slice(3)?' selected':'')+'>'+pad(m)+'</option>';
    return '<fieldset class="ag-create-time" aria-label="Horaire de '+(name==='start'?'début':'fin')+'"><label><span>Heure</span><select name="'+name+'Hour">'+hours+'</select></label><span aria-hidden="true">:</span><label><span>Minute</span><select name="'+name+'Minute">'+minutes+'</select></label></fieldset>';
  }
  function resetAgCreate(){
    var now=new Date();now.setSeconds(0,0);now.setMinutes(Math.ceil(now.getMinutes()/5)*5);var later=new Date(now.getTime()+36e5);
    agCreate.status='idle';agCreate.error='';agCreate.dateField='';agCreate.month=new Date(now.getFullYear(),now.getMonth(),1);agCreate.title='';agCreate.calendarId=(cal.calendars&&cal.calendars[0]||{}).id||'';agCreate.start=iso(now);agCreate.end=iso(later);agCreate.allDay=false;agCreate.startHour=pad(now.getHours());agCreate.startMinute=pad(now.getMinutes());agCreate.endHour=pad(later.getHours());agCreate.endMinute=pad(later.getMinutes());
  }
  function agCreateDateLabel(date){return date?cap(fmtDay(date,{weekday:'short',day:'numeric',month:'long'})):'Choisir une date'}
  function agCreatePanel(){
    if(!agCreate.open)return '';
    var choices=(cal.calendars||[]).map(function(c){return '<label class="ag-create-calendar ag-tone-'+agTone(c.name)+'"><input type="radio" name="calendarId" value="'+esc(c.id)+'" data-ag-create="calendarId"'+(c.id===agCreate.calendarId?' checked':'')+'><span>'+esc(c.name)+'</span></label>'}).join('');
    return '<section class="ag-search-panel ag-create-panel" aria-label="Ajouter un événement"><div class="ag-search-panel-head"><div><b>Ajouter un événement</b><span>Dans le Google Agenda de ton choix</span></div><button type="button" class="ag-search-close" data-act="ag-create-close" aria-label="Fermer l’ajout">×</button></div><form id="ag-create-form" class="ag-create-form">'+
      '<label class="ag-create-field"><span>Titre de l’événement</span><input name="title" data-ag-create="title" value="'+esc(agCreate.title)+'" maxlength="120" required autocomplete="off" placeholder="Ex. Rendez-vous vétérinaire"></label>'+
      '<fieldset class="ag-create-calendars"><legend>Google Agenda</legend><div>'+choices+'</div></fieldset>'+
      '<button type="button" class="ag-create-allday" data-act="ag-create-allday" aria-pressed="'+agCreate.allDay+'"><span aria-hidden="true"></span>Toute la journée</button>'+
      '<div class="ag-create-dates"><section class="ag-create-bound"><b>Début</b><button type="button" class="ag-create-date" data-act="ag-create-date-toggle" data-field="start" aria-label="Date de début" aria-expanded="'+(agCreate.dateField==='start')+'"><strong>'+esc(agCreateDateLabel(agCreate.start))+'</strong></button>'+(agCreate.allDay?'':agTimeSelect('start',agCreate.startHour+':'+agCreate.startMinute))+'</section><section class="ag-create-bound"><b>Fin</b><div class="ag-create-date-wrap"><button type="button" class="ag-create-date" data-act="ag-create-date-toggle" data-field="end" aria-label="Date de fin" aria-expanded="'+(agCreate.dateField==='end')+'"><strong>'+esc(agCreateDateLabel(agCreate.end))+'</strong></button><div class="ag-create-shortcuts" aria-label="Raccourcis de durée de fin">'+(agCreate.allDay?'<button type="button" data-act="ag-create-duration" data-days="1">1J</button><button type="button" data-act="ag-create-duration" data-days="2">2J</button><button type="button" data-act="ag-create-duration" data-days="3">3J</button>':'<button type="button" data-act="ag-create-duration" data-hours="1">1H</button><button type="button" data-act="ag-create-duration" data-hours="2">2H</button><button type="button" data-act="ag-create-duration" data-hours="3">3H</button><button type="button" data-act="ag-create-duration" data-hours="8">8H</button>')+'</div></div>'+(agCreate.allDay?'':agTimeSelect('end',agCreate.endHour+':'+agCreate.endMinute))+'</section></div>'+
      (agCreate.dateField?rangeCal(agCreate.dateField==='start'?agCreate.start:agCreate.end,'',agCreate.month,'ag-create-date',''):'')+
      (agCreate.error?'<p class="ag-create-error" role="alert">'+esc(agCreate.error)+'</p>':'')+
      '<button type="submit" class="btn ag-search-submit"'+(agCreate.status==='loading'?' disabled':'')+'>'+(agCreate.status==='loading'?'<span class="ag-spinner" aria-hidden="true"></span>Ajout en cours…':'Ajouter l’événement')+'</button></form></section>';
  }
  function renderAgenda(){var el=$('agtab');if(!el||TAB!=='agenda')return;
    var t0d=t0(),items=[],now=new Date();
    var calendars=cal.calendars||[],focused=document.activeElement,focusId=focused&&el.contains(focused)?focused.getAttribute('data-calendar'):null;
    var tones=new Map(calendars.map(function(c){return [c.id,agTone(c.name)]}));
    var filters=calendars.map(function(c){var on=!agHidden.has(c.id);return '<button type="button" class="ag-filter ag-tone-'+agTone(c.name)+'" data-act="ag-filter" data-calendar="'+esc(c.id)+'" aria-pressed="'+on+'" title="'+(on?'Masquer ':'Afficher ')+esc(c.name)+'">'+esc(c.name)+'</button>'}).join('');
    if(cal.status==='ok')cal.events.forEach(function(e){if(!e||isMultiDayAgendaTrip(e)||HID.indexOf(e.id)>=0||(e.calendars&&e.calendars.every(function(id){return agHidden.has(id)})))return;var i=evInfo(e);if(!i||i.n<0)return;if(i.n===0&&!i.allDay&&i.d<now&&now-i.d>3*36e5)return;
      var visibleCalendar=(e.calendars||[]).filter(function(id){return !agHidden.has(id)})[0];
      items.push({n:i.n,k:i.allDay?'':i.d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'}),t:eventTitle(e,'Sans titre'),id:e.id,type:'ev',tone:tones.get(visibleCalendar)||'other'})});
    trips().forEach(function(t){var sp=tripSpan(t);if(!sp.s)return;var a=diff(sp.s),b=sp.e?diff(sp.e):a;
      if(a>=0&&a<=60)items.push({n:a,k:hPart(t.start),t:'Départ · '+t.title,em:tEmo(t),id:t.id,type:'trip'});
      if(b>=0&&b<=60&&b!==a)items.push({n:b,k:hPart(t.end),t:'Retour · '+t.title,em:'🏠',id:t.id,type:'trip'})});
    items.sort(function(x,y){return x.n-y.n||((x.k||'00:00')<(y.k||'00:00')?-1:1)});
    /* Semaine par semaine, du lundi au dimanche : cette semaine, semaine prochaine, semaine d'après, puis les suivantes si besoin */
    var dow=(new Date(t0d).getDay()+6)%7,wOf=function(n){return Math.floor((n+dow)/7)};
    var monday=function(w){var d=new Date(t0d);d.setDate(d.getDate()-dow+7*w);return d};
    var wName=function(w){return w===0?'Cette semaine':w===1?'Semaine prochaine':w===2?'Semaine d\'après':'Semaine du '+monday(w).toLocaleDateString('fr-FR',{day:'numeric',month:'long'})};
    var wRange=function(w){var a=monday(w),b=new Date(a);b.setDate(b.getDate()+6);var f=function(d,m){return d.toLocaleDateString('fr-FR',m?{day:'numeric',month:'short'}:{day:'numeric'}).replace('.','')};
      return 'lun. '+f(a,a.getMonth()!==b.getMonth())+' → dim. '+f(b,true)};
    var maxW=items.length?wOf(items[items.length-1].n):0,body='';
    for(var w=0;w<=Math.max(2,maxW);w++){var L=items.filter(function(x){return wOf(x.n)===w});if(w>2&&!L.length)continue;
      body+='<section class="ag-g'+(w===0?' now':'')+'"><h3>'+esc(wName(w))+'<small>'+esc(wRange(w))+'</small></h3>'+(L.length?L.map(function(x){
        var d=new Date(t0d);d.setDate(d.getDate()+x.n);var day=x.n===0?'Aujourd\'hui':x.n===1?'Demain':cap(d.toLocaleDateString('fr-FR',{weekday:'short',day:'numeric'}).replace('.',''));
        var k='<span class="ag-k'+(x.n===0?' td':'')+'"><b>'+esc(day)+'</b>'+(x.k?esc(x.k):'Journée')+'</span>';
        return x.type==='trip'?'<button class="ag-it trip" data-act="trip-open" data-id="'+esc(x.id)+'">'+k+'<span class="ag-t">'+esc(x.em+' '+x.t)+'</span></button>'
          :'<div class="ag-it ag-tone-'+x.tone+'" role="button" tabindex="0" data-act="ev-edit" data-id="'+esc(x.id)+'">'+k+'<span class="ag-t">'+esc(x.t)+'</span><button class="evx" data-act="ev-delete" data-id="'+esc(x.id)+'" aria-label="Supprimer définitivement" title="Supprimer">×</button></div>'}).join('')
        :'<p class="ag-none">'+(cal.status==='ok'?'Rien de prévu 🐾':cal.status==='loading'?'Chargement…':'—')+'</p>')+'</section>'}
    if(cal.status!=='ok'&&cal.status!=='loading')body='<p class="empty">L\'agenda ne répond pas pour le moment.</p>'+body;
    var nHid=cal.status==='ok'?cal.events.filter(function(e){return e&&HID.indexOf(e.id)>=0}).length:0;
    var searchButton='<div class="ag-tools"><button type="button" class="ag-search-toggle ag-create-toggle" data-act="ag-create-toggle" aria-expanded="'+agCreate.open+'" aria-label="Ajouter un événement"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button><button type="button" class="ag-search-toggle" data-act="ag-search-toggle" aria-expanded="'+agSearch.open+'"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="M16 16l4 4"/></svg><span>Rechercher une date</span></button></div>';
    /* La recherche est un mode dédié : la chronologie courante ne doit pas concurrencer
       visuellement les résultats de la période choisie. */
    if(agSearch.open){el.innerHTML=searchButton+agSearchPanel();return}
    if(agCreate.open){el.innerHTML=searchButton+agCreatePanel();return}
    el.innerHTML=searchButton+agSearchPanel()+(filters?'<div class="ag-filters" role="group" aria-label="Agendas synchronisés">'+filters+'</div>':'')+'<div class="ag-list">'+body+'</div>'+(nHid?'<button class="lnk ag-hid" data-act="ag-hid">'+nHid+' événement'+(nHid>1?'s':'')+' masqué'+(nHid>1?'s':'')+' · tout réafficher</button>':'')+
      '<a class="ag-gc" href="https://calendar.google.com/calendar/u/0/r/week" target="_blank" rel="noopener noreferrer">Ouvrir Google Agenda ↗</a>';
    if(focusId!==null)Array.prototype.some.call(el.querySelectorAll('[data-calendar]'),function(button){if(button.getAttribute('data-calendar')!==focusId)return false;button.focus({preventScroll:true});return true});
  }
  /* Petite fête quand on coche la dernière chose du jour */
  function celebrate(){[].forEach.call(document.querySelectorAll('.k2,.sc-k'),function(k){k.classList.remove('jump');void k.offsetWidth;k.classList.add('jump')});
    if(matchMedia('(prefers-reduced-motion:reduce)').matches)return;
    var box=document.createElement('div');box.className='confetti';box.setAttribute('aria-hidden','true');
    var C=['#8D7BF0','#FF9E73','#52C496','#FFC857','#B9AEF5'];
    for(var i=0;i<28;i++){var p=document.createElement('i');p.style.left=(5+Math.random()*90)+'%';p.style.background=C[i%C.length];p.style.animationDelay=(Math.random()*.25)+'s';p.style.transform='rotate('+(Math.random()*360)+'deg)';box.appendChild(p)}
    document.body.appendChild(box);setTimeout(function(){box.remove()},1800)}
  /* Raccourcis : chaque tuile ouvre directement l'espace voulu */
  function hubGo(v){
    if(v==='courses'){cview(true,true)}
    else if(v==='todo'){setTab('maison')}
    else if(v==='voyage'){setTab('voyage')}
    else if(v==='quetes'){setTab('quetes')}
    else if(v==='wish'){setTab('courses');setTimeout(function(){var w=document.querySelector('.s-wish');if(w)w.scrollIntoView({block:'start',behavior:'smooth'})},60)}
    else if(v==='agenda'){setTab('agenda')}}
  /* Routines : checklist globale de tout ce qui est en retard (rouge) ou bientôt dû (orange) */
  function renderTodoAll(){var el=$('l-todoall');if(!el)return;
    var R={r:0,o:1},GL={Joey:'Joey',Charlie:'Charlie',Justine:'Justine',Plantes:'Plantes',Maison:'Maison'};
    var L=S.routines.map(function(r){return {r:r,st:careState(r)}}).filter(isDue)
      .sort(function(a,b){if(R[a.st.c]!==R[b.st.c])return R[a.st.c]-R[b.st.c];return (a.r.lastDone||'')<(b.r.lastDone||'')?-1:1});
    var td=iso(new Date()),dn=S.routines.filter(function(r){return r.lastDone===td}).length,c=$('ta-count');if(c)c.textContent=dn?dn+'/'+(L.length+dn):'';   /* jamais « 0/N » */
    el.innerHTML=L.length?L.map(function(x){var r=x.r;return '<div class="tarow '+x.st.c+'">'+careChk(r)+
      '<div class="main" role="button" tabindex="0" data-act="care-open" data-id="'+esc(r.id)+'"><span class="t">'+(r.emoji?esc(r.emoji)+' ':'')+esc(r.title)+'</span><span class="sub">'+esc((GL[r.group]||r.group||'Maison')+(x.st.txt?' · '+x.st.txt:''))+'</span></div></div>'}).join('')
      :'<p class="empty">'+(loaded.routines?'Tout est à jour ✨':'Chargement…')+'</p>'}
  function setDate(id,val){
    var r=find('routines',id);if(!r)return;
    upd('routines',id,{lastDone:val||null,hasPrev:true,prevDone:r.lastDone||null,prevForce:r.forceColor||null,prevCustom:r.customText||null,forceColor:null,customText:null,snoozeUntil:null});
  }
  function undoDate(id){
    var r=find('routines',id);if(!r)return;
    upd('routines',id,{lastDone:r.prevDone||null,forceColor:r.prevForce||null,customText:r.prevCustom||null,hasPrev:false});
  }
  function delDoc(key,id){S[key]=S[key].filter(function(x){return x.id!==id});render();return shDel(key,id)}
  var lastDel=null,toastT=null;
  function hideToast(){clearTimeout(toastT);var el=$('toast');if(el){el.hidden=true;el.innerHTML=''}}
  /* Modification annulable : bouton « Annuler » quelques secondes */
  var lastUpd=null;
  function snap(key,id,fields){var it=find(key,id);if(!it)return null;var o={};fields.forEach(function(k){o[k]=it[k]===undefined?null:JSON.parse(JSON.stringify(it[k]))});return o}
  function offerUndo(key,id,prev,label){
    if(!prev)return;lastUpd={key:key,id:id,prev:prev};var el=$('toast');if(!el)return;
    el.innerHTML='<span>'+esc(label)+'</span><button type="button" data-act="undo-upd">Annuler</button>';el.hidden=false;
    clearTimeout(toastT);toastT=setTimeout(function(){lastUpd=null;hideToast()},6000);
  }
  function updUndo(key,id,data,label){var prev=snap(key,id,Object.keys(data));upd(key,id,data);offerUndo(key,id,prev,label)}
  function undoUpd(){if(!lastUpd)return;var u=lastUpd;lastUpd=null;hideToast();upd(u.key,u.id,u.prev)}
  function delUndo(key,id,label){
    var it=find(key,id);if(!it)return;
    lastDel={key:key,item:JSON.parse(JSON.stringify(it))};delDoc(key,id);
    var el=$('toast');if(!el)return;
    el.innerHTML='<span>'+esc(label)+'</span><button type="button" data-act="undo-del">Annuler</button>';el.hidden=false;
    clearTimeout(toastT);toastT=setTimeout(function(){lastDel=null;hideToast()},6000);
  }
  function restoreDel(){
    if(!lastDel)return;var k=lastDel.key,o=lastDel.item;lastDel=null;hideToast();
    if(!find(k,o.id)){S[k].push(o);render()}return shWrite(k,o);
  }
  function newId(){var a=new Uint8Array(6);crypto.getRandomValues(a);return 'g'+Date.now().toString(36)+Array.from(a,function(b){return (b%36).toString(36)}).join('')}
  function addDoc(key,data){
    data.createdAt=Date.now();var nid=newId();data.id=nid;
    if(key==='projects'){data.createdBy=KEY;data.visibility=data.visibility==='private'?'private':'household'}
    S[key].push(data);render();shWrite(key,data);return nid;
  }
  function newCare(grp,sp){var nr={title:sp.title||sp.emoji,emoji:sp.title?(sp.emoji||autoEmoji(sp.title)):'',autoIcon:!sp.emoji,group:grp,lastDone:null};
    if(grp==='Plantes'){nr.emoji=sp.emoji||'🪴';nr.everyN=7;nr.everyUnit='j';nr.verb='Arrosé'}return nr}
  function newProj(sp){return {title:sp.title||sp.emoji,emoji:sp.title?(sp.emoji||autoEmoji(sp.title)):'',autoIcon:!sp.emoji,prio:'med',status:'todo',steps:[]}}
  var showDone=lsGet('maison-show-done')==='1';
  function renderTodo(){
    var ae=document.activeElement;
    if(ae&&ae.hasAttribute&&ae.hasAttribute('data-stepinput')&&ae.value)return;
    if(ae&&ae.matches&&ae.matches('select.pr'))return;
    var list=S.projects.filter(function(o){return !o.main}).sort(function(a,b){
      if((a.status==='done')!==(b.status==='done'))return a.status==='done'?1:-1;
      var p=(PW[b.prio]||2)-(PW[a.prio]||2);if(p)return p;
      return (a.createdAt||0)-(b.createdAt||0)});
    var isFin=function(o){var ss=o.steps||[];return o.status==='done'||qExpired(o)||(ss.length&&ss.every(function(x){return x.done}))};
    var rowH=function(o){
      var st=o.steps||[],nx=st.filter(function(x){return !x.done})[0],fin=o.status==='done'||(st.length&&!nx);
      var dots=st.length?'<span class="dots" aria-label="'+st.filter(function(x){return x.done}).length+' sur '+st.length+'">'+st.map(function(x){return '<i'+(x.done?' class="on"':'')+'></i>'}).join('')+'</span>':'';
      var sub=fin?'✨ Terminé':nx?'<span class="nx">→ '+esc(nx.t)+'</span>':'Pas encore d\'étape';
      var p=PRIO[o.prio]?o.prio:'med';
      return '<div class="row projrow'+(fin?' done':'')+'" role="button" tabindex="0" aria-haspopup="dialog" data-act="proj-open" data-id="'+esc(o.id)+'">'+
        (o.emoji?'<span class="em" aria-hidden="true">'+esc(o.emoji)+'</span>':'<span class="dot"></span>')+
        '<div class="main"><span class="t">'+esc(o.title)+'</span><span class="sub">'+sub+'</span></div>'+
        prioBtn(o)+'</div>';
    };
    var act=list.filter(function(o){return !isFin(o)}),fin=list.filter(isFin);
    $('l-todo').innerHTML=(act.length?act.map(rowH).join(''):(fin.length?'<p class="empty">Tout est terminé ✨</p>':empty('projects','Une idée ? Ajoute-la ci-dessus.')))+
      (fin.length?'<button type="button" class="lnk donetog" data-act="done-tog" aria-expanded="'+showDone+'">'+(showDone?'▾':'▸')+' Terminées ('+fin.length+')</button>'+(showDone?fin.map(rowH).join(''):''):'');
    fitTodo();
  }
  function fitTodo(){
    var L=$('l-todo');if(!L)return;var rs=L.querySelectorAll('.projrow');
    L.style.overflowX='hidden';
    if(!matchMedia('(max-width:899px),(orientation:portrait)').matches){L.style.maxHeight='';L.style.overflowY='';return}
    if(rs.length>3){var r=rs[2];L.style.maxHeight=(r.offsetTop+r.offsetHeight+22)+'px';L.style.overflowY='auto'}
    else{L.style.maxHeight='';L.style.overflowY=''}
  }
  window.addEventListener('resize',fitTodo);
  if(document.fonts&&document.fonts.ready)document.fonts.ready.then(fitTodo);
  function projPanel(o){
    var st=o.status||'todo',ss=o.steps||[],done=ss.filter(function(x){return x.done}).length,pc=ss.length?Math.round(done/ss.length*100):0,id=esc(o.id);
    var sel=function(f,lab,opts,cur,full){return '<label class="qp-f'+(full?' full':'')+'"><span class="lab">'+lab+'</span><select class="in" data-field="'+f+'" aria-label="'+lab+'">'+opts.map(function(x){return '<option value="'+x[0]+'"'+(cur===x[0]?' selected':'')+'>'+esc(x[1])+'</option>'}).join('')+'</select></label>'};
    var us=String(o.notes||'').match(/https?:\/\/[^\s<>"']+/g)||[];
    return '<div class="panel pj qpage" data-id="'+id+'">'+
      '<header class="qp-head"><button class="sheet-x" type="button" data-act="sheet-close" aria-label="Retour">‹</button><span class="qp-tt">Quête</span>'+
        '<button type="button" class="qpz'+(o.paused?' on':'')+'" data-act="ppause" data-id="'+id+'" aria-pressed="'+(!!o.paused)+'" aria-label="'+(o.paused?'Reprendre la quête':'Mettre la quête en pause')+'">'+
          (o.paused?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6L19 12z"/></svg>'
                   :'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="5" width="4" height="14" rx="1.4"/><rect x="13" y="5" width="4" height="14" rx="1.4"/></svg>')+
          '<span>'+(o.paused?'En pause':'En cours')+'</span></button></header>'+
      iconField(o.emoji,'data-field="pname"',o.title,'Titre de la quête','data-act="ppick" data-id="'+id+'"',QEMO,o.emoji)+
      ((o.createdBy===KEY||!o.createdBy)?'<section class="qp-box qp-visibility"><div><b>'+(o.visibility==='private'?'👻 Quête fantôme':'🏠 Quête partagée')+'</b><span>'+(o.visibility==='private'?'Visible seulement par '+esc(PEOPLE[KEY]||'toi'):'Visible par '+esc(PEOPLE.p1||'Pierre')+' et '+esc(PEOPLE.p2||'Justine'))+'</span></div><button type="button" class="sw" role="switch" aria-checked="'+(o.visibility==='private')+'" aria-label="Quête fantôme" data-act="qprivate" data-id="'+id+'"></button></section>':'')+
      '<section class="qp-box"><div class="lab">Mini-quêtes'+(ss.length?' · '+done+'/'+ss.length:'')+'</div>'+
        (ss.length?'<div class="bar"><i style="width:'+pc+'%"></i></div>':'')+
        (ss.length?'<ul class="steps">'+ss.map(function(x,i){return '<li class="step'+(x.done?' done':'')+'"><button class="chk" data-act="ps" data-id="'+id+'" data-i="'+i+'" aria-label="Mini-quête : '+esc(x.t)+'">'+CHECK+'</button><button type="button" class="st-t" data-act="step-ren" data-id="'+id+'" data-i="'+i+'" title="Toucher pour renommer">'+esc(x.t)+'</button><button class="sx" data-act="sd" data-id="'+id+'" data-i="'+i+'" aria-label="Supprimer : '+esc(x.t)+'" title="Supprimer">×</button></li>'}).join('')+'</ul>':'')+
        '<form class="stepform" data-form="step" data-id="'+id+'"><input class="in" maxlength="120" data-stepinput required placeholder="Nouvelle mini-quête" aria-label="Nouvelle mini-quête"><button class="btn" type="submit">+</button></form></section>'+
      '<section class="qp-box"><div class="qp-grid">'+
        sel('pstatus','Avancement',[['todo','À faire'],['doing','En cours'],['done','Terminé']],st)+
        sel('pprio','Urgence',[['high','🔥 Urgent'],['med','⏳ Pas urgent'],['low','💡 Idée']],PRIO[o.prio]?o.prio:'med')+
        sel('pcat','Catégorie',QCATS.map(function(c){return [c[0],c[1]+' '+c[2]]}),qCat(o),true)+
        '<div class="qp-f full"><span class="lab">C\'est quand ?</span><div class="qdrow"><button type="button" class="in qdbtn'+(qCal===o.id?' open':'')+(qRangeTxt(o)?' set':'')+'" data-act="qcal" data-id="'+id+'" aria-expanded="'+(qCal===o.id)+'">'+(qRangeTxt(o)||'Choisir une date')+'</button>'+
          (o.qfrom||o.quntil?'<button type="button" class="sx" data-act="qdclear" data-id="'+id+'" aria-label="Effacer la période" title="Effacer">×</button>':'')+'</div>'+
          (qCal===o.id?qCalHtml(o):'')+'</div>'+
        '</div>'+
        '<div class="qp-sw"><span>📌 Quête principale</span><button type="button" class="sw" role="switch" aria-checked="'+(!!o.main)+'" aria-label="Quête principale" data-act="pmain" data-id="'+id+'"></button></div>'+'</section>'+
      '<section class="qp-box"><div class="lab">Liens et notes</div><textarea class="in notes" maxlength="2000" data-field="pnotes" rows="3" placeholder="" aria-label="Liens et notes">'+esc(o.notes||'')+'</textarea>'+
        (us.length?'<div class="nlinks">'+us.map(function(u){return '<a class="btn ghost" href="'+esc(u)+'" target="_blank" rel="noopener noreferrer">↗ '+esc(u.replace(/^https?:\/\/(www\.)?/,'').split('/')[0])+'</a>'}).join('')+'</div>':'')+'</section>'+
      '<footer class="qp-foot"><button class="btn ghost del" data-act="pdel" data-id="'+id+'">Supprimer</button><button class="btn valid" data-act="proj-save" data-id="'+id+'">Valider</button></footer></div>';
  }

  /* Page dédiée aux quêtes (plein écran) */
  /* Deux formes de carte : compacte dans les listes (voir et cocher), complète pour
     les quêtes principales mises en avant (c'est là qu'on travaille). */
  function qHead(o,fin,chk){
    var id=esc(o.id);
    return (qPaused(o)&&!fin?'<div class="qc-main qc-zz">💤 En pause</div>':o.main?'<div class="qc-main">📌 Quête principale</div>':'')+
      '<div class="qc-h"><span class="em" aria-hidden="true">'+esc(o.emoji||'✨')+'</span><button class="qc-t" data-act="proj-open" data-id="'+id+'">'+esc(o.title)+'</button>'+(o.visibility==='private'?'<span class="qghost-mark" title="Visible seulement par toi" aria-label="Quête fantôme">👻</span>':'')+prioBtn(o)+(chk?'<button class="chk qc-chk'+(fin?' on':'')+'" data-act="pset" data-id="'+id+'" data-f="status" data-v="'+(fin?'todo':'done')+'" aria-label="'+(fin?'Rouvrir : ':'Terminer : ')+esc(o.title)+'">'+CHECK+'</button>':'')+'</div>'+
      (qPeriod(o)?'<div class="qc-when">'+qPeriod(o)+'</div>':'');
  }
  function qMini(o){
    var ss=o.steps||[],done=ss.filter(function(x){return x.done}).length,pc=ss.length?Math.round(done/ss.length*100):0,id=esc(o.id);
    var fin=o.status==='done'||(ss.length&&done===ss.length)||qExpired(o),nx=-1;
    for(var i=0;i<ss.length;i++)if(!ss[i].done){nx=i;break}
    return '<article class="qcard compact'+(fin?' done':'')+(o.main?' main':'')+(qIdle(o)&&!fin?' idle':'')+'">'+
      qHead(o,fin,fin||!ss.length)+
      (ss.length?'<div class="qc-prog"><div class="bar"><i style="width:'+pc+'%"></i></div>'+(done?'<span>'+done+'/'+ss.length+'</span>':'')+'</div>':'')+
      (nx>=0?'<ul class="steps"><li class="step"><button class="chk" data-act="ps" data-id="'+id+'" data-i="'+nx+'" aria-label="Mini-quête : '+esc(ss[nx].t)+'">'+CHECK+'</button><button type="button" class="st-t" data-act="proj-open" data-id="'+id+'">'+esc(ss[nx].t)+'</button>'+(ss.length-done>1?'<span class="qc-more">+'+(ss.length-done-1)+'</span>':'')+'</li></ul>':'')+
      '</article>';
  }
  function qCard(o){
    var ss=o.steps||[],done=ss.filter(function(x){return x.done}).length,pc=ss.length?Math.round(done/ss.length*100):0,id=esc(o.id);
    var fin=o.status==='done'||(ss.length&&done===ss.length)||qExpired(o),p=PRIO[o.prio]?o.prio:'med',st=o.status||'todo';
    var us=String(o.notes||'').match(/https?:\/\/[^\s<>"']+/g)||[];
    var note=String(o.notes||'').replace(/https?:\/\/[^\s<>"']+/g,'').trim();
    return '<article class="qcard'+(fin?' done':'')+(o.main?' main':'')+(qIdle(o)&&!fin?' idle':'')+'">'+
      qHead(o,fin)+
      (ss.length?'<div class="qc-prog"><div class="bar"><i style="width:'+pc+'%"></i></div><span>'+done+'/'+ss.length+'</span></div>':'')+
      (ss.length?'<ul class="steps">'+ss.map(function(x,i){return '<li class="step'+(x.done?' done':'')+'"><button class="chk" data-act="ps" data-id="'+id+'" data-i="'+i+'" aria-label="Mini-quête : '+esc(x.t)+'">'+CHECK+'</button><button type="button" class="st-t" data-act="step-ren" data-id="'+id+'" data-i="'+i+'" title="Toucher pour renommer">'+esc(x.t)+'</button><button class="sx" data-act="sd" data-id="'+id+'" data-i="'+i+'" aria-label="Supprimer : '+esc(x.t)+'" title="Supprimer">×</button></li>'}).join('')+'</ul>':'')+
      '<form class="stepform" data-form="step" data-id="'+id+'"><input class="in" maxlength="120" data-stepinput required placeholder="Nouvelle mini-quête" aria-label="Nouvelle mini-quête pour '+esc(o.title)+'"><button class="btn" type="submit">+</button></form>'+
      (note?'<p class="qc-note">'+esc(note)+'</p>':'')+
      (us.length?'<div class="nlinks">'+us.map(function(u){return '<a class="btn ghost" href="'+esc(u)+'" target="_blank" rel="noopener noreferrer">↗ '+esc(u.replace(/^https?:\/\/(www\.)?/,'').split('/')[0])+'</a>'}).join('')+'</div>':'')+
      '<div class="qc-f">'+
      (st==='done'?'<button class="lnk" data-act="pset" data-id="'+id+'" data-f="status" data-v="todo">'+UNDO+'Rouvrir</button>':fin?'':'<button class="qc-end" data-act="pset" data-id="'+id+'" data-f="status" data-v="done">✓ Terminer</button>')+'</div></article>';
  }
  /* Catégories de quêtes (filtres de l'onglet Quêtes). Sans catégorie choisie, on devine d'après le titre. */
  var QCATS=[['date','💕','Date'],['maison','🏠','Maison'],['afaire','📋','À faire'],['activite','🎨','Activités'],['charlie','👶','Charlie']],QCATL={};
  QCATS.forEach(function(c){QCATL[c[0]]=c});
  var QCAT_RX=[['date',/cine|resto|restaurant|expo|musee|concert|theatre|spectacle|balade|rando|soiree|diner|brunch|week-?end|escape|bowling|casse-tete|puzzle|jeu de societe|pique-nique|patinoire|\bdate\b/],
    ['maison',/joint|rideau|decor|repar|antivol|velo|peint|menage|nettoy|ranger|rangement|meuble|ampoule|lampe|etagere|jardin|balcon|frigo|salle de bain|bricol|vitre|tapis|canape|placard|lavabo|evier|robinet|entretien/],
    ['afaire',/achet|cadeau|recuper|carte|biblio|papier|impot|banque|rdv|rendez|appel|reserv|command|rendre|renouvel|inscri|passeport|mairie|colis|payer|resili|dossier|formulaire|mutuelle|assurance|rembours/]];
  function qCat(o){if(QCATL[o.cat])return o.cat;var t=nrm(o.title);for(var i=0;i<QCAT_RX.length;i++)if(QCAT_RX[i][1].test(t))return QCAT_RX[i][0];return 'activite'}
  var qtCat='all';try{qtCat=localStorage.getItem('maison-qcat')||'all'}catch(e){}if(qtCat!=='all'&&!QCATL[qtCat])qtCat='all';
  /* Onglet Quêtes : la quête principale mise en avant (avec Kimchi), puis les quêtes secondaires */
  var qtDone=false;
  function renderMemberScore(id,scores,label){var el=$(id);if(!el)return;var a=scores.p1||0,b=scores.p2||0,total=a+b,pct=total?Math.round(a/total*100):50;
    el.innerHTML='<div class="qscore-labels"><span><i class="blue"></i>'+esc(PEOPLE.p1||'Pierre')+' <b>'+a+'</b></span><span><b>'+b+'</b> '+esc(PEOPLE.p2||'Justine')+'<i class="pink"></i></span></div><div class="qscore-bar" role="img" aria-label="'+label+' : '+esc(PEOPLE.p1||'Pierre')+' '+a+', '+esc(PEOPLE.p2||'Justine')+' '+b+'"><i class="blue" style="width:'+pct+'%"></i><i class="pink" style="width:'+(100-pct)+'%"></i></div>'}
  function renderRoutineScore(){renderMemberScore('routine-score',ROUTINE_SCORES,'Routines terminées')}
  var qPrivacyT=null;
  function qPrivacyNotice(on){var el=$('q-privacy-note');if(!el)return;clearTimeout(qPrivacyT);el.className='qprivacy-note'+(on?' private':'');el.textContent=on?'👻 Cette quête sera visible seulement par toi.':'🏠 Cette quête sera visible par '+(PEOPLE.p1||'Pierre')+' et '+(PEOPLE.p2||'Justine')+'.';el.hidden=false;qPrivacyT=setTimeout(function(){el.hidden=true},2600)}
  function setNewQuestPrivacy(on,announce){var b=$('q-private');if(!b)return;b.setAttribute('aria-pressed',String(on));b.setAttribute('aria-label',on?'Rendre la quête visible par tout le foyer':'Rendre la quête visible seulement par moi');b.title=on?'Quête privée : toucher pour la partager':'Quête partagée : toucher pour la rendre privée';if(announce)qPrivacyNotice(on)}
  function renderQuestScore(){renderMemberScore('q-score',QUEST_SCORES,'Quêtes partagées terminées')}
  function renderQTab(){var L=$('qt-list');if(!L||TAB!=='quetes')return;
    renderQuestScore();
    var ae=document.activeElement;if(ae&&$('qtab').contains(ae)&&(ae.tagName==='INPUT'||ae.tagName==='TEXTAREA')&&ae.value)return;
    if(ae&&ae.matches&&ae.matches('#qtab select.pr'))return;
    var isFin=function(o){var ss=o.steps||[];return o.status==='done'||qExpired(o)||(ss.length&&ss.every(function(x){return x.done}))};
    var srt=function(a,b){var sa=a.status==='doing'?0:1,sb=b.status==='doing'?0:1;if(sa!==sb)return sa-sb;var q=(PW[b.prio]||2)-(PW[a.prio]||2);if(q)return q;return (a.createdAt||0)-(b.createdAt||0)};
    var MQ=S.projects.filter(function(o){return o.main&&!isFin(o)&&!qIdle(o)}).slice(0,3);
    var inCat=function(o){return qtCat==='all'||qCat(o)===qtCat};
    var all=S.projects.filter(function(o){return !isFin(o)&&MQ.indexOf(o)<0}),act=all.filter(inCat).sort(srt).sort(function(a,b){return (qIdle(a)?1:0)-(qIdle(b)?1:0)}),fin=S.projects.filter(isFin).filter(inCat).sort(srt);
    var chips='<div class="qfil" role="tablist" aria-label="Filtrer les quêtes">'+[['all','🗂️','Toutes']].concat(QCATS).map(function(c){return '<button type="button" role="tab" class="qf'+(qtCat===c[0]?' on':'')+'" aria-selected="'+(qtCat===c[0])+'" data-act="qt-cat" data-v="'+c[0]+'">'+(c[1]?'<span aria-hidden="true">'+c[1]+'</span>':'')+c[2]+'</button>'}).join('')+'</div>';
    var cl=QCATL[qtCat],emptyTxt=qtCat==='all'?'Aucune autre quête. Une idée ? Ajoute-la avec « + Nouvelle ».':'Rien dans '+cl[1]+' '+cl[2]+' pour l\'instant.';
    var heroMascot=randomMascot();
    var hero=MQ.length?'<div class="qhero"><div class="qhero-h"><span>📌 Quête'+(MQ.length>1?'s':'')+' principale'+(MQ.length>1?'s':'')+'</span><img src="'+esc(heroMascot.image)+'" alt=""></div>'+MQ.map(function(o){return qCard(o)}).join('')+'</div>'
      :'<div class="qhero empty"><div class="qhero-h"><span>📌 Quête principale</span><img src="'+esc(heroMascot.image)+'" alt=""></div><p>Pas encore de quête principale. Touche 📌 sur une quête pour la mettre en avant (jusqu\'à 3).</p></div>';
    L.innerHTML=(loaded.projects?hero:'<p class="empty">Chargement…</p>')+
      '<div class="qt-sec">Quêtes secondaires'+(all.length?' <i>'+all.length+'</i>':'')+'</div>'+chips+
      (act.length?'<div class="qv-list">'+act.map(qMini).join('')+'</div>':'<p class="empty">'+emptyTxt+'</p>')+
      (fin.length?'<button type="button" class="lnk donetog" data-act="qt-done" aria-expanded="'+qtDone+'">'+(qtDone?'▾':'▸')+' Terminées ('+fin.length+')</button>'+(qtDone?'<div class="qv-list">'+fin.map(qMini).join('')+'</div>':''):'')}

  /* ---- Courses ---- */
  function parseCourse(v){ /* « 2 lait », « lait x2 », « 🥛 lait 1L » */
    var sp=splitEmoji(v),t=sp.title,q='',m;
    if((m=t.match(/^(\d+[.,]?\d*\s?(?:kg|g|l|cl|ml|x)?)\s+(.+)$/i))){q=m[1];t=m[2]}
    else if((m=t.match(/^(.+?)\s+x\s?(\d+)$/i))){t=m[1];q=m[2]}
    t=t.trim().slice(0,60);
    return {title:t,qty:q.slice(0,12),emoji:sp.emoji||'',done:false};
  }
  var cFil=lsGet('maison-cfil');if(['all','std','exc'].indexOf(cFil)<0)cFil='all'; /* filtre d'affichage de la liste */
  function cExc(c){return c.cat==='exc'}
  /* Ordre de la liste : champ "ord" (dans _t), sinon date d'ajout */
  function cKey(c){return typeof c.ord==='number'&&isFinite(c.ord)?c.ord:Number(c.createdAt)||0}
  function renderCourses(){
    if(cDrag){cDirty=true;return}
    var el=$('l-courses');if(!el)return;
    var todo=S.courses.filter(function(c){return !c.done}),inCart=S.courses.filter(function(c){return c.done});
    $('c-count').textContent='';var cvc=$('cv-count');if(cvc)cvc.textContent='';
    var row=function(c){return '<div class="crow'+(c.done?' done':'')+'" data-cid="'+esc(c.id)+'"><button class="cchk" data-act="c-toggle" data-id="'+esc(c.id)+'" aria-label="'+(c.done?'Remettre dans la liste : ':'Dans le panier : ')+esc(c.title)+'"><span class="circ">'+CHECK+'</span><span class="ct">'+esc(c.title)+'</span>'+(c.qty?'<span class="cq">'+esc(c.qty)+'</span>':'')+'</button><button class="sx" data-act="c-del" data-id="'+esc(c.id)+'" aria-label="Supprimer : '+esc(c.title)+'" title="Supprimer">×</button></div>'};
    var srt=function(a,b){return cKey(a)-cKey(b)},std=todo.filter(function(c){return !cExc(c)}).sort(srt),exc=todo.filter(cExc).sort(srt),h;
    if(todo.length){
      h='<div class="cfil" role="tablist" aria-label="Filtrer la liste">'+[['all','Tout'],['std','🧺 Quotidien'],['exc','✨ Exceptionnel']].map(function(f){return '<button type="button" role="tab" class="vtw'+(cFil===f[0]?' on':'')+'" aria-selected="'+(cFil===f[0])+'" data-act="cfil" data-v="'+f[0]+'">'+f[1]+'</button>'}).join('')+'</div>';
      if(cFil==='all')h+='<div class="csec" data-sec="std"><span class="sec-label">🧺 Quotidien</span></div>'+std.map(row).join('')+
        '<div class="csec" data-sec="exc"><span class="sec-label">✨ Exceptionnel</span></div>'+exc.map(row).join('');
      else{var FL=cFil==='exc'?exc:std;h+='<div class="csec" data-sec="'+cFil+'" hidden></div>'+(FL.length?FL.map(row).join(''):'<p class="empty">Rien ici.</p>')}
    }else h='<p class="empty">'+(loaded.courses?(inCart.length?'Tout est dans le panier 🎉':'La liste est vide.'):'Chargement…')+'</p>';
    if(inCart.length)h+='<div class="cart-h"><span class="sec-label">Dans le panier ('+inCart.length+')</span><button class="lnk" data-act="c-clear">Vider le panier</button></div>'+inCart.map(row).join('');
    el.innerHTML=h;
    if(cOpen){var cl=$('cv-list'),ae=document.activeElement;if(cl&&!(ae&&cl.contains(ae)&&ae.tagName==='INPUT'))cl.innerHTML=h}
  }
  /* Réordonner la liste de courses : appui long sur un article puis glisser */
  var cDrag=null,cDirty=false,cNoClick=0;
  (function(){
    var pend=null,HOLD=350;
    function rowsOf(list){return [].slice.call(list.querySelectorAll('.crow:not(.done)'))}
    function secOf(r){for(var q=r.previousElementSibling;q;q=q.previousElementSibling)if(q.classList&&q.classList.contains('csec'))return q.getAttribute('data-sec')==='exc'?'exc':'std';return 'std'}
    function scroller(el){for(var p=el.parentElement;p&&p!==document.body;p=p.parentElement){var o=getComputedStyle(p).overflowY;if((o==='auto'||o==='scroll')&&p.scrollHeight>p.clientHeight)return p}return null}
    function begin(row,y){
      var list=row.parentElement,r=row.getBoundingClientRect();
      cDrag={row:row,list:list,y:y,y0:y,top0:r.top,sc:scroller(row),raf:0};
      row.classList.add('cdrag');list.classList.add('cdragging');
      try{if(navigator.vibrate)navigator.vibrate(12)}catch(e){}
      var sel=window.getSelection&&window.getSelection();if(sel&&sel.removeAllRanges)sel.removeAllRanges();
      frame()}
    function frame(){
      if(!cDrag)return;var d=cDrag,row=d.row,y=d.y;
      /* défilement auto près des bords */
      var vh=window.innerHeight,sp=y<90?-Math.ceil((90-y)/6):y>vh-110?Math.ceil((y-(vh-110))/6):0;
      if(sp){if(d.sc)d.sc.scrollTop+=sp;else window.scrollBy(0,sp);d.top0-=sp}
      /* déplacer la ligne dans la liste quand on passe la moitié d'une voisine */
      /* la ligne peut passer les en-têtes de section (Quotidien / Exceptionnel), pas le panier */
      var mid,moved=true;
      while(moved){moved=false;
        var nx=row.nextElementSibling,pv=row.previousElementSibling;
        if(nx&&!nx.classList.contains('cart-h')&&!nx.classList.contains('done')){var rn=nx.getBoundingClientRect();mid=rn.top+rn.height/2;if(rn.height&&y>mid){d.list.insertBefore(row,nx.nextSibling);moved=true;continue}}
        if(pv&&!pv.classList.contains('cfil')&&!(pv.classList.contains('csec')&&pv.getAttribute('data-sec')==='std')){var rp=pv.getBoundingClientRect();mid=rp.top+rp.height/2;if(rp.height&&y<mid){d.list.insertBefore(row,pv);moved=true}}}
      row.style.transform='';var lay=row.getBoundingClientRect().top;
      row.style.transform='translateY('+(d.top0+(y-d.y0)-lay)+'px)';
      d.raf=requestAnimationFrame(frame)}
    function finish(){
      var d=cDrag;if(!d)return;cancelAnimationFrame(d.raf);cDrag=null;cNoClick=Date.now()+500;
      d.row.classList.remove('cdrag');d.list.classList.remove('cdragging');d.row.style.transform='';
      var sec=secOf(d.row),rows=rowsOf(d.list).filter(function(r){return secOf(r)===sec}),i=rows.indexOf(d.row),id=d.row.getAttribute('data-cid'),it=find('courses',id);
      var key=function(r){var o=r&&find('courses',r.getAttribute('data-cid'));return o?cKey(o):null};
      var a=key(rows[i-1]),b=key(rows[i+1]),cur=it?cKey(it):null,ch={},ord;
      if(it&&cExc(it)!==(sec==='exc'))ch.cat=sec==='exc'?'exc':null; /* la ligne a changé de section */
      if(it&&!((a===null||a<cur)&&(b===null||cur<b))){
        if(a===null&&b===null)ord=cur;else if(a===null)ord=b-1000;else if(b===null)ord=a+1000;else ord=(a+b)/2;
        if(a!==null&&b!==null&&!(b-a>1e-3)){ /* plus de place : on renumérote la section */
          var base=key(rows[0]);if(base===null)base=0;
          rows.forEach(function(r,j){var o=find('courses',r.getAttribute('data-cid'));if(o&&o.id!==id&&cKey(o)!==base+j*1000)upd('courses',o.id,{ord:base+j*1000})});ord=base+i*1000}
        if(ord!==cur)ch.ord=ord}
      if(it&&('ord' in ch||'cat' in ch)){cDirty=false;upd('courses',id,ch);return}
      if(cDirty){cDirty=false;render()}}
    function cancelPend(){if(pend){clearTimeout(pend.t);pend=null}}
    function start(e,x,y){
      var row=e.target.closest&&e.target.closest('.crow:not(.done)');
      if(!row||!row.parentElement||!/^(l-courses|cv-list)$/.test(row.parentElement.id)||e.target.closest('.sx'))return;
      if(rowsOf(row.parentElement).length<2)return;
      cancelPend();pend={row:row,x:x,y:y,t:setTimeout(function(){var p=pend;pend=null;if(p)begin(p.row,p.y)},HOLD)}}
    function move(x,y,e){
      if(cDrag){cDrag.y=y;if(e&&e.cancelable)e.preventDefault();return}
      if(pend&&(Math.abs(x-pend.x)>8||Math.abs(y-pend.y)>8))cancelPend()}
    document.addEventListener('touchstart',function(e){if(e.touches.length!==1){cancelPend();return}var t=e.touches[0];start(e,t.clientX,t.clientY)},{passive:true});
    document.addEventListener('touchmove',function(e){var t=e.touches[0];if(t)move(t.clientX,t.clientY,e)},{passive:false});
    document.addEventListener('touchend',function(){cancelPend();finish()});
    document.addEventListener('touchcancel',function(){cancelPend();finish()});
    document.addEventListener('touchstart',function(e){
    weatherTouch=e.touches.length===1&&e.target.closest&&e.target.closest('.sc-weather-window')?e.touches[0]:null;
  },{passive:true});
  document.addEventListener('touchcancel',function(){weatherTouch=null});
  document.addEventListener('touchend',function(e){
    if(!weatherTouch)return;
    var dx=e.changedTouches[0].clientX-weatherTouch.clientX, dy=e.changedTouches[0].clientY-weatherTouch.clientY;
    weatherTouch=null;
    if(!W||!Object.prototype.hasOwnProperty.call(W,'auxerre')||Math.abs(dx)<45||Math.abs(dx)<=Math.abs(dy)*1.5)return;
    var next=dx<0?1:0;
    setWeatherSlide(next);
  },{passive:true});

  document.addEventListener('mousedown',function(e){if(e.button===0)start(e,e.clientX,e.clientY)});
    document.addEventListener('mousemove',function(e){move(e.clientX,e.clientY,e)});
    document.addEventListener('mouseup',function(){cancelPend();finish()});
    document.addEventListener('contextmenu',function(e){if(cDrag||(e.target.closest&&e.target.closest('.crow:not(.done)')&&e.target.closest('#l-courses,#cv-list')))e.preventDefault()});
    document.addEventListener('click',function(e){if(Date.now()<cNoClick&&e.target.closest&&e.target.closest('.crow')){e.preventDefault();e.stopPropagation()}},true);
  })();
  /* Courses en plein écran (mode magasin) : grandes cases, écran gardé allumé */
  var cOpen=false,wake=null;
  function cview(open,push){
    cOpen=open;var el=$('cview');el.hidden=!open;document.documentElement.classList.toggle('q-open',open);
    if(push){try{if(open)history.pushState({c:1},'','#courses');else if(history.state&&history.state.c)history.back();else history.replaceState(null,'',location.pathname+location.search)}catch(e){}}
    if(open){renderCourses();syncNote();el.scrollTop=0;if(Date.now()-lastLoad>15000)load();
      try{if(navigator.wakeLock&&navigator.wakeLock.request)navigator.wakeLock.request('screen').then(function(w){wake=w},function(){})}catch(e){}}
    else if(wake){try{wake.release()}catch(e){}wake=null}
  }
  window.addEventListener('popstate',function(){var want=location.hash==='#courses';if(want!==cOpen)cview(want,false)});
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&cOpen&&!wake&&navigator.wakeLock){navigator.wakeLock.request('screen').then(function(w){wake=w},function(){})}});
  var lastClear=null;
  function clearCart(){
    var items=S.courses.filter(function(c){return c.done});if(!items.length)return;
    lastClear=JSON.parse(JSON.stringify(items));
    items.forEach(function(c){delDoc('courses',c.id)});
    var el=$('toast');el.innerHTML='<span>Panier vidé</span><button type="button" data-act="c-unclear">Annuler</button>';el.hidden=false;
    clearTimeout(toastT);toastT=setTimeout(function(){lastClear=null;hideToast()},6000);
  }
  function unclearCart(){if(!lastClear)return;var l=lastClear;lastClear=null;hideToast();l.forEach(function(o){if(!find('courses',o.id)){S.courses.push(o);shWrite('courses',o)}});render()}

  /* ---- Dettes du foyer : chaque dépense est partagée à parts égales. ---- */
  function money(value){return Number(value||0).toLocaleString('fr-FR',{style:'currency',currency:'EUR',minimumFractionDigits:2,maximumFractionDigits:2})}
  function renderDebts(){
    var list=$('debts-list'),balance=$('debts-balance'),payer=$('debt-payer');if(!list||!balance)return;
    if(payer){payer.options[0].textContent=whoLabel('p1');payer.options[1].textContent=whoLabel('p2')}
    var rows=S.debts.slice().sort(function(a,b){return (b.createdAt||0)-(a.createdAt||0)});
    list.innerHTML=rows.length?rows.map(function(d){return '<article class="debt-row '+esc(d.payer)+'"><span class="debt-person" aria-hidden="true">'+esc(whoLabel(d.payer).charAt(0))+'</span><div><h3>'+esc(d.title)+'</h3><p>Payé par '+esc(whoLabel(d.payer))+'</p></div><strong>'+esc(money(d.amount))+'</strong><button type="button" class="debt-del" data-act="debt-del" data-id="'+esc(d.id)+'" aria-label="Supprimer la dette '+esc(d.title)+'">×</button></article>'}).join('')
      :'<div class="debts-empty"><span aria-hidden="true">✓</span><h3>Les comptes sont à zéro</h3><p>Ajoute une dépense avancée pour le foyer.</p></div>';
    var paid1=S.debts.reduce(function(total,d){return total+(d.payer==='p1'?Number(d.amount)||0:-(Number(d.amount)||0))},0),owed=Math.round(Math.abs(paid1)*50)/100;
    balance.hidden=!rows.length;
    if(rows.length&&owed<0.01)balance.innerHTML='<span>Solde total</span><strong>Les dépenses s’équilibrent 🎉</strong>';
    else if(rows.length){var creditor=paid1>0?'p1':'p2',debtor=creditor==='p1'?'p2':'p1';balance.innerHTML='<span>Solde total</span><strong>'+esc(whoLabel(debtor))+' doit '+esc(money(owed))+' à '+esc(whoLabel(creditor))+'</strong>'}
    var clear=document.querySelector('.debts-clear'),listHead=$('debts-list-head');if(clear)clear.hidden=!rows.length;if(listHead)listHead.hidden=!rows.length;
  }
  function openDebtClear(){
    var dialog=$('debts-clear-dialog');if(!dialog||!S.debts.length)return;
    dialog.showModal();setTimeout(function(){var cancelButton=dialog.querySelector('[data-act="debts-clear-cancel"]');if(cancelButton)cancelButton.focus()},0);
  }
  function clearDebts(){
    var dialog=$('debts-clear-dialog');if(dialog&&dialog.open)dialog.close();
    S.debts.slice().forEach(function(d){delDoc('debts',d.id)});toastMsg('Toutes les dettes ont été effacées');
  }

  /* ---- Onglets (Accueil / Maison / Courses) ---- */
  var TAB=lsGet('maison-tab')||'home';if(TAB==='test')TAB='home';if(['home','maison','courses','voyage','quetes','agenda','dettes'].indexOf(TAB)<0)TAB='home';
  function randomizeMascotImages(){[].forEach.call(document.querySelectorAll('img[data-random-mascot]'),function(img){
    var next=randomMascot(img.getAttribute('data-mascot'));img.src=next.image;img.setAttribute('data-mascot',next.name);if(img.alt&&img.alt!=='Maison')img.alt=next.alt})}
  function setTab(t){TAB=t;lsSet('maison-tab',t);document.body.setAttribute('data-tab',t);
    var PT={maison:'Routines',courses:'Courses',voyage:'Voyages',agenda:'Agenda'},ph=$('pt-h');if(ph)ph.textContent=PT[t]||'';var pa=$('pt-act');if(pa)pa.hidden=t!=='voyage';
    [].forEach.call(document.querySelectorAll('.tabbar button'),function(b){var on=b.getAttribute('data-tab')===t;b.classList.toggle('on',on);b.setAttribute('aria-current',on?'page':'false')});
    randomizeMascotImages();window.scrollTo(0,0);fitTodo();if(t==='home')renderHub();if(t==='quetes')renderQTab();if(t==='agenda')renderAgenda();if(t==='dettes')renderDebts();if((t==='courses'||t==='voyage'||t==='dettes')&&Date.now()-lastLoad>15000)load()}
  function whoLabel(k){return k==='couple'?'Couple':(PEOPLE[k]||(k==='p1'?'Personne 1':k==='p2'?'Personne 2':''))}
  var UW={high:3,med:2,low:1};
  function fitTotal(){var te=$('w-total');if(!te)return;te.style.visibility='';requestAnimationFrame(function(){if(te.scrollWidth>te.clientWidth+1)te.style.visibility='hidden'})}
  window.addEventListener('resize',fitTotal);
  function renderShop(){
    var list=S.shop.slice().sort(function(a,b){if(!!a.done!==!!b.done)return a.done?1:-1;var u=(UW[b.urgency]||2)-(UW[a.urgency]||2);if(u)return u;return (a.createdAt||0)-(b.createdAt||0)});
    var el=$('l-wish');if(!el)return;
    var tot=S.shop.filter(function(w){return !w.done&&Number(w.budget)>0}).reduce(function(t,w){return t+Number(w.budget)},0);
    var te=$('w-total');if(te){te.textContent=tot?'≈ '+Math.round(tot).toLocaleString('fr-FR')+' €':'';fitTotal()}
    el.innerHTML=list.length?list.map(function(w){
      var meta=[];if(Number(w.budget)>0)meta.push('<b>'+Math.round(Number(w.budget))+' €</b>');var wl=w.who==='couple'?'Couple':PEOPLE[w.who];if(wl)meta.push(esc(wl));if(w.urgency==='high')meta.push('🔥 Vite');else if(w.urgency==='low')meta.push('🌱 Un jour');
      return '<button class="wrow'+(w.done?' done':'')+(w.urgency==='high'?' hot':'')+'" data-act="wish-open" data-id="'+esc(w.id)+'"><span class="em" aria-hidden="true">'+esc(w.emoji||'🎁')+'</span><span class="main"><span class="t">'+esc(w.title)+'</span>'+(meta.length?'<span class="sub">'+meta.join(' · ')+'</span>':'')+'</span></button>';
    }).join(''):'<span class="empty" style="padding:0">'+(loaded.shop?'Rien pour le moment, ajoute une envie !':'Chargement…')+'</span>';
  }

  /* Wishlist: fiche détaillée en pop-up */
  var wishOpen=null,wd={};
  var WEMO=['🎧','📱','👟','👕','📚','🎮','🏠','🍳','🪴','🎁','✈️','💄','⌚','🛋️','🎨','🧸'];
  function wishPanel(){
    var isNew=wishOpen==='new',lk=safeUrl(wd.link);
    var seg=function(f,opts,cur){return '<div class="seg">'+opts.map(function(o){return '<button type="button" class="'+(cur===o[0]?'on':'')+'" data-act="wf-set" data-f="'+f+'" data-v="'+o[0]+'">'+o[1]+'</button>'}).join('')+'</div>'};
    return '<div class="panel wish">'+
      '<div class="pj-title">'+(isNew?'Nouvelle envie ✨':'Modifier l\'envie')+'</div>'+
      '<div class="lab">Icône et titre</div>'+iconField(wd.emoji||(wd.title?autoEmoji(wd.title):''),'data-wf="title"',wd.title||'','','data-act="wf-set" data-f="emoji"',WEMO,wd.emoji)+
      '<div class="wgrid"><div><div class="lab">Pour qui ?</div>'+seg('who',[['p1',esc(whoLabel('p1'))],['p2',esc(whoLabel('p2'))],['couple','💑 Couple']],wd.who)+'</div>'+
      '<div><div class="lab">Urgence</div>'+seg('urgency',[['low','🌱 Un jour'],['med','⏳ Bientôt'],['high','🔥 Vite']],wd.urgency)+'</div></div>'+
      '<div><div class="lab">Budget</div><div class="eur"><input class="in" type="number" min="0" max="1000000" step="1" inputmode="decimal" data-wf="budget" value="'+esc(wd.budget||'')+'" placeholder="0" aria-label="Budget"><span>€</span></div></div>'+
      '<div class="lab">Lien</div><div class="lrow"><input class="in" maxlength="500" data-wf="link" value="'+esc(wd.link||'')+'" placeholder="https://…" aria-label="Lien">'+(lk?'<a class="btn ghost" href="'+esc(lk)+'" target="_blank" rel="noopener noreferrer">Ouvrir ↗</a>':'')+'</div>'+
      '<div class="lab">Note</div><input class="in" maxlength="200" data-wf="note" value="'+esc(wd.note||'')+'" placeholder="" aria-label="Note">'+
      '<div class="prow">'+(isNew?'':'<button class="lnk del" data-act="wf-del">Supprimer</button><button class="lnk" data-act="wf-got">'+(wd.done?UNDO+'Pas encore':'✓ Obtenu')+'</button>')+'<button class="btn valid" data-act="wf-save">'+(isNew?'Ajouter':'Valider')+'</button></div></div>';
  }
  function wishSave(){
    var sp=splitEmoji(wd.title||'');var title=sp.title||'';if(!title){var ti=document.querySelector('[data-wf="title"]');if(ti)ti.focus();return}
    var b=parseFloat(String(wd.budget).replace(',','.'));
    var data={title:title,emoji:sp.emoji||wd.emoji||autoEmoji(title),budget:b>0?b:null,urgency:wd.urgency||'med',who:wd.who||'couple',link:safeUrl(wd.link),note:String(wd.note||'').trim().slice(0,200)};
    if(wishOpen==='new'){data.done=false;addDoc('shop',data)}else upd('shop',wishOpen,data);
    wishOpen=null;renderSheet();
  }

  /* ---- Voyages ----
     Un seul onglet « Voyages » dans le Sheet, une ligne par élément : le voyage, puis ses trajets, transports
     sur place, hébergements, activités et sa valise (une seule ligne, un objet par ligne de texte).
     Pas de fichier : un billet = une référence + un lien (le script n'a volontairement pas accès à Drive). */
  var VT={voyage:'Voyage',trajet:'Trajet',transport:'Transport sur place',logement:'Hébergement',activite:'Activité',valise:'Valise'};
  var TRIPEMO=['🚆','🏖️','🏔️','🏙️','🏝️','🎿','⛺','🌍','🗺️','🏰','🌴','❄️','🎒','🚗','🍷'];
  var V_OLD=false,showPast=false,vOpen=null,tEdit=null,lastMulti=null;
  var vtWhen=null,vtFocus=false,vEmoOpen=false,vPackOpen=false,vDelConfirm=false;
  function vType(v){var n=nrm(v);if(!n)return '';
    if(n.indexOf('traj')===0)return 'trajet';if(n.indexOf('transp')===0)return 'transport';
    if(n.indexOf('heberg')===0||n.indexOf('logement')===0||n.indexOf('hotel')===0)return 'logement';
    if(n.indexOf('activ')===0)return 'activite';if(n.indexOf('valise')===0)return 'valise';if(n.indexOf('voyage')===0)return 'voyage';return ''}
  /* « 2026-12-20 08:35 », « 20/12/2026 08:35:00 » ou « 2026-12-20 » → « 2026-12-20 08:35 » / « 2026-12-20 » */
  function nDT(v){v=String(v==null?'':v).trim();var d=nDate(v);if(!d)return '';var m=v.match(/[T\s](\d{1,2})[:h](\d{2})/);return m?d+' '+pad(m[1])+':'+m[2]:d}
  function dPart(s){return String(s||'').slice(0,10)}
  function hPart(s){var m=String(s||'').match(/\s(\d{2}:\d{2})$/);return m?m[1]:''}
  function fmtDay(ds,o){return parse(ds).toLocaleDateString('fr-FR',o||{weekday:'short',day:'numeric',month:'short'}).replace(/\./g,'')}
  function relDay(ds){var n=diff(ds);return n===0?"aujourd'hui":n===1?'demain':fmtDay(ds)}
  function mapsUrl(q){return 'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(q)}
  /* Icône d'un voyage : le train par défaut (l'ancien avion par défaut devient un train) */
  function tEmo(t){return !t.emoji||t.emoji==='✈️'?'🚆':t.emoji}
  function agendaTripDate(part,isEnd){
    if(!part)return '';if(part.date){var date=part.date;if(isEnd){var d=parse(date);d.setDate(d.getDate()-1);date=iso(d)}return date}
    var d2=new Date(part.dateTime);return isNaN(d2)?'':new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit'}).format(d2)
  }
  function agendaTripKind(event){
    var title=nrm(event&&event.summary).replace(/^(?:[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D]\s*)+/u,'');
    var match=title.match(/^(vacances?|week[\s‑–-]?end|flight)\b/);
    return match?match[1]:'';
  }
  function isMultiDayAgendaTrip(event){
    var kind=agendaTripKind(event),start=agendaTripDate(event&&event.start,false),end=agendaTripDate(event&&event.end,true);
    return kind&&kind!=='flight'&&start&&end>start;
  }
  function flightRoute(title){
    var route=nrm(title).match(/\b([a-z]{3})\s*(?:→|➝|->|–|-|to)\s*([a-z]{3})\b/);
    return route?route.slice(1):null;
  }
  function agendaTrips(){
    if(cal.status!=='ok')return [];
    var today=agendaTripDate({dateTime:new Date().toISOString()},false),limit=parse(today);
    limit.setDate(limit.getDate()+365);
    var stays=[],flights=[];
    (cal.tripEvents||cal.events).forEach(function(event){
      var kind=agendaTripKind(event),start=agendaTripDate(event.start,false),end=agendaTripDate(event.end,true)||start;
      if(!kind||!start||start>iso(limit))return;
      var trip={id:'agenda-'+event.id,type:'voyage',trip:'',title:kind==='flight'?event.summary:eventTitle(event,'Voyage'),emoji:kind==='flight'?'🛫':'🗓️',start:start,end:end,done:false,agenda:true};
      if(kind==='flight')flights.push({trip:trip,route:flightRoute(event.summary),calendars:event.calendars||[]});
      else stays.push(trip);
    });
    flights.sort(function(a,b){return byStart(a.trip,b.trip)});
    var used=new Set();
    function sameCalendar(a,b){return a.calendars.some(function(id){return b.calendars.includes(id)})}
    function enclose(stay,outbound,inbound){
      return outbound.trip.start<=stay.start&&inbound.trip.end>=stay.end
        &&parse(stay.start)-parse(outbound.trip.start)<=864e5*2
        &&parse(inbound.trip.end)-parse(stay.end)<=864e5*2;
    }
    function attach(stay,outbound,inbound){
      used.add(outbound);used.add(inbound);
      stay.start=outbound.trip.start;stay.end=inbound.trip.end;
      stay.flightSummary='Aller '+fmtDay(outbound.trip.start)+' · Retour '+fmtDay(inbound.trip.start);
    }
    flights.forEach(function(outbound,i){
      if(used.has(outbound)||/\b(retour|return|inbound)\b/i.test(outbound.trip.title))return;
      var following=flights.slice(i+1).filter(function(flight){
        return !used.has(flight)&&!(/\b(aller|outbound)\b/i.test(flight.trip.title))
          &&parse(flight.trip.start)-parse(outbound.trip.start)<=60*864e5;
      });
      var inbound=outbound.route&&following.find(function(flight){
        return flight.route&&outbound.route[0]===flight.route[1]&&outbound.route[1]===flight.route[0];
      });
      if(!inbound)inbound=following.find(function(flight){
        if(!sameCalendar(outbound,flight)||outbound.route||flight.route)return false;
        return stays.some(function(stay){return !stay.flightSummary&&enclose(stay,outbound,flight)});
      });
      if(!inbound){
        var next=flights[i+1];
        if(next&&following.includes(next)&&!outbound.route&&!next.route&&sameCalendar(outbound,next))inbound=next;
      }
      if(!inbound)return;
      var stay=stays.find(function(item){return !item.flightSummary&&enclose(item,outbound,inbound)});
      if(!stay){
        stay={...outbound.trip,title:outbound.route?'Voyage · '+outbound.route[1].toUpperCase():outbound.trip.title};
        stays.push(stay);
      }
      attach(stay,outbound,inbound);
    });
    return stays.concat(flights.filter(function(flight){return !used.has(flight)}).map(function(flight){return flight.trip}))
      .filter(function(trip){return trip.end>=today});
  }
  function trips(){return S.voyages.filter(function(x){return x.type==='voyage'}).concat(agendaTrips())}
  function kids(tid,type){return S.voyages.filter(function(x){return x.trip===tid&&x.type!=='voyage'&&(!type||x.type===type)})}
  function byStart(a,b){var sk=function(v){return !v?'9999':v.length===10?v+' 99:99':v},x=sk(a.start),y=sk(b.start);if(x!==y)return x<y?-1:1;return (a.createdAt||0)-(b.createdAt||0)}
  function vEmoji(o){
    if(o.type==='logement')return '🛏️';if(o.type==='valise')return '🧳';
    return o.emoji||(o.type==='activite'?'📍':'🚆')}
  function tripSpan(t){var s=dPart(t.start),e=dPart(t.end),ds=[];
    if(!s||!e)kids(t.id).forEach(function(k){if(k.type==='valise')return;if(k.start)ds.push(dPart(k.start));if(k.end)ds.push(dPart(k.end))});
    ds.sort();if(!s)s=ds[0]||'';if(!e)e=ds[ds.length-1]||s;if(s&&e<s)e=s;return {s:s,e:e}}
  function tripState(t){var sp=tripSpan(t),td=iso(new Date());
    if(!sp.s)return {k:'nodate',sp:sp};
    if(td<sp.s)return {k:'soon',n:diff(sp.s),sp:sp};
    if(td>sp.e)return {k:'past',sp:sp};
    return {k:'now',day:Math.round((t0()-parse(sp.s))/864e5)+1,tot:Math.round((parse(sp.e)-parse(sp.s))/864e5)+1,sp:sp}}
  function tripBadge(st){return st.k==='soon'?(st.n===1?'Demain !':'J-'+st.n):st.k==='now'?'Jour '+st.day+'/'+st.tot:st.k==='past'?'Terminé':'Dates à fixer'}
  function spanTxt(sp){if(!sp.s)return 'Dates à définir';
    var o={day:'numeric',month:'short'},y=parse(sp.s).getFullYear(),yy=y!==new Date().getFullYear()?' '+y:'';
    if(sp.e===sp.s)return cap(fmtDay(sp.s,{weekday:'long',day:'numeric',month:'long'}))+yy;
    var n=Math.round((parse(sp.e)-parse(sp.s))/864e5);
    return fmtDay(sp.s,o)+' → '+fmtDay(sp.e,o)+yy+' · '+n+' nuit'+(n>1?'s':'')}
  function nextTrip(){var best=null,bs=null;
    trips().forEach(function(t){var st=tripState(t);
      if(st.k==='now'){if(!bs||bs.k!=='now'||st.sp.s<bs.sp.s){best=t;bs=st}}
      else if(st.k==='soon'&&(!bs||(bs.k==='soon'&&st.n<bs.n))){best=t;bs=st}});
    return best}
  function nextEv(t){var now=new Date(),td=iso(now),hm=pad(now.getHours())+':'+pad(now.getMinutes());
    var k=kids(t.id).filter(function(x){if(x.type!=='activite'||!x.start)return false;var d=dPart(x.start),h=hPart(x.start);return d>td||(d===td&&(!h||h>=hm))}).sort(byStart)[0];
    if(!k)return '';var h=hPart(k.start);return vEmoji(k)+' '+k.title+' · '+relDay(dPart(k.start))+(h?' '+h:'')}

  /* Accueil : compte à rebours du prochain voyage (ou « Jour 2 sur 5 » pendant le voyage) */
  function renderTripNext(){var el=$('trip-next');if(!el)return;var t=nextTrip();
    if(!t){el.hidden=true;el.innerHTML='';return}
    var st=tripState(t),big=st.k==='now'?'Jour '+st.day+' sur '+st.tot:st.n===1?'Départ demain !':'Départ dans '+st.n+' jours';
    /* Même gabarit qu'un événement « À venir » : pastille à gauche, titre, une ligne de détail */
    var sub=st.k==='now'?(nextEv(t)||(hPart(t.end)?'Retour '+relDay(dPart(t.end))+' à '+hPart(t.end):big)):('Départ '+relDay(dPart(t.start))+(hPart(t.start)?' · '+hPart(t.start):''));
    el.className='tripnext '+st.k;el.setAttribute('data-id',t.id);el.setAttribute('aria-label','Voyage '+t.title+' : '+big);
    el.innerHTML=(st.k==='soon'?'<span class="tn-n"><b>J-'+st.n+'</b></span>':'<span class="tn-em" aria-hidden="true">'+esc(tEmo(t))+'</span>')+
      '<span class="tn-main"><span class="tn-t">'+esc(tEmo(t)+' '+t.title)+'</span><span class="tn-s">'+esc(sub)+'</span></span>'+
      (st.k==='soon'&&departAt(t)?'<span class="tn-cd"><span class="tn-cdk">Prochaines vacances dans</span><span class="flap" role="timer" data-cd="'+departAt(t).d.getTime()+'">'+flapInner(departAt(t).d-Date.now())+'</span></span>':'');
    el.hidden=false}

  /* Onglet Voyages : la liste des voyages */
  function tripCounts(t){var K=kids(t.id),out=[],c=function(ty){return K.filter(function(k){return k.type===ty}).length};
    var l=c('logement'),ac=c('activite');
    if(l)out.push(l+' hébergement'+(l>1?'s':''));if(ac)out.push(ac+' activité'+(ac>1?'s':''));
    var v=packOf(t.id);if(v&&pcount(v.items))out.push('🧳 '+v.items.filter(function(x){return !x.h&&x.done}).length+'/'+pcount(v.items));
    return out.join(' · ')}
  function renderTrips(){var el=$('l-voyages');if(!el)return;
    if(V_OLD){el.innerHTML='<p class="empty">Presque prêt ! Il reste à publier la nouvelle version du script Google pour enregistrer les voyages.</p>';return}
    var all=trips().map(function(t){return {t:t,st:tripState(t)}}),R={now:0,soon:1,nodate:2};
    var up=all.filter(function(x){return x.st.k!=='past'}).sort(function(a,b){if(R[a.st.k]!==R[b.st.k])return R[a.st.k]-R[b.st.k];return a.st.sp.s<b.st.sp.s?-1:a.st.sp.s>b.st.sp.s?1:0});
    var past=all.filter(function(x){return x.st.k==='past'}).sort(function(a,b){return a.st.sp.s<b.st.sp.s?1:-1});
    var tile=function(x){var t=x.t,c=t.flightSummary||tripCounts(t);
      return '<button class="ttile '+x.st.k+'" data-act="'+(t.agenda?'hub-go':'trip-open')+'" '+(t.agenda?'data-v="agenda"':'data-id="'+esc(t.id)+'"')+'><span class="tt-em" aria-hidden="true">'+esc(tEmo(t))+'</span>'+
        '<span class="tt-main"><span class="tt-t">'+esc(t.title)+'</span><span class="tt-d">'+esc(spanTxt(x.st.sp))+'</span>'+(c?'<span class="tt-c">'+esc(c)+'</span>':'')+'</span>'+
        '<span class="tt-b">'+esc(tripBadge(x.st))+'</span></button>'};
    var nt=nextTrip(),hero='';
    if(nt){var hs=tripState(nt);hero='<button class="thero '+hs.k+'" data-act="'+(nt.agenda?'hub-go':'trip-open')+'" '+(nt.agenda?'data-v="agenda"':'data-id="'+esc(nt.id)+'"')+'><span class="th-k">'+(hs.k==='now'?'Voyage en cours':'Prochain départ')+'</span><span class="th-t">'+esc(tEmo(nt)+' '+nt.title)+'</span>'+countdownHtml(nt)+'</button>'}
    el.innerHTML=hero+(up.length?'<div class="trips">'+up.map(tile).join('')+'</div>':empty('voyages','Aucun voyage prévu.<br>Ajoute ton prochain départ avec « + Nouveau ».'))+
      (past.length?'<button type="button" class="lnk donetog" data-act="trips-past" aria-expanded="'+showPast+'">'+(showPast?'▾':'▸')+' Voyages passés ('+past.length+')</button>'+(showPast?'<div class="trips">'+past.map(tile).join('')+'</div>':''):'')}

  /* Page d'un voyage (plein écran) */
  function vview(id,push){
    if((id||null)!==vOpen)vtWhen=null;vOpen=id||null;var el=$('vview');el.hidden=!vOpen;document.documentElement.classList.toggle('q-open',!!vOpen);
    if(vOpen)lsSet('maison-trip',vOpen);
    if(push){try{if(vOpen)history.pushState({v:1},'','#voyage');else if(history.state&&history.state.v)history.back();else history.replaceState(null,'',location.pathname+location.search)}catch(e){}}
    if(vOpen){renderVView();el.scrollTop=0;var b=el.querySelector('.qv-back');if(b)b.focus({preventScroll:true})}
  }
  window.addEventListener('popstate',function(){if(location.hash!=='#voyage'&&vOpen)vview(null,false)});
  var TPLEMO=['🧳','🎒','⛺','🌤️','🐕','🏠','🏖️','🎿','🏔️','🚗','👶','💼','🎉','🧺'];
  var TPL_SEED=[['🎒','Essentiels',['# 🪪 Papiers et argent','Papiers d\'identité','Billets et réservations','Carte bancaire','Clés de la maison',
      '# 💻 Tech','Chargeur de téléphone','Batterie externe','Adaptateur de prise','Écouteurs',
      '# 🧴 Toilette et santé','Médicaments','Brosse à dents et dentifrice','Trousse de toilette',
      '# 👖 Vêtements','Pyjama','Sous-vêtements','Chaussettes','Hauts','Bas','Veste','Chaussures','Lunettes de soleil',
      '# 🐶 Kimchi','Garde de Kimchi organisée']],
    ['⛺','Camping',['# ⚠️ À ne pas oublier','Passeport','Passeport de Kimchi','Cadenas',
      '# 👖 Vêtements','T-shirts (4 + 1 de secours)','Sous-vêtements (4 + 1 de secours)','Chaussettes (4 + 1 de secours)','1 pull','1 pantalon « dégueu »','1 jean','Pantalon habillé','Chemise','Pyjama','Kway','Tenue de sport','2e paire de chaussures',
      '# 🧴 Hygiène','Brosse à dents','Petite brosse','Dentifrice','Soins de peau','Déodorant','Parfum',
      '# 💻 Tech','Batterie externe','Chargeur de téléphone','Écouteurs','Ordinateur portable et son chargeur',
      '# 🐶 Kimchi','Laisse','Laisse rétractable','Longe','Collier','Friandises','Sacs à crottes','Truc à mâcher','Petscool','Balle','Corde','Gourde de Kimchi','Sac à dos de Kimchi',
      '# ⛺ Camping','Tente','Sacs de couchage','Matelas gonflables','Lampes frontales','Réchaud et gaz','Briquet','Gourde',
      '# 🎉 Bonus','Jeu de cartes','Liseuse','Peluche']],
    ['🌤️','Sortie à la journée',['# 🎒 Dans le sac','Gourde','Pique-nique','Batterie externe','Mouchoirs',
      '# 🌞 Météo','Crème solaire','Lunettes de soleil','Casquette','Veste de pluie',
      '# 🪪 Essentiels','Carte bancaire','Clés']],
    ['🐕','Avec Kimchi',['# 🍽️ Repas','Croquettes','Gamelles','Friandises',
      '# 🦮 Balade','Laisse et harnais','Sacs à crottes','Longe',
      '# 💊 Santé','Médicaments de Kimchi','Carnet de santé',
      '# 😴 Confort','Panier ou couverture','Jouet','Serviette pour le chien']],
    ['🏠','Sans Kimchi',['# 🐕 Organisation de la garde','Garde de Kimchi organisée','Clés pour le gardien','Numéro du véto donné',
      '# 🥣 À laisser au gardien','Croquettes','Médicaments de Kimchi','Carnet de santé']]];
  function packOf(tid){return kids(tid,'valise')[0]||null}
  function setPack(tid,items){var v=packOf(tid);items=items.slice(0,200);
    if(v)upd('voyages',v.id,{items:items});else addDoc('voyages',{trip:tid,type:'valise',title:'Valise',items:items,done:false})}
  function pitems(arr){return (arr||[]).map(function(x){return x.h?{h:x.h}:{t:x.t,done:!!x.done}})}
  function pcount(arr){return (arr||[]).filter(function(x){return !x.h}).length}
  function packCopy(fromId){var src=fromId&&packOf(fromId);if(!src||!vOpen)return;setPack(vOpen,src.items.map(function(x){return x.h?{h:x.h}:{t:x.t,done:false}}))}
  /* Listes types : lignes « Valise » sans voyage parent, dans le même onglet du Sheet */
  function tpls(){return S.voyages.filter(function(x){return x.type==='valise'&&!x.trip}).sort(function(a,b){return (a.createdAt||0)-(b.createdAt||0)})}
  function seedItems(lines){return lines.map(function(x){return /^#\s*/.test(x)?{h:x.replace(/^#\s*/,'')}:{t:x,done:false}})}
  function seedTpls(){if(V_OLD||!loaded.voyages||fromCache||tpls().length||lsGet('maison-tpl-seed')==='1')return;lsSet('maison-tpl-seed','1');lsSet('maison-tpl-v2','1');
    TPL_SEED.forEach(function(x){addDoc('voyages',{trip:'',type:'valise',title:x[1],emoji:x[0],items:seedItems(x[2]),done:false})})}
  /* 16/11 : les listes types passent en sections ; les 5 listes d'origine sont mises à niveau une seule fois */
  function upgradeTpls(){if(V_OLD||!loaded.voyages||fromCache||!tpls().length||lsGet('maison-tpl-v2')==='1')return;
    TPL_SEED.forEach(function(x){var tp=tpls().filter(function(t){return nrm(t.title)===nrm(x[1])})[0];
      if(tp&&!(tp.items||[]).some(function(it){return it.h}))upd('voyages',tp.id,{items:seedItems(x[2])})});
    lsSet('maison-tpl-v2','1')}
  function applyTpl(id){var tp=find('voyages',id);if(!tp||!vOpen)return;var p=packOf(vOpen),cur=pitems(p?p.items:[]),have={},n=0,curKey=null;
    cur.forEach(function(x){if(x.t)have[nrm(x.t)]=1});
    (tp.items||[]).forEach(function(x){
      if(x.h){curKey=nrm(x.h);if(!cur.some(function(y){return y.h&&nrm(y.h)===curKey}))cur.push({h:x.h});return}
      if(x.t&&!have[nrm(x.t)]){
        var at=cur.length;
        if(curKey!==null){for(var j=0;j<cur.length;j++)if(cur[j].h&&nrm(cur[j].h)===curKey){at=j+1;while(at<cur.length&&!cur[at].h)at++;break}}
        cur.splice(at,0,{t:x.t,done:false});have[nrm(x.t)]=1;n++}});
    if(n)setPack(vOpen,cur);toastMsg(n?'« '+tp.title+' » : '+n+' objet'+(n>1?'s':'')+' ajouté'+(n>1?'s':''):'Tout est déjà dans la valise')}
  function vPack(t){var v=packOf(t.id),items=v?v.items:[];
    var form='<form class="stepform" data-form="pack"><input class="in" maxlength="80" data-packinput required enterkeyhint="done" placeholder="Ajouter…" aria-label="Ajouter à la valise"><button class="btn" type="submit">+</button></form>';
    var T=tpls(),chips='<div class="lab">Ajouter une liste type</div><div class="tchips">'+T.map(function(tp){return '<button class="tchip" data-act="tpl-use" data-id="'+esc(tp.id)+'">'+esc((tp.emoji||'🧳')+' '+tp.title)+' <i>'+pcount(tp.items)+'</i></button>'}).join('')+
      '<button class="tchip ghost" data-act="tpl-mgr">⚙️ Gérer les listes</button></div>';
    if(!items.length){
      var others=trips().filter(function(o){var p=packOf(o.id);return o.id!==t.id&&p&&pcount(p.items)});
      return '<div class="vpack"><p class="empty">La valise est vide.</p>'+chips+
        (others.length?'<select class="in" data-pack-copy aria-label="Copier la valise d\'un autre voyage"><option value="">Ou copier la valise d\'un autre voyage…</option>'+others.map(function(o){return '<option value="'+esc(o.id)+'">'+esc(tEmo(o)+' '+o.title)+'</option>'}).join('')+'</select>':'')+
        '<div class="lab">Ou ajoute tes objets un par un</div>'+form+'</div>'}
    var nb=pcount(items),done=items.filter(function(x){return !x.h&&x.done}).length,pc=nb?Math.round(done/nb*100):0;
    /* tri : chaque section garde ses objets, les cochés descendent dans leur section */
    var secs=[],curS={h:null,rows:[]};
    items.forEach(function(x,i){if(x.h){if(curS.rows.length||curS.h)secs.push(curS);curS={h:x.h,rows:[]}}else curS.rows.push({x:x,i:i})});
    if(curS.rows.length||curS.h)secs.push(curS);
    var srt=[];secs.forEach(function(sc){if(sc.h)srt.push({hdr:sc.h});sc.rows.sort(function(a,b){return (a.x.done?1:0)-(b.x.done?1:0)||a.i-b.i}).forEach(function(r){srt.push(r)})});
    return '<div class="vpack"><div class="qc-prog"><div class="bar"><i style="width:'+pc+'%"></i></div><span>'+done+'/'+nb+(nb&&done===nb?' · prête ! 🎉':'')+'</span></div>'+form+
      '<ul class="steps">'+srt.map(function(o){if(o.hdr)return '<li class="vt-g pk-g">'+esc(o.hdr)+'</li>';var x=o.x,i=o.i;return '<li class="step'+(x.done?' done':'')+'"><button class="chk" data-act="pack-tog" data-i="'+i+'" aria-label="'+(x.done?'Ressortir : ':'Dans la valise : ')+esc(x.t)+'">'+CHECK+'</button><span>'+esc(x.t)+'</span><button class="sx" data-act="pack-del" data-i="'+i+'" aria-label="Retirer : '+esc(x.t)+'" title="Retirer">×</button></li>'}).join('')+'</ul>'+
      '<div class="prow">'+(done?'<button class="lnk" data-act="pack-reset">'+UNDO+'Tout décocher</button>':'')+'<button class="lnk" data-act="tpl-from-pack">💾 Enregistrer comme liste type</button></div>'+chips+'</div>'}
  /* Départ = date et heure de l'aller, enregistrées sur le voyage lui-même */
  function departAt(t){if(!t.start)return null;var h=hPart(t.start);return h?{d:new Date(dPart(t.start)+'T'+h),exact:true}:{d:parse(dPart(t.start)),exact:false}}
  /* Compte à rebours façon panneau d'aéroport : une case par chiffre, qui bascule quand il change */
  function flapParts(ms){var s=Math.max(0,Math.floor(ms/1000));return [String(Math.floor(s/86400)).padStart(2,'0'),pad(Math.floor(s%86400/3600)),pad(Math.floor(s%3600/60)),pad(s%60)]}
  function flapInner(ms){var L=['jours','heures','min','sec'];
    return flapParts(ms).map(function(v,i){return '<span class="fg"><span class="fd">'+v.split('').map(function(c){return '<i><b>'+c+'</b></i>'}).join('')+'</span><small>'+L[i]+'</small></span>'}).join('<span class="fsep" aria-hidden="true"><b></b><b></b></span>')}
  function tickFlaps(){var now=Date.now();
    [].forEach.call(document.querySelectorAll('.flap[data-cd]'),function(el){var p=flapParts(Number(el.getAttribute('data-cd'))-now),G=el.querySelectorAll('.fd');
      if(G.length!==4||G[0].children.length!==p[0].length){el.innerHTML=flapInner(Number(el.getAttribute('data-cd'))-now);return}
      p.forEach(function(v,i){var C=G[i].children;for(var k=0;k<C.length;k++){var b=C[k].firstChild;if(b.textContent!==v[k]){b.textContent=v[k];C[k].classList.remove('flip');void C[k].offsetWidth;C[k].classList.add('flip')}}});
      el.setAttribute('aria-label','Départ dans '+Number(p[0])+' jours, '+Number(p[1])+' heures et '+Number(p[2])+' minutes')})}
  setInterval(function(){if(!document.hidden)tickFlaps()},1000);
  function countdownHtml(t){var st=tripState(t);
    if(st.k==='now'){var r=hPart(t.end)&&dPart(t.end)===iso(new Date())?' · retour aujourd\'hui à '+hPart(t.end):'';return '<span class="vcd-now">🌴 En plein voyage · jour '+st.day+' sur '+st.tot+esc(r)+'</span>'}
    if(st.k==='past')return '<span class="vcd-past">Voyage terminé</span>';
    var da=departAt(t);if(!da)return '<span class="vcd-past">Choisis la date de départ pour lancer le compte à rebours</span>';
    return '<span class="flap" role="timer" data-cd="'+da.d.getTime()+'">'+flapInner(da.d-Date.now())+'</span>'+
      '<span class="vcd-sub">Départ '+esc(relDay(dPart(t.start)))+(da.exact?' à '+esc(hPart(t.start)):'')+'</span>'}
  function vSecH(ic,lab,type){return '<div class="vsec-h"><h3>'+ic+' '+lab+'</h3>'+(type?'<button class="mini" data-act="v-add" data-v="'+type+'">+ Ajouter</button>':'')+'</div>'}
  function vStay(k){var btn=k.place?'<a class="btn ghost" href="'+esc(mapsUrl(k.place))+'" target="_blank" rel="noopener noreferrer">📍 Plan ↗</a>':'';
    return '<article class="vcard"><div class="vc-top"><div class="vc-h" role="button" tabindex="0" data-act="v-item" data-id="'+esc(k.id)+'" aria-label="Modifier : '+esc(k.title)+'"><span class="em" aria-hidden="true">'+(k.hk==='ami'?'🏡':'🛏️')+'</span><div class="main"><span class="t">'+esc(k.title)+'</span>'+(k.place?'<span class="sub">'+esc(k.place)+'</span>':'')+(k.notes?'<span class="vmeta">'+esc(k.notes)+'</span>':'')+'</div></div>'+btn+'</div></article>'}
  /* Trucs à faire du voyage (avant, sur place, après) : checklist comme une quête */
  var WHEN=[['avant','Avant'],['place','Sur place'],['apres','Après']],WHENL={avant:'Avant le départ',place:'Sur place',apres:'Au retour'};
  function whenOf(k){return WHENL[k.when]?k.when:'place'}
  function defWhen(t){var k=tripState(t).k;return k==='now'?'place':k==='past'?'apres':'avant'}
  function vTodo(t){var A=kids(t.id,'activite').sort(function(a,b){return (a.createdAt||0)-(b.createdAt||0)}),dn=A.filter(function(x){return x.done}).length,w=vtWhen||defWhen(t);
    var h='<div class="vsec-h"><h3>✅ Trucs à faire</h3></div><section class="vtodo">';
    if(A.length)h+='<div class="qc-prog"><div class="bar"><i style="width:'+Math.round(dn/A.length*100)+'%"></i></div><span>'+dn+'/'+A.length+'</span></div>';
    WHEN.forEach(function(g){var L=A.filter(function(x){return whenOf(x)===g[0]});if(!L.length)return;
      h+='<div class="vt-g">'+WHENL[g[0]]+'</div><ul class="tq-steps">'+L.map(function(k){var id=esc(k.id);
        return '<li class="tq-step'+(k.done?' done':'')+'"><button class="chk" data-act="v-done" data-id="'+id+'" aria-label="'+(k.done?'Pas encore fait : ':'Fait : ')+esc(k.title)+'">'+CHECK+'</button><button class="tq-st" data-act="v-item" data-id="'+id+'" aria-label="Modifier : '+esc(k.title)+'">'+esc(k.title)+(k.start?'<small class="vt-d">'+esc(cap(fmtDay(dPart(k.start))))+'</small>':'')+'</button></li>'}).join('')+'</ul>'});
    h+='<form class="vt-add" id="f-vtodo"><div class="vt-when" role="radiogroup" aria-label="Quand">'+WHEN.map(function(g){return '<button type="button" class="vtw'+(w===g[0]?' on':'')+'" role="radio" aria-checked="'+(w===g[0])+'" data-act="vt-when" data-v="'+g[0]+'">'+g[1]+'</button>'}).join('')+'</div>'+
      '<div class="vt-row"><input class="in" id="vt-in" maxlength="120" autocomplete="off" placeholder="Ajouter…" aria-label="Nouveau truc à faire"><button class="btn">OK</button></div></form>';
    return h+'</section>'}
  function vMain(t){var h='';
    var sD=dPart(t.start),eD=dPart(t.end);
    var dtxt=sD&&eD?fmtDay(sD,{day:'numeric',month:'short'})+' → '+fmtDay(eD,{day:'numeric',month:'short'}):sD?fmtDay(sD,{day:'numeric',month:'short'}):'';
    var hr=function(lab,p,v){return '<label class="vi-hr"><span>'+lab+'</span><input class="in" type="time" data-trip="'+p+'T" value="'+esc(hPart(v))+'" aria-label="'+lab+' : heure"></label>'};
    h+='<section class="vinfo"><div class="vi-row"><button type="button" class="ibtn'+(vEmoOpen?' open':'')+'" data-act="trip-emo-tog" aria-label="Changer l\'icône">'+esc(tEmo(t))+'</button>'+
      '<input class="in vi-title" maxlength="80" data-trip="title" value="'+esc(t.title)+'" aria-label="Destination" placeholder="Destination"></div>'+
      (vEmoOpen?'<div class="emos pop">'+TRIPEMO.map(function(e){return '<button type="button" class="emo'+(t.emoji===e?' on':'')+'" data-act="trip-emo" data-e="'+e+'" aria-label="Icône '+e+'">'+e+'</button>'}).join('')+'</div>':'')+
      '<div class="qdrow"><button type="button" class="in qdbtn'+(vCal?' open':'')+(dtxt?' set':'')+'" data-act="vcal" data-id="'+esc(t.id)+'" aria-expanded="'+!!vCal+'">'+(dtxt||'Choisir les dates')+'</button></div>'+
      (vCal?rangeCal(sD,eD,vCalM,'vcal',t.id):'')+
      '<div class="vi-hrs">'+hr('🚆 Départ','start',t.start)+hr('🏠 Retour','end',t.end)+'</div>'+
      '</section>';
    var H=kids(t.id,'logement').sort(byStart);
    h+=vSecH('🛏️','Hébergement','logement')+(H.length?H.map(vStay).join(''):'<p class="vempty">Pas encore d\'hébergement.</p>');
    h+=vTodo(t);
    var P=packOf(t.id),pn=P?pcount(P.items):0,pd=P?P.items.filter(function(x){return !x.h&&x.done}).length:0;
    h+='<button class="vfold" data-act="pack-fold" aria-expanded="'+vPackOpen+'"><span>🧳 Valise</span><i>'+(pn?pd+'/'+pn:'vide')+'</i><b>'+(vPackOpen?'▾':'▸')+'</b></button>'+(vPackOpen?vPack(t):'');
    h+='<div class="vdel"><button class="lnk del" data-act="trip-del">'+(vDelConfirm?'Oui, supprimer « '+esc(t.title)+' » et tout son contenu':'Supprimer ce voyage')+'</button>'+(vNew===t.id?'<button class="btn valid vi-ok" data-act="trip-ok">Valider</button>':'')+'</div>';
    return h}
  function renderVView(){if(!vOpen)return;var B=$('vv-body');if(!B)return;
    var ae=document.activeElement,t=find('voyages',vOpen);
    /* un doigt est posé sur la page : la reconstruire maintenant avalerait l'appui */
    if(vPressed&&!vForce)return;
    if(vSkip||ae&&$('vview').contains(ae)&&((ae.tagName==='INPUT'||ae.tagName==='SELECT')&&ae.value||ae.hasAttribute('data-trip'))){if(t)$('vv-title').textContent=tEmo(t)+' '+t.title;return}
    if(!t||t.type!=='voyage'){if(loaded.voyages&&!fromCache)vview(null,true);else B.innerHTML='<p class="empty">Chargement…</p>';return}
    var st=tripState(t);
    $('vv-title').textContent=tEmo(t)+' '+t.title;
    $('vv-sub').textContent=spanTxt(st.sp)+(st.k==='nodate'?'':' · '+tripBadge(st));
    var vi=$('vt-in'),keep=vi?vi.value:'';
    B.innerHTML=vMain(t);
    vi=$('vt-in');if(vi&&keep)vi.value=keep;if(vi&&vtFocus){vtFocus=false;try{vi.focus({preventScroll:true})}catch(e){vi.focus()}}
  }
  function tripDelete(id){var all=[find('voyages',id)].concat(kids(id)).filter(Boolean);if(!all.length)return;lastMulti=JSON.parse(JSON.stringify(all));
    vDelConfirm=false;if(vOpen===id)vview(null,true);
    all.forEach(function(o){delDoc('voyages',o.id)});
    var el=$('toast');el.innerHTML='<span>Voyage supprimé</span><button type="button" data-act="undo-multi">Annuler</button>';el.hidden=false;
    clearTimeout(toastT);toastT=setTimeout(function(){lastMulti=null;hideToast()},8000)}
  /* Champs du voyage : enregistrés sans redessiner la page, pour ne pas perdre le champ suivant en cours de saisie */
  var vSkip=false;
  var vCal=false,vCalM=null,vCalStep=0;   /* 1 = on attend le jour du retour */
  var vForce=false;
  function vPaint(){vForce=true;try{renderVView()}finally{vForce=false}}
  function tripField(f,v){vSkip=true;try{tripField_(f,v)}finally{vSkip=false}}
  function tripField_(f,v){var t=vOpen&&find('voyages',vOpen);if(!t)return;
    if(f==='title'){var sp=splitEmoji(v);if(!sp.title){renderVView();return}var d={title:sp.title};if(sp.emoji)d.emoji=sp.emoji;upd('voyages',t.id,d);return}
    if(f==='link'){vBilEdit=false;upd('voyages',t.id,{link:safeUrl(v)});return}
    var c={sD:dPart(t.start),sT:hPart(t.start),eD:dPart(t.end),eT:hPart(t.end)},k={startD:'sD',startT:'sT',endD:'eD',endT:'eT'}[f];if(!k)return;
    c[k]=k.charAt(1)==='D'?(nDate(v)||''):(/^\d{2}:\d{2}/.test(v)?v.slice(0,5):'');
    if(k==='sD'&&c.sD&&(!c.eD||c.eD<c.sD))c.eD=c.sD;if(k==='eD'&&c.eD&&c.sD&&c.eD<c.sD)c.sD=c.eD;
    var comb=function(D,T){return D?D+(T?' '+T:''):''};
    upd('voyages',t.id,{start:comb(c.sD,c.sT),end:comb(c.eD,c.eT)})}
  setInterval(function(){if(document.hidden)return;if(vOpen)renderVView();else if(TAB==='voyage')renderTrips()},60000);

  /* Fiches d'édition (pop-up) : hébergement, activité */
  function tOpen(type,id,trip){var o=id?find('voyages',id):null,d;
    d=o?JSON.parse(JSON.stringify(o)):{type:type,trip:trip||'',title:''};d.sD=dPart(d.start);
    tEdit={id:id||'new',type:type,d:d};iconOpen=false;projId=null;openId=null;wishOpen=null;evEdit=null;tplMgr=false;tplEdit=null;renderSheet();
    var f=document.querySelector('.sheet-card [data-tf="title"]');if(f&&!id)f.focus()}
  function tPanel(){var e=tEdit,d=e.d,ty=e.type,isNew=e.id==='new';
    var inp=function(f,lab,ph,max){return '<div><div class="lab">'+lab+'</div><input class="in" maxlength="'+(max||120)+'" data-tf="'+f+'" value="'+esc(d[f]==null?'':d[f])+'" placeholder="'+esc(ph||'')+'" aria-label="'+esc(lab)+'"></div>'};
    var notes=function(lab,ph){return '<div class="lab">'+lab+'</div><textarea class="in notes" maxlength="1000" data-tf="notes" rows="2" placeholder="'+esc(ph)+'" aria-label="'+esc(lab)+'">'+esc(d.notes||'')+'</textarea>'};
    var h='<div class="panel tform"><div class="pj-title">'+(ty==='logement'?(isNew?'Nouvel hébergement':'Hébergement'):(isNew?'Nouveau truc à faire':'Truc à faire'))+'</div>';
    if(ty==='logement'){var hk=d.hk==='ami'?'ami':'loc';
      h+='<div><div class="lab">On dort où ?</div><div class="vt-when">'+[['ami','🏡 Chez quelqu\'un'],['loc','🏨 Hôtel / location']].map(function(g){return '<button type="button" class="vtw'+(hk===g[0]?' on':'')+'" data-act="tf-set" data-f="hk" data-v="'+g[0]+'">'+g[1]+'</button>'}).join('')+'</div></div>'+
        (hk==='ami'?inp('title','Chez qui ?','Chez Mamie, chez Léa…')+inp('place','Adresse (facultatif)','',200):inp('title','Nom','Hôtel, location…')+inp('place','Adresse','',200))+
        notes('Infos utiles (facultatif)',hk==='ami'?'Code porte, étage, ce qu\'on apporte…':'Heure d\'arrivée, réservation…');}
    else{var wn=WHENL[d.when]?d.when:'place';h+=inp('title','Quoi','')+
      '<div><div class="lab">Quand</div><div class="vt-when">'+WHEN.map(function(g){return '<button type="button" class="vtw'+(wn===g[0]?' on':'')+'" data-act="tf-set" data-f="when" data-v="'+g[0]+'">'+g[1]+'</button>'}).join('')+'</div></div>'+
      '<div><div class="lab">Jour (facultatif)</div><input class="in" type="date" data-tf="sD" value="'+esc(d.sD||'')+'" aria-label="Jour"></div>'+notes('Note (facultatif)','')}
    h+='<div class="prow">'+(isNew?'':'<button class="lnk del" data-act="tf-del">Supprimer</button>')+'<button class="btn valid" data-act="tf-save">'+(isNew?'Ajouter':'Valider')+'</button></div></div>';
    return h}
  function tSave(){var e=tEdit;if(!e)return;var d=e.d,sp=splitEmoji(d.title||''),title=sp.title||(e.type==='logement'?(d.hk==='ami'?'Chez des amis':'Hébergement'):'');
    if(!title){var ti=document.querySelector('.sheet-card [data-tf="title"]');if(ti)ti.focus();return}
    var clip=function(v,n){return String(v==null?'':v).trim().slice(0,n)};
    var data={title:title,notes:clip(d.notes,1000)};
    if(e.type==='logement'){data.place=clip(d.place,200);data.hk=d.hk==='ami'?'ami':'loc'}
    else{data.title=(sp.emoji?sp.emoji+' ':'')+title;data.start=nDate(d.sD)||'';data.when=WHENL[d.when]?d.when:'place'}
    tEdit=null;
    if(e.id==='new'){data.type=e.type;data.trip=d.trip;data.done=false;addDoc('voyages',data)}else upd('voyages',e.id,data);
    renderSheet()}
  function tDel(){var e=tEdit;if(!e||e.id==='new')return;tEdit=null;renderSheet();delUndo('voyages',e.id,'Supprimé')}
  /* Gestion des listes types (pop-up) */
  var vNew=null;
  var tplMgr=false,tplEdit=null,vBilEdit=false,bilPop=null;
  /* Billets : pop-up de confirmation avant d'ouvrir un lien externe, ou pour le régler */
  function bilPanel(){var t=vOpen&&find('voyages',vOpen);if(!t)return '';var lk=safeUrl(t.link),dom=lk.replace(/^https?:\/\/(www\.)?/,'').split('/')[0];
    var form='<div class="lab">Lien vers les billets</div><input class="in" type="url" inputmode="url" maxlength="500" data-bil value="'+esc(t.link||'')+'" placeholder="https://…" aria-label="Lien vers les billets">';
    if(lk&&!bilPop.edit)return '<div class="panel bil"><div class="pj-title">🎟️ Billets</div><div class="bil-warn">⚠️ Attention, cela va ouvrir un lien externe :<b>'+esc(dom)+'</b></div>'+
      '<div class="prow bil-row"><button class="btn ghost" data-act="bil-edit">Modifier le lien</button><a class="btn valid" href="'+esc(lk)+'" target="_blank" rel="noopener noreferrer" data-close>Valider</a></div></div>';
    return '<div class="panel bil"><div class="pj-title">🎟️ Billets</div>'+(lk?'':'<div class="bil-warn">⚠️ Attention, aucun lien programmé pour les billets.</div>')+form+
      '<div class="prow bil-row">'+(lk?'<button class="btn ghost" data-act="bil-cancel">Annuler</button>':'')+'<button class="btn valid" data-act="bil-save">Enregistrer</button></div></div>'}
  function bilSave(){var i=document.querySelector('.sheet-card [data-bil]'),v=i?i.value.trim():'';var u=v?safeUrl(v):'';
    if(v&&!u){i.focus();toastMsg('Lien invalide');return}
    if(vOpen)upd('voyages',vOpen,{link:u});bilPop=u?{edit:false}:{edit:true};renderSheet();if(u)toastMsg('Lien des billets enregistré')}
  function tplPanel(){
    if(tplEdit){var e=tplEdit;
      return '<div class="panel tform"><div class="pj-title">'+(e.id==='new'?'Nouvelle liste type':'Modifier la liste type')+'</div><div class="lab">Nom</div>'+
        iconField(e.emoji||'🧳','data-tpl="title"',e.title||'','','data-act="tpl-emo"',TPLEMO,e.emoji)+
        '<div class="lab">Objets ('+e.items.filter(function(x){return !/^#\s*/.test(x)}).length+')</div>'+(e.items.length?'<ul class="steps tpl-items">'+e.items.map(function(x,i){return /^#\s*/.test(x)?'<li class="vt-g pk-g">'+esc(x.replace(/^#\s*/,''))+'<button class="sx" data-act="tpl-rm" data-i="'+i+'" aria-label="Retirer la catégorie" title="Retirer">×</button></li>':'<li class="step"><span>'+esc(x)+'</span><button class="sx" data-act="tpl-rm" data-i="'+i+'" aria-label="Retirer : '+esc(x)+'" title="Retirer">×</button></li>'}).join('')+'</ul>':'<div class="sub">Pas encore d\'objet.</div>')+
        '<form class="stepform" data-form="tplitem"><input class="in" maxlength="80" data-tplinput required enterkeyhint="done" placeholder="Ajouter un objet" aria-label="Ajouter un objet"><button class="btn" type="submit">+</button><button class="btn ghost" type="button" data-act="tpl-cat" title="Ajouter comme titre de catégorie" aria-label="Ajouter comme titre de catégorie">🏷️</button></form>'+
        '<div class="prow"><button class="lnk" data-act="tpl-mgr">‹ Toutes les listes</button><button class="btn valid" data-act="tpl-save">Valider</button></div></div>'}
    var T=tpls();
    return '<div class="panel"><div class="pj-title">Listes types 🧳</div><div class="hint">Elles servent de modèle pour remplir la valise d\'un voyage.</div>'+
      (T.length?T.map(function(tp){return '<div class="trow"><button class="trow-m" data-act="tpl-edit" data-id="'+esc(tp.id)+'"><span>'+esc((tp.emoji||'🧳')+' '+tp.title)+'</span><small>'+pcount(tp.items)+' objets ›</small></button><button class="sx" data-act="tpl-del" data-id="'+esc(tp.id)+'" aria-label="Supprimer la liste '+esc(tp.title)+'" title="Supprimer">×</button></div>'}).join(''):'<p class="empty">Aucune liste type.</p>')+
      '<div class="prow"><button class="btn" data-act="tpl-new">+ Nouvelle liste type</button></div></div>'}
  function tplSave(){var e=tplEdit;if(!e)return;var sp=splitEmoji(e.title||''),title=sp.title.trim();
    if(!title){var ti=document.querySelector('.sheet-card [data-tpl="title"]');if(ti)ti.focus();return}
    var data={title:title,emoji:sp.emoji||e.emoji||'🧳',items:e.items.map(function(x){return /^#\s*/.test(x)?{h:x.replace(/^#\s*/,'')}:{t:x,done:false}})};
    if(e.id==='new'){data.trip='';data.type='valise';data.done=false;addDoc('voyages',data)}else upd('voyages',e.id,data);
    toastMsg('Liste type « '+title+' » enregistrée');tplEdit=null;tplMgr=true;renderSheet()}
  function toastMsg(m){var el=$('toast');if(!el)return;el.innerHTML='<span>'+esc(m)+'</span>';el.hidden=false;clearTimeout(toastT);toastT=setTimeout(hideToast,2200)}
  /* Gestion des clics de la partie Voyages. Renvoie true si le clic a été traité. */
  function vClick(a,b,id){var it,t;
    if(a==='trip-open'){if(id){vEmoOpen=false;vDelConfirm=false;vBilEdit=false;if(TAB!=='voyage')setTab('voyage');vview(id,true)}}
    else if(a==='trip-new'){if(V_OLD){toastMsg('Publie d\'abord la nouvelle version du script Google');return true}var nid=addDoc('voyages',{type:'voyage',trip:'',title:'Nouveau voyage',emoji:'🚆',start:'',end:'',done:false});
      vNew=nid;vEmoOpen=false;vDelConfirm=false;vBilEdit=false;setTab('voyage');vview(nid,true);
      setTimeout(function(){var ti=document.querySelector('#vv-body [data-trip="title"]');if(ti){ti.focus();ti.select()}},60)}
    else if(a==='trips-past'){showPast=!showPast;renderTrips()}
    else if(a==='vview-close'){vCal=false;vCalStep=0;vview(null,true)}
    else if(a==='trip-ok'){var tt=vOpen&&find('voyages',vOpen);if(tt){
        [].forEach.call(document.querySelectorAll('#vv-body [data-trip]'),function(inp){var f=inp.getAttribute('data-trip'),cur=f==='title'?tt.title:f==='startD'?dPart(tt.start):f==='startT'?hPart(tt.start):f==='endD'?dPart(tt.end):f==='endT'?hPart(tt.end):null;
          if(cur!==null&&inp.value!==cur){tt=find('voyages',vOpen);tripField(f,inp.value)}});
        vNew=null;toastMsg('Voyage « '+find('voyages',vOpen).title+' » créé');vview(null,true)}}
    else if(a==='bil-open'){if(vOpen){bilPop={edit:false};tEdit=null;tplMgr=false;tplEdit=null;renderSheet();var bi=document.querySelector('.sheet-card [data-bil]');if(bi)bi.focus()}}
    else if(a==='bil-edit'){if(bilPop){bilPop.edit=true;renderSheet();var bi2=document.querySelector('.sheet-card [data-bil]');if(bi2){bi2.focus();bi2.select()}}}
    else if(a==='bil-cancel'){if(bilPop){bilPop.edit=false;renderSheet()}}
    else if(a==='bil-save'){bilSave()}
    else if(a==='tpl-use'){applyTpl(id)}
    else if(a==='tpl-mgr'){seedTpls();upgradeTpls();tplMgr=true;tplEdit=null;iconOpen=false;tEdit=null;renderSheet()}
    else if(a==='tpl-cat'){if(tplEdit){var tci=document.querySelector('.sheet-card [data-tplinput]'),tcv=tci?tci.value.trim().slice(0,80):'';if(!tcv){if(tci)tci.focus();return}tplEdit.items.push('# '+tcv.replace(/^#\s*/,''));renderSheet();var tci2=document.querySelector('.sheet-card [data-tplinput]');if(tci2)tci2.focus()}}
    else if(a==='tpl-new'){tplEdit={id:'new',emoji:'🧳',title:'',items:[]};iconOpen=false;renderSheet()}
    else if(a==='tpl-edit'){it=find('voyages',id);if(it){tplEdit={id:id,emoji:it.emoji||'🧳',title:it.title,items:(it.items||[]).map(function(x){return x.h?'# '+x.h:x.t})};iconOpen=false;renderSheet()}}
    else if(a==='tpl-from-pack'){t=vOpen&&packOf(vOpen);if(t){tplEdit={id:'new',emoji:'🧳',title:'',items:t.items.map(function(x){return x.h?'# '+x.h:x.t})};tplMgr=true;iconOpen=false;renderSheet();var tt=document.querySelector('.sheet-card [data-tpl="title"]');if(tt)tt.focus()}}
    else if(a==='tpl-emo'){if(tplEdit){tplEdit.emoji=b.getAttribute('data-e');iconOpen=false;renderSheet()}}
    else if(a==='tpl-rm'){if(tplEdit){tplEdit.items.splice(Number(b.getAttribute('data-i')),1);renderSheet()}}
    else if(a==='tpl-save'){tplSave()}
    else if(a==='tpl-del'){it=find('voyages',id);if(it){delUndo('voyages',id,'Liste « '+it.title+' » supprimée');renderSheet()}}
    else if(a==='trip-emo-tog'){vEmoOpen=!vEmoOpen;renderVView()}
    else if(a==='trip-emo'){vEmoOpen=false;if(vOpen)upd('voyages',vOpen,{emoji:b.getAttribute('data-e')})}
    else if(a==='pack-fold'){vPackOpen=!vPackOpen;if(vPackOpen){seedTpls();upgradeTpls()}renderVView()}
    else if(a==='trip-del'){if(!vOpen)return true;if(!vDelConfirm){vDelConfirm=true;renderVView()}else tripDelete(vOpen)}
    else if(a==='v-add'){if(V_OLD){toastMsg('Publie d\'abord la nouvelle version du script Google');return true}if(vOpen)tOpen(b.getAttribute('data-v'),null,vOpen)}
    else if(a==='v-item'){it=find('voyages',id);if(it&&(it.type==='logement'||it.type==='activite'))tOpen(it.type,id)}
    else if(a==='v-done'){it=find('voyages',id);if(it)updUndo('voyages',id,{done:!it.done},it.done?'Remis à faire':'Fait ✓')}
    else if(a==='vt-when'){vtWhen=b.getAttribute('data-v');vtFocus=!!$('vt-in')&&document.activeElement===$('vt-in');renderVView()}
    else if(a==='copy'){var v=b.getAttribute('data-v')||'';try{navigator.clipboard.writeText(v).then(function(){toastMsg('Référence copiée : '+v)},function(){toastMsg(v)})}catch(err){toastMsg(v)}}
    else if(a==='tf-set'){if(tEdit){var f=b.getAttribute('data-f'),val=b.getAttribute('data-v');if(f==='emoji'){tEdit.d[f]=val;if(f==='emoji')iconOpen=false;renderSheet()}else if(f==='when'){tEdit.d.when=val;renderSheet()}else{tEdit.d[f]=val;renderSheet()}}}
    else if(a==='tf-save'){tSave()}
    else if(a==='tf-del'){tDel()}
    else if(a==='undo-multi'){if(lastMulti){var l=lastMulti;lastMulti=null;hideToast();l.forEach(function(o){if(!find('voyages',o.id)){S.voyages.push(o);shWrite('voyages',o)}});render()}}
    else if(a==='pack-tog'||a==='pack-del'){t=vOpen&&packOf(vOpen);if(t){var items=pitems(t.items),i=Number(b.getAttribute('data-i'));
      if(items[i]){if(a==='pack-tog')items[i].done=!items[i].done;else items.splice(i,1);setPack(vOpen,items)}}}
    else if(a==='pack-reset'){t=vOpen&&packOf(vOpen);if(t)updUndo('voyages',t.id,{items:t.items.map(function(x){return x.h?{h:x.h}:{t:x.t,done:false}})},'Valise décochée')}
    else return false;
    return true}

  /* À venir : événements Google Agenda (lus par le script, en lecture seule) */
  var eventIcons=[
    [/\bsarah mamane\b/,'👶'],
    [/\bflights?\b/,'✈️'],
    [/\bsoirees?\b/,'🎉'],
    [/\b(?:foot|aja)\b/,'⚽'],
    [/\bcombats?\b/,'🥊'],
    [/\bweek(?:[\s‑–-]+)?ends?\b/,'🚗'],
    [/\b(?:voyages?|vacances?)\b/,'☀️']
  ];
  function eventTitle(e,fallback){
    var title=EVN[e.id]||e.summary||fallback;
    if(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\u20E3]/u.test(title))return title;
    var normalized=nrm(title);
    var rule=eventIcons.find(function(pair){return pair[0].test(normalized)});
    return rule?rule[1]+' '+title:title;
  }
  function evInfo(e){
    var s=e.start||{},d,allDay=false;
    if(s.dateTime){d=new Date(s.dateTime)}else if(s.date){d=parse(s.date);allDay=true}else return null;
    if(isNaN(d.getTime()))return null;
    var day=new Date(d);day.setHours(0,0,0,0);
    return {d:d,allDay:allDay,n:Math.round((day-t0())/864e5)};
  }
  function renderCal(){
    var el=$('l-cal'),st=cal.status,crr=$('cal-r');if(crr&&st!=='ok')crr.hidden=true;
    if(st==='ok'){
      var nHid=cal.events.filter(function(e){return e&&HID.indexOf(e.id)>=0}).length;
      var all=cal.events.filter(function(e){return e&&e.status!=='cancelled'&&((HID.indexOf(e.id)>=0)===showHid)}).map(function(e){return {e:e,i:evInfo(e)}}).filter(function(x){return x.i&&x.i.n>=0});
      var toSun=(7-new Date().getDay())%7,lim={week:toSun,weeks:toSun+14,month:Math.max(30,toSun)}[calRange];if(lim==null)lim=toSun;
      var wk=all.filter(function(x){return x.i.n<=toSun}),later=all.filter(function(x){return x.i.n>toSun&&x.i.n<=lim}).slice(0,30);
      var tfmt=function(i){return i.allDay?'Toute la journée':i.d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})};
      var wdn=function(d){return cap(d.toLocaleDateString('fr-FR',{weekday:'short'}).replace('.',''))};
      var big=wk.map(function(x){
        var i=x.i,d=i.d,day=i.n<=0?"Aujourd'hui":i.n===1?'Demain':cap(d.toLocaleDateString('fr-FR',{weekday:'long'}));
        return '<div class="row evrow"'+(showHid?'':' role="button" tabindex="0" data-act="ev-edit" data-id="'+esc(x.e.id)+'" title="Renommer"')+'><div class="date-badge"><b>'+d.getDate()+'</b><span>'+esc(d.toLocaleDateString('fr-FR',{month:'short'}).replace('.',''))+'</span></div>'+
          '<div class="main"><span class="t">'+esc(eventTitle(x.e,'Sans titre'))+'</span><span class="sub"><strong>'+esc(day)+'</strong> · '+esc(tfmt(i))+'</span></div>'+hideBtn(x.e.id,showHid)+'</div>';
      }).join('');
      var small=later.map(function(x){
        var i=x.i;
        return '<div class="mini-ev evrow"'+(showHid?'':' role="button" tabindex="0" data-act="ev-edit" data-id="'+esc(x.e.id)+'" title="Renommer"')+'><b>'+esc(wdn(i.d)+' '+i.d.getDate()+' '+i.d.toLocaleDateString('fr-FR',{month:'short'}).replace('.',''))+'</b><span>'+esc(eventTitle(x.e,'Sans titre'))+'</span><i>'+(i.allDay?'':esc(tfmt(i)))+'</i>'+hideBtn(x.e.id,showHid)+'</div>';
      }).join('');
      el.innerHTML=(big||'<p class="empty">'+(showHid?'Aucun événement masqué.':'Rien de prévu cette semaine.')+'</p>')+(small?'<div class="sec-label">'+(calRange==='month'?'Plus tard ce mois-ci':'Semaines suivantes')+'</div>'+small:'')+((nHid||showHid)?'<button class="lnk" data-act="ev-toggle">'+(showHid?'← Retour':'Masqués ('+nHid+')')+'</button>':'');
      var cr=$('cal-r');if(cr){cr.hidden=showHid;cr.innerHTML=[['week','En cours'],['weeks','3 semaines'],['month','1 mois']].map(function(o){return '<button type="button" class="'+(calRange===o[0]?'on':'')+'" data-act="cal-range" data-v="'+o[0]+'" aria-pressed="'+(calRange===o[0])+'">'+o[1]+'</button>'}).join('')}
      el.scrollTop=0;
    }else if(st==='loading'){el.innerHTML='<p class="empty">Chargement…</p>'}
    else{el.innerHTML='<p class="empty">L\'agenda ne répond pas pour le moment.<br><button class="btn" data-act="cal-go">Réessayer</button></p>'}
  }
  var calRange=lsGet('maison-cal-range')||'week',HID=[],showHid=false,EVN={},evEdit=null;
  function hideBtn(id,on){return '<button class="evx" data-act="ev-hide" data-id="'+esc(id)+'" aria-label="'+(on?'Réafficher':'Masquer')+'" title="'+(on?'Réafficher':'Masquer')+'">'+(on?UNDO:'×')+'</button>'}
  function evSave(){
    if(!evEdit||evEdit.status==='loading')return;var edit=evEdit,v=String(edit.v||'').trim().slice(0,120);if(!v)return;
    if(v===edit.event.summary){evEdit=null;renderSheet();return}
    edit.status='loading';edit.error='';renderSheet();
    api('agendaRename',{sources:edit.event.sources,title:v}).then(function(){
      edit.event.summary=v;delete EVN[edit.id];saveSetting('eventNames',EVN);evEdit=null;renderSheet();renderCal();renderAgenda();renderHub();toastMsg('Événement renommé dans Google Agenda ✓');integrationAt=0;refreshIntegrations(true)
    }).catch(function(error){if(authFail(error))return;edit.status='idle';edit.error='Le nom n’a pas pu être modifié dans Google Agenda.';evEdit=edit;renderSheet()})
  }
  function setHid(list){HID=list;saveSetting('hiddenEvents',list);renderCal();renderAgenda();renderHub()}
  var agendaDeleteId=null;
  function openAgendaDelete(id){
    var event=cal.events.find(function(item){return item.id===id}),dialog=$('agenda-delete-dialog');
    if(!event||!event.sources||!event.sources.length||!dialog)return;
    agendaDeleteId=id;var title=$('agenda-delete-title');if(title)title.textContent='Supprimer « '+eventTitle(event,'cet événement')+' » ?';dialog.showModal()
  }
  function closeAgendaDelete(){var dialog=$('agenda-delete-dialog');if(dialog&&dialog.open)dialog.close();agendaDeleteId=null}
  function confirmAgendaDelete(){
    var id=agendaDeleteId,event=cal.events.find(function(item){return item.id===id});if(!event||!event.sources)return closeAgendaDelete();
    var tripEvent=cal.tripEvents&&cal.tripEvents.find(function(item){return item.id===id});
    if(tripEvent)cal.tripEvents=cal.tripEvents.filter(function(item){return item.id!==id});
    closeAgendaDelete();cal.events=cal.events.filter(function(item){return item.id!==id});renderCal();render();
    api('agendaDelete',{sources:event.sources}).then(function(){toastMsg('Événement supprimé de Google Agenda ✓');integrationAt=0;refreshIntegrations(true)}).catch(function(error){
      if(authFail(error))return;if(tripEvent&&cal.tripEvents&&!cal.tripEvents.some(function(item){return item.id===id}))cal.tripEvents.push(tripEvent);cal.events.push(event);cal.events.sort(function(a,b){var x=a.start.date||a.start.dateTime,y=b.start.date||b.start.dateTime;return x<y?-1:x>y?1:0});renderCal();render();toastMsg('La suppression a échoué. Réessaie.')
    })
  }

  var W=null;
  function wIcon(c,day){
    var cloud='<path d="M15 35a7 7 0 0 1-.6-13.97A11 11 0 0 1 35.3 19.4 7.8 7.8 0 0 1 34 35z" fill="#F3F0FF" stroke="#B9AEF5" stroke-width="2" stroke-linejoin="round"/>';
    var sun='<g stroke="#FFB84D" stroke-width="3" stroke-linecap="round"><path d="M24 5v4M24 39v4M5 24h4M39 24h4M10.6 10.6l2.8 2.8M34.6 34.6l2.8 2.8M10.6 37.4l2.8-2.8M34.6 13.4l2.8-2.8"/></g><circle cx="24" cy="24" r="9" fill="#FFC857"/>';
    var moon='<path d="M31 8a15 15 0 1 0 9 26A13 13 0 0 1 31 8z" fill="#FFD76A"/>';
    var g;
    if(c==='sunny'||c==='clear')g=day===false?moon:sun;
    else if(c==='partly')g=(day===false?'<g transform="translate(-6 -6) scale(.7)">'+moon+'</g>':'<g transform="translate(-6 -6) scale(.7)">'+sun+'</g>')+'<g transform="translate(2 4)">'+cloud+'</g>';
    else if(c==='rain')g='<g transform="translate(0 -3)">'+cloud+'</g><g stroke="#6FB1FF" stroke-width="3" stroke-linecap="round"><path d="M17 38l-2 5M25 38l-2 5M33 38l-2 5"/></g>';
    else if(c==='snow')g='<g transform="translate(0 -3)">'+cloud+'</g><g fill="#9CCBFF"><circle cx="16" cy="40" r="2.2"/><circle cx="24" cy="42" r="2.2"/><circle cx="32" cy="40" r="2.2"/></g>';
    else if(c==='storm')g='<g transform="translate(0 -3)">'+cloud+'</g><path d="M25 32l-5 8h5l-2 6 8-10h-5l2-4z" fill="#FFC857"/>';
    else if(c==='fog')g='<g transform="translate(0 -4)">'+cloud+'</g><g stroke="#C9C2EE" stroke-width="3" stroke-linecap="round"><path d="M12 39h24M16 44h18"/></g>';
    else g=cloud;
    return '<svg viewBox="0 0 48 48" aria-hidden="true">'+g+'</svg>';
  }
  function renderWeather(){
    var el=$('weather');
    if(!W||typeof W.temp!=='number'){el.hidden=true;return}
    var t=function(n){return Math.round(n)+'°'};
    el.innerHTML='<span class="w-ic">'+wIcon(W.cond,W.isDay)+'</span><span class="w-temp">'+t(W.temp)+'</span><span class="w-main"><span class="w-lab">'+esc(W.label||'')+'</span><span class="w-sub">'+esc(W.city||'')+(typeof W.low==='number'&&typeof W.high==='number'?' · min '+t(W.low)+' · max '+t(W.high):'')+'</span></span>';
    el.hidden=false;
  }

  /* Bloc « Aujourd'hui » de l'accueil : la quête principale (prochaine étape) + les routines à faire */
  function renderMain(){
    var el=$('l-main');if(!el)return;
    var ae=document.activeElement;if(ae&&el.contains(ae)&&ae.tagName==='INPUT'&&ae.value)return;
    var MQ=mains3(),h='';
    MQ.forEach(function(m){var ss=m.steps||[],nx=-1,id=esc(m.id),nm=esc((m.emoji?m.emoji+' ':'')+m.title);ss.some(function(x,i){if(!x.done){nx=i;return true}});var dn=ss.filter(function(x){return x.done}).length;
      /* Toutes les étapes de la quête principale : le rond coche, le texte ouvre la quête */
      var steps=ss.map(function(x,i){return '<li class="tq-step'+(x.done?' done':'')+'"><button class="chk" data-act="ps" data-id="'+id+'" data-i="'+i+'" aria-label="'+(x.done?'Décocher : ':'Terminer : ')+esc(x.t)+'">'+CHECK+'</button><button class="tq-st" data-act="proj-open" data-id="'+id+'">'+esc(x.t)+'</button></li>'}).join('');
      h+='<div class="tq"><div class="tq-k">📌 Quête principale'+(ss.length?' · '+dn+'/'+ss.length:'')+'</div><button class="tq-t" data-act="proj-open" data-id="'+id+'"><b>'+nm+'</b></button>'+
        (ss.length?'<div class="bar tq-bar"><i style="width:'+Math.round(dn/ss.length*100)+'%"></i></div><ul class="tq-steps">'+steps+'</ul>':'<button class="tq-st tq-add" data-act="proj-open" data-id="'+id+'">+ Ajoute une première étape</button>')+
        (ss.length&&nx<0?'<div class="tq-row"><span class="tq-win">Quête accomplie 🎉</span><button class="btn tq-next" data-act="main-finish" data-id="'+id+'">Choisir la suivante</button></div>':'')+'</div>'});
    if(!MQ.length)h+='<button class="tq tq-none" data-act="qview-open"><span class="tq-k">📌 Pas de quête principale</span><span class="tq-t"><span>Ouvre les quêtes et épingles-en une</span></span></button>';
    var R={r:0,o:1},due=S.routines.map(function(r){return {r:r,st:careState(r)}}).filter(isDue).sort(function(a,b){return R[a.st.c]-R[b.st.c]});
    h+='<div class="tsec">À faire'+(due.length?' <i>'+due.length+'</i>':'')+'</div>'+(due.length?due.map(function(x){var r=x.r;return '<div class="tarow '+x.st.c+'">'+careChk(r)+'<div class="main" role="button" tabindex="0" data-act="care-open" data-id="'+esc(r.id)+'"><span class="t">'+(r.emoji?esc(r.emoji)+' ':'')+esc(r.title)+'</span><span class="sub">'+esc((r.group||'Maison')+(x.st.txt?' · '+x.st.txt:''))+'</span></div></div>'}).join(''):'<p class="tempty">'+(loaded.routines?'Tout est à jour ✨':'Chargement…')+'</p>');
    el.innerHTML=h;
  }


  /* Mémoire locale : dernières données connues, affichées si le réseau manque */
  var cacheT=null,fromCache=false;
  function cacheNow(){if(fromCache||!KEY)return;clearTimeout(cacheT);lsSet(CK,JSON.stringify({t:Date.now(),revisions:revisions,S:S,P:PEOPLE,QS:QUEST_SCORES,RS:ROUTINE_SCORES,W:W,HID:HID,EVN:EVN,cal:(cal&&cal.status==='ok')?cal.events:null,calendars:cal.calendars,tripEvents:cal.tripEvents}))}
  window.addEventListener('pagehide',cacheNow);document.addEventListener('visibilitychange',function(){if(document.hidden)cacheNow()});
  function cacheSave(){
    if(fromCache||!KEY)return;clearTimeout(cacheT);
    cacheT=setTimeout(function(){lsSet(CK,JSON.stringify({t:Date.now(),revisions:revisions,S:S,P:PEOPLE,QS:QUEST_SCORES,RS:ROUTINE_SCORES,W:W,HID:HID,EVN:EVN,cal:(cal&&cal.status==='ok')?cal.events:null,calendars:cal.calendars,tripEvents:cal.tripEvents}))},600);
  }
  function cacheLoad(){
    try{
      var c=JSON.parse(lsGet(CK)||'null');if(!c||!c.S)return false;
      ['projects','routines','shop','courses','voyages','debts'].forEach(function(k){S[k]=Array.isArray(c.S[k])?c.S[k]:[];loaded[k]=true});
      revisions=c.revisions||{};setPeople(c.P);QUEST_SCORES={p1:Number(c.QS&&c.QS.p1)||0,p2:Number(c.QS&&c.QS.p2)||0};ROUTINE_SCORES={p1:Number(c.RS&&c.RS.p1)||0,p2:Number(c.RS&&c.RS.p2)||0};W=c.W||null;HID=Array.isArray(c.HID)?c.HID:[];EVN=c.EVN||{};
      overlayOutbox(); /* modifs faites hors ligne et pas encore envoyées */
      if(Array.isArray(c.cal))cal={status:'ok',events:c.cal,tripEvents:Array.isArray(c.tripEvents)?c.tripEvents:undefined,calendars:Array.isArray(c.calendars)?c.calendars:[]};
      fromCache=c.t;return true;
    }catch(e){return false}
  }
  function render(){var ae0=document.activeElement;if(ae0&&ae0.hasAttribute&&ae0.hasAttribute('data-stepedit'))return;renderCare();renderTodoAll();renderHub();renderQTab();renderAgenda();renderTodo();renderMain();renderShop();renderCourses();renderDebts();renderTrips();renderTripNext();renderVView();renderSheet(true);cacheSave()}

  function clock(){var n=new Date();$('hello').textContent=n.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'});$('today').textContent=n.toLocaleDateString('fr-FR',{weekday:'long',day:'numeric',month:'long'})}
  clock();setInterval(clock,15000);

  document.addEventListener('mousedown',function(e){if(e.target.closest&&e.target.closest('[data-act="trip-ok"]'))e.preventDefault()});
  document.addEventListener('click',function(e){
    var ca=e.target.closest&&e.target.closest('a[data-close]');if(ca){setTimeout(function(){bilPop=null;renderSheet()},0);return}
    if(e.target.closest&&(e.target.closest('select.pr')||e.target.closest('a[href]')))return;
    var b=e.target.closest('[data-act]'),pm=$('prm');
    if(pm&&!(b&&b.getAttribute('data-act')==='prio-menu'&&pm.getAttribute('data-for')===b.getAttribute('data-id')))pm.remove();else if(pm){pm.remove();return}
    if(!b)return;
    var a=b.getAttribute('data-act'),id=b.getAttribute('data-id'),it;
    if(a==='prio-menu'){it=find('projects',id);if(!it)return;var cur=PRIO[it.prio]?it.prio:'med',m=document.createElement('div');m.id='prm';m.className='prm';m.setAttribute('role','menu');m.setAttribute('data-for',id);m.setAttribute('data-t',Date.now());
      m.innerHTML=['high','med','low'].map(function(k){return '<button type="button" role="menuitemradio" aria-checked="'+(k===cur)+'" class="'+(k===cur?'on':'')+'" data-act="pset" data-f="prio" data-id="'+esc(id)+'" data-v="'+k+'"><span aria-hidden="true">'+PEMO[k]+'</span>'+PRIO[k]+'</button>'}).join('');
      document.body.appendChild(m);var r=b.getBoundingClientRect(),w=m.offsetWidth,h=m.offsetHeight,x=Math.min(window.innerWidth-w-8,Math.max(8,r.right-w)),y=r.bottom+6;if(y+h>window.innerHeight-8)y=r.top-h-6;
      m.style.left=x+'px';m.style.top=y+'px';var f0=m.querySelector('.on');if(f0)f0.focus({preventScroll:true});return}
    if(a==='pset'){var f=b.getAttribute('data-f'),v=b.getAttribute('data-v');if((f==='prio'&&PRIO[v])||(f==='status'&&NEXT[v])||(f==='cat'&&QCATL[v])){var o2={};o2[f]=v;if(f==='status'&&v==='done')updUndo('projects',id,o2,'Quête terminée');else upd('projects',id,o2)}}
    else if(a==='vcal'){var vt=vOpen&&find('voyages',vOpen);if(vCal)vCal=false;else{vCal=true;vCalStep=0;var vb=vt&&dPart(vt.start)?parse(dPart(vt.start)):new Date();vCalM=new Date(vb.getFullYear(),vb.getMonth(),1)}vPaint()}
    else if(a==='vcal-prev'){vCalM=new Date(vCalM.getFullYear(),vCalM.getMonth()-1,1);vPaint()}
    else if(a==='vcal-next'){vCalM=new Date(vCalM.getFullYear(),vCalM.getMonth()+1,1);vPaint()}
    else if(a==='vcal-pick'){var vd=b.getAttribute('data-date'),vtr=vOpen&&find('voyages',vOpen);if(vtr){
      var vs=dPart(vtr.start);
      /* enregistrer le départ cale aussi le retour sur ce jour : on suit donc l'étape nous-mêmes */
      if(vCalStep===1&&vs&&vd>=vs){vCal=false;vCalStep=0;tripField('endD',vd)}   /* second jour : le retour */
      else{vCalStep=1;tripField('startD',vd)}                                     /* premier jour : le départ */
      vPaint()}}
    else if(a==='qcal'){if(qCal===id)qCal=null;else{qCal=id;var qo=find('projects',id),qb=qo&&qo.qfrom?parse(qo.qfrom):new Date();qCalM=new Date(qb.getFullYear(),qb.getMonth(),1)}renderSheet()}
    else if(a==='qcal-prev'){qCalM=new Date(qCalM.getFullYear(),qCalM.getMonth()-1,1);renderSheet()}
    else if(a==='qcal-next'){qCalM=new Date(qCalM.getFullYear(),qCalM.getMonth()+1,1);renderSheet()}
    else if(a==='qcal-pick'){var qd=b.getAttribute('data-date'),qp=find('projects',id);if(qp){
      if(!qp.qfrom||qp.quntil||qd<qp.qfrom)upd('projects',id,{qfrom:qd,quntil:null});           /* premier jour : le début */
      else if(qd===qp.qfrom){qCal=null;upd('projects',id,{quntil:null})}                        /* le même jour : une seule date */
      else{qCal=null;upd('projects',id,{quntil:qd})}                                            /* un jour plus tard : la fin */
      renderSheet()}}
    else if(a==='qdclear'){qCal=null;upd('projects',id,{qfrom:null,quntil:null});renderSheet()}
    else if(a==='step-ren'){stepRen(b)}
    else if(a==='ps'){it=find('projects',id);if(it){var st=steps(it);var i=Number(b.getAttribute('data-i'));if(st[i]){st[i].done=!st[i].done;updUndo('projects',id,{steps:st},st[i].done?'Mini-quête validée ✓':'Mini-quête décochée')}}}
    else if(a==='proj-open'){iconOpen=false;projId=id;openId=null;confirmDel=null;qCal=null;renderSheet()}
    else if(a==='pmain'){it=find('projects',id);if(it){if(it.main)upd('projects',id,{main:false});
      else if(S.projects.filter(function(q){return q.main&&q.status!=='done'&&!qIdle(q)}).length>=3){toastMsg('Déjà 3 quêtes principales 📌 — retire-en une pour en épingler une autre');return}
      else upd('projects',id,{main:true});renderSheet()}}
    else if(a==='ppause'){it=find('projects',id);if(it){upd('projects',id,{paused:it.paused?null:true});renderSheet()}}
    else if(a==='qprivate-new'){setNewQuestPrivacy(b.getAttribute('aria-pressed')!=='true',true)}
    else if(a==='qprivate'){it=find('projects',id);if(it&&(it.createdBy===KEY||!it.createdBy)){var makePrivate=it.visibility!=='private';upd('projects',id,{visibility:makePrivate?'private':'household'});qPrivacyNotice(makePrivate);renderSheet()}}
    else if(a==='main-finish'){updUndo('projects',id,{main:false,status:'done'},'Quête accomplie 🎉')}
    else if(a==='ppick'){iconOpen=false;upd('projects',id,{emoji:b.getAttribute('data-e'),autoIcon:false});renderSheet()}
    else if(a==='icon-toggle'){iconOpen=!iconOpen;renderSheet()}
    else if(a==='pdel'){projId=null;confirmDel=null;renderSheet();delUndo('projects',id,'Quête supprimée')}
    else if(a==='undo-del'){restoreDel()}
    else if(a==='undo-upd'){undoUpd()}
    else if(a==='pick-emoji'){iconOpen=false;upd('routines',id,{emoji:b.getAttribute('data-e'),autoIcon:false});renderSheet()}
    else if(a==='care-open'){iconOpen=false;projId=null;openId=id;calFor=null;confirmDel=null;snzOther=false;grpEdit=null;renderSheet()}
    else if(a==='grp-new'||a==='grp-edit'){iconOpen=false;projId=null;openId=null;tEdit=null;wishOpen=null;evEdit=null;tplMgr=false;tplEdit=null;bilPop=null;agOpen=false;
      grpEdit=a==='grp-new'?{id:'new',name:'',emoji:'📦'}:{id:b.getAttribute('data-id'),name:b.getAttribute('data-name')||'',emoji:b.getAttribute('data-e')||'📦',oldName:b.getAttribute('data-name')||''};renderSheet()}
    else if(a==='grp-emo'){if(grpEdit){grpEdit.emoji=b.getAttribute('data-e');iconOpen=false;renderSheet()}}
    else if(a==='grp-save'){if(grpEdit){var gin=document.querySelector('.sheet-card [data-grp]'),gsp=splitEmoji(gin?gin.value:grpEdit.name),gname=(gsp.title||'').trim().slice(0,24),gemo=gsp.emoji||grpEdit.emoji||'📦',gk=nrm(gname);
      if(!gname){if(gin)gin.focus();return}
      if(gk.indexOf('plant')===0||gk.indexOf('kim')===0||gk.indexOf('joey')===0||gk.indexOf('charlie')===0||gk.indexOf('chien')===0||gk==='maison'||gk==='menage'||gk==='entretien'){toastMsg('Ce nom est réservé');return}
      if(customGroups().some(function(g){return nrm(g.name)===gk&&g.id!==grpEdit.id})){toastMsg('Cette routine existe déjà');return}
      if(grpEdit.id==='new'){addDoc('routines',{group:gname,emoji:gemo,title:'',grp:1,lastDone:null})}
      else{var gold=grpEdit.oldName;
        if(String(grpEdit.id).indexOf('orph-')===0)addDoc('routines',{group:gname,emoji:gemo,title:'',grp:1,lastDone:null});
        else upd('routines',grpEdit.id,{group:gname,emoji:gemo});
        if(gold&&nrm(gold)!==gk)S.routines.forEach(function(r){if(!r.grp&&nrm(r.group)===nrm(gold))upd('routines',r.id,{group:gname})})}
      grpEdit=null;renderSheet();render()}}
    else if(a==='grp-del'){if(grpEdit){if(groupTasks(grpEdit.name).length){toastMsg('Supprime ou déplace d\'abord ses tâches');return}
      var gid=grpEdit.id;grpEdit=null;renderSheet();if(String(gid).indexOf('orph-')!==0)delUndo('routines',gid,'Routine supprimée');else render()}}
    else if(a==='proj-save'){var si2=document.querySelector('.sheet-card [data-stepinput]'),pv=si2&&si2.value.trim().slice(0,120),pq=find('projects',id);
      if(pv&&pq){upd('projects',id,{steps:steps(pq).concat([{t:pv,done:false}])})}
      projId=null;confirmDel=null;renderSheet()}
    else if(vClick(a,b,id)){}
    else if(a==='sheet-close'){iconOpen=false;tEdit=null;tplMgr=false;tplEdit=null;bilPop=null;grpEdit=null;qCal=null;if(evEdit){evEdit=null;renderSheet();return}agOpen=false;evEdit=null;wishOpen=null;projId=null;openId=null;calFor=null;confirmDel=null;renderSheet()}
    else if(a==='care-add'){var csec2=b.closest('section'),cf=csec2&&csec2.querySelector('form.care-add');if(cf){cf.hidden=!cf.hidden;if(!cf.hidden)cf.querySelector('input').focus()}}
    else if(a==='care-chk'){careToggle(id)}
    else if(a==='weather-day'){
      weatherDates[weatherSlide]=id||null;
      weatherMascots[weatherSlide]=randomMascot(weatherMascots[weatherSlide].name);
      var slide=b.closest('.sc-weather-slide');
      slide.innerHTML=weatherCard(weatherSlide);
      slide.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
    }
    else if(a==='weather-city'){setWeatherSlide(Number(id))}
    else if(a==='hub-go'){hubGo(b.getAttribute('data-v'))}
    else if(a==='view-set'){setView(b.getAttribute('data-v'))}
    else if(a==='view-toggle'){setView(VIEW==='simple'?'detail':'simple')}
    else if(a==='ag-detail'){agOpen=false;renderSheet();setView('detail');setTimeout(function(){var c=document.querySelector('.s-cal');if(c)c.scrollIntoView({block:'start'})},60)}
    else if(a==='ta-done'){var pv2=snap('routines',id,['lastDone','hasPrev','prevDone','prevForce','prevCustom','forceColor','customText','snoozeUntil']);setDate(id,iso(new Date()));offerUndo('routines',id,pv2,'Marqué comme fait ✓')}
    else if(a==='done-today'){var pv=snap('routines',id,['lastDone','hasPrev','prevDone','prevForce','prevCustom','forceColor','customText','snoozeUntil']);openId=null;calFor=null;setDate(id,iso(new Date()));renderSheet();offerUndo('routines',id,pv,'Marqué comme fait ✓')}
    else if(a==='snooze'){var n=parseInt(b.getAttribute('data-n')||(function(){var i=document.querySelector('[data-snzn]');return i?i.value:''})(),10);
      if(!(n>0&&n<=365)){toastMsg('Entre un nombre de jours');return}
      var pvs=snap('routines',id,['snoozeUntil']),dd=new Date();dd.setDate(dd.getDate()+n);openId=null;calFor=null;upd('routines',id,{snoozeUntil:iso(dd)});renderSheet();offerUndo('routines',id,pvs,'En pause pour '+n+' jour'+(n>1?'s':'')+' 💤')}
    else if(a==='snooze-clear'){var pvc=snap('routines',id,['snoozeUntil']);openId=null;calFor=null;upd('routines',id,{snoozeUntil:null});renderSheet();offerUndo('routines',id,pvc,'La tâche est de retour ✓')}
    else if(a==='snz-other'){snzOther=!snzOther;renderSheet();if(snzOther){var sni=document.querySelector('.sheet-card [data-snzn]');if(sni){sni.focus();sni.select()}}}
    else if(a==='undo'){openId=null;calFor=null;undoDate(id);renderSheet()}
    else if(a==='del'){var rg=(find('routines',id)||{}).group;openId=null;calFor=null;confirmDel=null;renderSheet();delUndo('routines',id,rg==='Plantes'?'Plante supprimée':(rg==='Joey'||rg==='Charlie')?'Tâche de '+rg+' supprimée':'Tâche maison supprimée')}
    else if(a==='wishq-toggle'){var fw=$('f-wish');fw.hidden=!fw.hidden;if(!fw.hidden)$('w-title').focus()}
    else if(a==='add-detail'){
      var fm=b.closest('form'),inp=fm&&fm.querySelector('input'),val=inp?inp.value:'',sq=splitEmoji(val),nid=null;
      iconOpen=false;confirmDel=null;calFor=null;openId=null;projId=null;
      if(fm.id==='f-wish'){wishOpen='new';wd={title:val.trim().slice(0,80),emoji:sq.emoji||'',budget:'',urgency:'med',who:'couple',link:'',note:''};inp.value='';fm.hidden=true;renderSheet()}
      else if(!sq.title&&!sq.emoji){inp.focus()}
      else if(fm.id==='f-add'){nid=addDoc('projects',newProj(sq));inp.value='';fm.hidden=true;projId=nid;renderSheet()}
      else{nid=addDoc('routines',newCare(fm.getAttribute('data-group'),sq));inp.value='';fm.hidden=true;openId=nid;renderSheet()}
    }
    else if(a==='cal-toggle'){
      if(calFor===id){calFor=null}else{calFor=id;var rr=find('routines',id),bd=rr&&rr.lastDone?parse(rr.lastDone):new Date();calMonth=new Date(bd.getFullYear(),bd.getMonth(),1)}
      renderSheet()}
    else if(a==='cal-prev'){calMonth=new Date(calMonth.getFullYear(),calMonth.getMonth()-1,1);renderSheet()}
    else if(a==='cal-next'){calMonth=new Date(calMonth.getFullYear(),calMonth.getMonth()+1,1);renderSheet()}
    else if(a==='cal-pick'){var dd=b.getAttribute('data-date');openId=null;calFor=null;setDate(id,dd);renderSheet()}
    else if(a==='wish-open'){it=find('shop',id);if(it){wishOpen=id;wd=Object.assign({budget:'',urgency:'med',who:'couple',link:'',note:''},it);projId=null;openId=null;renderSheet()}}
    else if(a==='wf-set'){var wf=b.getAttribute('data-f');if(wf==='who'||wf==='urgency'||wf==='emoji'){wd[wf]=b.getAttribute('data-v');if(wf==='emoji'){wd.manual=true;iconOpen=false}renderSheet()}}
    else if(a==='wf-save'){wishSave()}
    else if(a==='wf-got'){upd('shop',wishOpen,{done:!wd.done});wishOpen=null;renderSheet()}
    else if(a==='wf-del'){var wid=wishOpen;wishOpen=null;renderSheet();delUndo('shop',wid,'Envie supprimée')}
    else if(a==='tab'){setTab(b.getAttribute('data-tab'))}
    else if(a==='course-toggle'){var cf2=$('f-course');cf2.hidden=!cf2.hidden;if(!cf2.hidden)$('c-title').focus()}
    else if(a==='cfil'){cFil=b.getAttribute('data-v');if(['all','std','exc'].indexOf(cFil)<0)cFil='all';lsSet('maison-cfil',cFil);render()}
    else if(a==='c-toggle'){it=find('courses',id);if(it)updUndo('courses',id,{done:!it.done},it.done?'Remis dans la liste':'Dans le panier ✓')}
    else if(a==='c-del'){delUndo('courses',id,'Article supprimé')}
    else if(a==='c-clear'){clearCart()}
    else if(a==='c-unclear'){unclearCart()}
    else if(a==='debt-del'){delUndo('debts',id,'Dette supprimée')}
    else if(a==='debts-clear'){openDebtClear()}
    else if(a==='debts-clear-cancel'){var debtDialog=$('debts-clear-dialog');if(debtDialog)debtDialog.close()}
    else if(a==='debts-clear-confirm'){clearDebts()}
    else if(a==='debt-add-toggle'){var debtForm=$('f-debt');debtForm.hidden=!debtForm.hidden;if(!debtForm.hidden)$('debt-title').focus()}
    else if(a==='cview-open'){cview(true,true)}
    else if(a==='cview-close'){cview(false,true)}
    else if(a==='qview-open'){setTab('quetes')}
    else if(a==='ag-search-toggle'){agCreate.open=false;agSearch.open=!agSearch.open;if(agSearch.open&&!agSearch.from)agSearch.month=new Date(new Date().getFullYear(),new Date().getMonth(),1);renderAgenda();if(agSearch.open)setTimeout(function(){var panel=document.querySelector('.ag-search-panel');if(panel)panel.scrollIntoView({block:'nearest',behavior:'smooth'})},0)}
    else if(a==='ag-search-close'){agSearch.open=false;renderAgenda()}
    else if(a==='ag-create-toggle'){agSearch.open=false;agCreate.open=!agCreate.open;if(agCreate.open)resetAgCreate();renderAgenda();if(agCreate.open)setTimeout(function(){var title=document.querySelector('#ag-create-form [name="title"]');if(title)title.focus()},0)}
    else if(a==='ag-create-close'){agCreate.open=false;renderAgenda()}
    else if(a==='ag-create-date-prev'){agCreate.month=new Date(agCreate.month.getFullYear(),agCreate.month.getMonth()-1,1);renderAgenda()}
    else if(a==='ag-create-date-next'){agCreate.month=new Date(agCreate.month.getFullYear(),agCreate.month.getMonth()+1,1);renderAgenda()}
    else if(a==='ag-create-date-toggle'){var field=b.getAttribute('data-field');agCreate.dateField=agCreate.dateField===field?'':field;var chosen=parse(agCreate[field]);agCreate.month=new Date(chosen.getFullYear(),chosen.getMonth(),1);renderAgenda()}
    else if(a==='ag-create-date-pick'){var acd=b.getAttribute('data-date');agCreate[agCreate.dateField]=acd;agCreate.dateField='';renderAgenda()}
    else if(a==='ag-create-allday'){agCreate.allDay=!agCreate.allDay;if(agCreate.allDay&&agCreate.end<agCreate.start)agCreate.end=agCreate.start;renderAgenda()}
    else if(a==='ag-create-duration'){var hours=b.getAttribute('data-hours'),base=parse(agCreate.start);if(hours!==null&&!agCreate.allDay){base.setHours(Number(agCreate.startHour)+Number(hours),Number(agCreate.startMinute),0,0);agCreate.end=iso(base);agCreate.endHour=pad(base.getHours());agCreate.endMinute=pad(Math.floor(base.getMinutes()/5)*5)}else{var days=Number(b.getAttribute('data-days'));base.setDate(base.getDate()+days-(agCreate.allDay?1:0));agCreate.end=iso(base)}agCreate.dateField='';renderAgenda()}
    else if(a==='ag-search-prev'){agSearch.month=new Date(agSearch.month.getFullYear(),agSearch.month.getMonth()-1,1);renderAgenda()}
    else if(a==='ag-search-next'){agSearch.month=new Date(agSearch.month.getFullYear(),agSearch.month.getMonth()+1,1);renderAgenda()}
    else if(a==='ag-search-pick'){var sd=b.getAttribute('data-date');if(!agSearch.from||agSearch.to||sd<agSearch.from){agSearch.from=sd;agSearch.to=''}else if(sd>agSearch.from)agSearch.to=sd;else agSearch.to='';agSearch.status='idle';agSearch.events=[];renderAgenda()}
    else if(a==='ag-search-clear'){agSearch.from='';agSearch.to='';agSearch.status='idle';agSearch.events=[];renderAgenda()}
    else if(a==='ag-search-run'){runAgendaSearch()}
    else if(a==='ag-day'){var nd=Number(b.getAttribute('data-v'));agSel=nd;renderAgenda();var g=document.getElementById('ag-d'+nd);if(g)g.scrollIntoView({block:'start',behavior:'smooth'});else toastMsg('Rien de prévu ce jour-là')}
    else if(a==='ag-filter'){var calendarId=b.getAttribute('data-calendar');if(agHidden.has(calendarId))agHidden.delete(calendarId);else agHidden.add(calendarId);renderAgenda()}
    else if(a==='ag-hid'){setHid([]);renderAgenda()}
    else if(a==='qt-done'){qtDone=!qtDone;renderQTab()}
    else if(a==='qt-cat'){qtCat=b.getAttribute('data-v');if(qtCat!=='all'&&!QCATL[qtCat])qtCat='all';try{localStorage.setItem('maison-qcat',qtCat)}catch(e){}renderQTab()}
    else if(a==='qadd3-toggle'){var q3=$('f-qadd3');q3.hidden=!q3.hidden;if(!q3.hidden){setNewQuestPrivacy(false,false);$('q-title3').focus()}}
    else if(a==='add-toggle'){var fa=$('f-add');fa.hidden=!fa.hidden;if(!fa.hidden)$('a-title').focus()}
    else if(a==='sd'){it=find('projects',id);if(it){var i2=Number(b.getAttribute('data-i'));var st2=steps(it);st2.splice(i2,1);upd('projects',id,{steps:st2})}}
    else if(a==='cal-go'){load()}
    else if(a==='ev-edit'){var ee=cal.events.filter(function(q){return q.id===id})[0];if(ee&&ee.sources&&ee.sources.length){evEdit={id:id,event:ee,v:EVN[id]||ee.summary||'',status:'idle',error:''};projId=null;openId=null;wishOpen=null;renderSheet()}}
    else if(a==='ev-save'){evSave(false)}
    else if(a==='ev-delete'){openAgendaDelete(id)}
    else if(a==='ev-delete-cancel'){closeAgendaDelete()}
    else if(a==='ev-delete-confirm'){confirmAgendaDelete()}
    else if(a==='done-tog'){showDone=!showDone;lsSet('maison-show-done',showDone?'1':'0');renderTodo()}
    else if(a==='cal-range'){calRange=b.getAttribute('data-v');lsSet('maison-cal-range',calRange);renderCal()}
    else if(a==='ev-toggle'){showHid=!showHid;renderCal()}
    else if(a==='logout'){logout()}
  });

  /* Les boutons + deviennent − quand leur formulaire est ouvert */
  function syncPlus(){
    var pairs=[['[data-act="qadd3-toggle"]','#f-qadd3'],['[data-act="debt-add-toggle"]','#f-debt'],['[data-act="add-toggle"]','#f-add'],['[data-act="wishq-toggle"]','#f-wish'],['[data-act="course-toggle"]','#f-course'],['[data-act="qadd-toggle"]','#f-qadd']];
    pairs.forEach(function(p){var b=document.querySelector(p[0]),f=document.querySelector(p[1]);if(!b||!f)return;var open=!f.hidden;
      b.setAttribute('aria-expanded',open);b.textContent=p[0].indexOf('qadd')>=0||p[0].indexOf('debt-add')>=0?(open?'− Fermer':'+ Nouvelle'):(open?'−':'+')});
    [].forEach.call(document.querySelectorAll('form.care-add'),function(f){var sec=f.closest('section'),b=sec&&sec.querySelector('[data-act="care-add"]');if(!b)return;var open=!f.hidden;b.setAttribute('aria-expanded',open);b.textContent=open?'−':'+'});
  }
  document.addEventListener('click',function(){setTimeout(syncPlus,0)});
  window.addEventListener('scroll',function(){var pm=$('prm');if(pm&&Date.now()-(+pm.getAttribute('data-t')||0)>400)pm.remove()},true);
  document.addEventListener('keydown',function(e){var pm=$('prm');if(pm&&e.key==='Escape')pm.remove()});
  document.addEventListener('submit',function(){setTimeout(syncPlus,0)});
  document.addEventListener('submit',function(e){
    var f=e.target;if(f.id==='login-form')return;e.preventDefault();
    if(f.id==='ag-create-form'){
      var start=agCreate.allDay?agCreate.start:agCreate.start+'T'+agCreate.startHour+':'+agCreate.startMinute,end=agCreate.allDay?agCreate.end:agCreate.end+'T'+agCreate.endHour+':'+agCreate.endMinute,title=agCreate.title.trim(),calendarId=agCreate.calendarId;
      if(!title||!calendarId)return;
      if(!agCreate.start||!agCreate.end||(agCreate.allDay?start>end:start>=end)){agCreate.error=agCreate.allDay?'La fin doit être le même jour ou après le début.':'La fin doit être après le début.';renderAgenda();return}
      agCreate.status='loading';agCreate.error='';renderAgenda();
      api('agendaCreate',{calendarId:calendarId,title:title,start:start,end:end,allDay:agCreate.allDay}).then(function(){agCreate.open=false;agCreate.status='idle';toastMsg('Événement ajouté dans Google Agenda ✓');refreshIntegrations(true);renderAgenda()}).catch(function(error){if(authFail(error))return;agCreate.status='idle';agCreate.error='L’événement n’a pas pu être ajouté. Vérifie les droits Google Agenda puis réessaie.';renderAgenda()});return;
    }
    if(f.classList&&f.classList.contains('care-add')){
      var ci=f.querySelector('input'),sp=splitEmoji(ci.value);
      if(!sp.title&&!sp.emoji)return;
      addDoc('routines',newCare(f.getAttribute('data-group'),sp));
      ci.value='';f.hidden=true;return;
    }
    if(f.id==='f-vtodo'){var vi=$('vt-in'),vt=vOpen&&find('voyages',vOpen),vs=splitEmoji(vi.value);if(!vt||(!vs.title&&!vs.emoji))return;
      if(V_OLD){toastMsg('Publie d\'abord la nouvelle version du script Google');return}
      var ttl=((vs.emoji?vs.emoji+' ':'')+vs.title).trim().slice(0,120);vi.value='';vtFocus=true;
      addDoc('voyages',{type:'activite',trip:vt.id,title:ttl,start:'',notes:'',done:false,when:vtWhen||defWhen(vt)});return}
    if(f.id==='f-course'||f.id==='f-course2'){
      var ci2=f.querySelector('input'),pc=parseCourse(ci2.value);if(!pc.title)return;
      var dup=S.courses.filter(function(c){return nrm(c.title)===nrm(pc.title)})[0];
      /* Un nouvel article (ou un article remis dans la liste) arrive en haut de sa catégorie */
      var xc=dup?cExc(dup):false;
      var ks=S.courses.filter(function(c){return !c.done&&c!==dup&&cExc(c)===xc}).map(cKey),top=ks.length?Math.min.apply(null,ks)-1000:null;
      if(dup){var dch={done:false,qty:pc.qty||dup.qty};if(top!==null)dch.ord=top;upd('courses',dup.id,dch)}else{if(top!==null)pc.ord=top;addDoc('courses',pc)}
      ci2.value='';ci2.focus();return;
    }
    if(f.id==='f-debt'){
      var debtTitle=$('debt-title'),debtAmount=$('debt-amount'),amount=Math.round(Number(debtAmount.value)*100)/100;
      if(!debtTitle.value.trim()||!(amount>0))return;
      addDoc('debts',{title:debtTitle.value.trim().slice(0,80),amount:amount,payer:$('debt-payer').value==='p2'?'p2':'p1'});
      debtTitle.value='';debtAmount.value='';f.hidden=true;return;
    }
    if(f.getAttribute('data-form')==='tplitem'){var ti2=f.querySelector('input'),tv2=ti2.value.trim().slice(0,80);if(!tv2||!tplEdit)return;
      tplEdit.items.push(tv2);renderSheet();var ti3=document.querySelector('.sheet-card [data-tplinput]');if(ti3)ti3.focus();return}
    if(f.getAttribute('data-form')==='pack'){
      var pi=f.querySelector('input'),pv=pi.value.trim().slice(0,80),pt=vOpen&&find('voyages',vOpen);if(!pv||!pt)return;
      var cur=(packOf(pt.id)||{items:[]}).items.map(function(x){return {t:x.t,done:!!x.done}});
      pi.value='';setPack(pt.id,cur.concat([{t:pv,done:false}]));
      var pi2=document.querySelector('#vv-body [data-packinput]');if(pi2)pi2.focus();return;
    }
    if(f.id==='f-qadd3'){var q3t=$('q-title3'),q3s=splitEmoji(q3t.value);if(!q3s.title&&!q3s.emoji)return;var np=newProj(q3s),qpriv=$('q-private');if(QCATL[qtCat])np.cat=qtCat;if(qpriv&&qpriv.getAttribute('aria-pressed')==='true')np.visibility='private';addDoc('projects',np);q3t.value='';setNewQuestPrivacy(false,false);f.hidden=true;return}
    if(f.id==='f-add'){
      var ti=$('a-title'),sp0=splitEmoji(ti.value);if(!sp0.title&&!sp0.emoji)return;
      addDoc('projects',newProj(sp0));
      ti.value='';f.hidden=true;
    }else if(f.id==='f-wish'){
      var wi=$('w-title'),sw=splitEmoji(wi.value);if(!sw.title&&!sw.emoji)return;
      addDoc('shop',{title:sw.title||sw.emoji,emoji:sw.emoji||autoEmoji(sw.title),urgency:'med',who:'couple',done:false});wi.value='';f.hidden=true;
    }else if(f.getAttribute('data-form')==='step'){
      var inp=f.querySelector('input'),v2=inp.value.trim().slice(0,120),pr=find('projects',f.getAttribute('data-id'));
      inp.value='';
      if(v2&&pr){upd('projects',pr.id,{steps:steps(pr).concat([{t:v2,done:false}])})}else renderTodo();
      renderSheet();
    }
  });
  document.addEventListener('input',function(e){
    if(e.target.getAttribute&&e.target.getAttribute('data-ag-create')==='title'){agCreate.title=e.target.value;return}
    if(grpEdit&&e.target.getAttribute&&e.target.getAttribute('data-grp')==='name'){grpEdit.name=e.target.value;return}
    if(evEdit&&e.target.hasAttribute&&e.target.hasAttribute('data-evn')){evEdit.v=e.target.value;return}
    if(tplEdit&&e.target.getAttribute&&e.target.getAttribute('data-tpl')==='title'){tplEdit.title=e.target.value;return}
    var tf=e.target.getAttribute&&e.target.getAttribute('data-tf');if(tf&&tEdit){tEdit.d[tf]=e.target.value;return}
    var t=e.target,f=t.getAttribute&&t.getAttribute('data-wf');if(!f||!wishOpen)return;
    wd[f]=t.value;
    if(f==='title'){var a=$('wf-amz');if(a)a.href='https://www.amazon.fr/s?k='+encodeURIComponent(t.value)}
  });
  document.addEventListener('keydown',function(e){var t=e.target;if(e.key==='Enter'&&bilPop&&t&&t.hasAttribute&&t.hasAttribute('data-bil')){e.preventDefault();bilSave();return}if(e.key==='Enter'&&tEdit&&t&&t.tagName==='INPUT'&&t.hasAttribute('data-tf')){e.preventDefault();tEdit.d[t.getAttribute('data-tf')]=t.value;tSave();return}if(e.key==='Enter'&&evEdit&&t&&t.hasAttribute&&t.hasAttribute('data-evn')){e.preventDefault();evSave(false);return}if(e.key==='Enter'&&wishOpen&&t&&t.getAttribute&&t.getAttribute('data-wf')){e.preventDefault();wishSave()}});
  document.addEventListener('change',function(e){
    var t=e.target;
    var ac=t.getAttribute&&t.getAttribute('data-ag-create');if(ac){agCreate[ac]=t.value;return}
    if(agCreate.open&&t.name&&/^(?:start|end)(?:Hour|Minute)$/.test(t.name)){agCreate[t.name]=t.value;return}
    var trf=t.getAttribute&&t.getAttribute('data-trip');if(trf){tripField(trf,t.value);return}
    if(t.hasAttribute&&t.hasAttribute('data-pack-copy')){var pcv=t.value;t.blur();packCopy(pcv);return}
    var tf2=t.getAttribute&&t.getAttribute('data-tf');if(tf2&&tEdit){tEdit.d[tf2]=t.value;return}
    if(t.hasAttribute&&t.hasAttribute('data-prio')){var pid=t.getAttribute('data-prio');t.blur();if(PRIO[t.value])upd('projects',pid,{prio:t.value});return}
    var fld=t.getAttribute&&t.getAttribute('data-field');if(!fld)return;
    var pn=t.closest('.panel');if(!pn)return;
    var id=pn.getAttribute('data-id');
    if(fld==='pname'){var sq=splitEmoji(t.value),pp=find('projects',id)||{};if(sq.title){var pe=sq.emoji||((pp.emoji&&!pp.autoIcon)?pp.emoji:autoEmoji(sq.title));upd('projects',id,{title:sq.title,emoji:pe,autoIcon:!sq.emoji&&!(pp.emoji&&!pp.autoIcon)})}}
    else if(fld==='pnotes'){upd('projects',id,{notes:t.value.trim().slice(0,2000)})}
    else if(fld==='pstatus'||fld==='pprio'||fld==='pcat'){var pf=fld.slice(1),pv=t.value;
      if((pf==='prio'&&PRIO[pv])||(pf==='status'&&NEXT[pv])||(pf==='cat'&&QCATL[pv])){var po={};po[pf]=pv;if(pf==='status'&&pv==='done')updUndo('projects',id,po,'Quête terminée');else upd('projects',id,po)}}
    else if(fld==='name'){var sp=splitEmoji(t.value),rr=find('routines',id)||{};if(sp.title){var re_=sp.emoji||((rr.emoji&&!rr.autoIcon)?rr.emoji:autoEmoji(sp.title));upd('routines',id,{title:sp.title,emoji:re_,autoIcon:!sp.emoji&&!(rr.emoji&&!rr.autoIcon)})}}
    else if(fld==='everyUnit'){upd('routines',id,{everyUnit:t.value==='sem'?'sem':'j'})}
    else if(fld==='everyN'){var n=parseInt(t.value,10);upd('routines',id,{everyN:n>0&&n<1000?n:null})}
  });
  document.addEventListener('keydown',function(e){
    var t=e.target;if(!(t&&t.hasAttribute&&t.hasAttribute('data-stepedit')))return;
    if(e.key==='Enter'){e.preventDefault();e.stopPropagation();stepRenEnd(t,true,false)}
    else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();stepRenEnd(t,false,false)}
  },true);
  document.addEventListener('focusout',function(e){var t=e.target;if(t&&t.hasAttribute&&t.hasAttribute('data-stepedit'))stepRenEnd(t,true,true)});
  /* Quand on quitte un champ de la fiche, on la redessine — sauf si le doigt vient d'appuyer
     sur un bouton de cette fiche : sinon le redessin avale le tout premier appui (croix, Valider…). */
  document.addEventListener('pointerdown',function(e){var t=e.target;if(!t||!t.closest)return;if(t.closest('.sheet-card'))sheetPressed=true;if(t.closest('#vv-body'))vPressed=true},true);
  ['pointerup','pointercancel'].forEach(function(ev){document.addEventListener(ev,function(){if(vPressed){vPressed=false;setTimeout(renderVView,150)}if(!sheetPressed)return;sheetPressed=false;setTimeout(function(){renderSheet(true)},150)},true)});
  document.addEventListener('focusout',function(e){
    var t=e.target;if(t&&t.closest&&t.closest('.sheet-card'))setTimeout(function(){renderSheet(true)},80);
  });
  function tick(){renderCare();renderTodoAll();renderSheet(true)}
  setInterval(tick,600000);
  document.addEventListener('visibilitychange',function(){if(!document.hidden){tick();load()}});
  document.addEventListener('keydown',function(e){
    var t=e.target;
    if(e.key==='Escape'&&(openId||projId||wishOpen||evEdit||tEdit||tplMgr||tplEdit||bilPop||agOpen)){tEdit=null;tplMgr=false;tplEdit=null;bilPop=null;agOpen=false;evEdit=null;wishOpen=null;projId=null;openId=null;calFor=null;confirmDel=null;renderSheet();return}
    if(e.key==='Escape'&&cOpen){cview(false,true);return}
    if(e.key==='Escape'&&vOpen){vview(null,true);return}
    if((e.key==='Enter'||e.key===' ')&&t&&t.matches&&t.matches('[data-act="care-open"],[data-act="proj-open"],[data-act="ev-edit"],[data-act="v-item"]')){e.preventDefault();t.click()}
    else if(e.key==='Enter'&&t&&t.getAttribute&&(t.getAttribute('data-field')==='name'||t.getAttribute('data-trip')==='title')){t.blur()}
    else if(e.key==='Enter'&&t&&t.hasAttribute&&t.hasAttribute('data-snzn')){e.preventDefault();var gb=t.parentNode.querySelector('.snzgo');if(gb)gb.click()}
  });
  window.addEventListener('offline',syncNote);
  window.addEventListener('online',function(){retryMs=1500;syncNote();load().then(flush)});

  setTab(TAB);setView(VIEW);
  render();renderCal();
  if(location.hash==='#quetes'){try{history.replaceState(null,'',location.pathname+location.search)}catch(e){}setTab('quetes')}
  if(location.hash==='#courses')cview(true,false);
  if(location.hash==='#voyage'){var lv=lsGet('maison-trip');if(lv){setTab('voyage');vview(lv,false)}else{try{history.replaceState(null,'',location.pathname+location.search)}catch(e){}}}
  if(!KEY){showLogin('')}
  else{
    hideLogin();
    if(cacheLoad()){renderWeather();renderCal();render()}
    load().then(flush);startPolling();syncNote();
  }
})();
