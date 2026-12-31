
/* OwnCord admin panel: the Discovery card on the Settings page. */

/* Discovery asks for a place in the public server list, a file in its own
   GitHub repository. The fields ride the save bar like any other setting; the
   Apply button opens that repository's form with the address and the code the
   server made when Discovery was switched on. Only the owner may change any of
   it, and only the owner is sent the code. */
const DISCOVERY_APPLY_URL='https://github.com/J3vb/OwnCord-Directory/issues/new';
/* The server's own limits (service/discovery.go); it refuses more than these. */
const DISCOVERY_DESC_MAX=300;
const DISCOVERY_TAGS_MAX=5;
const DISCOVERY_LANGS_MAX=3;
const DISCOVERY_TAG_NAMES={'movies-tv':'Movies & TV','language-learning':'Language learning'};
const DISCOVERY_REGIONS={'':'Not set',EU:'Europe',NA:'North America',SA:'South America',AS:'Asia',OC:'Oceania',AF:'Africa'};
const DISCOVERY_JOIN_MODES=['open','approval'];

function discoveryTagName(t){return DISCOVERY_TAG_NAMES[t]||t.charAt(0).toUpperCase()+t.slice(1)}
/* A language code as its English name; the code itself when the browser has no name for it. */
function discoveryLangName(code){
  try{return new Intl.DisplayNames(['en'],{type:'language'}).of(code)||code}catch(e){return code}
}
function discoveryOptions(key){const r=schemaRow(key);return r&&Array.isArray(r.options)?r.options:[]}
function discoveryList(v){return String(v||'').split(',').filter(Boolean)}

/* The typed address as host[:port], or '' when it is not one. A pasted
   https:// link is accepted for its address, and a name with letters outside
   a-z becomes its xn-- form, the one the list stores. */
function discoveryHost(raw){
  const t=String(raw||'').trim().replace(/^(https|wss):\/\//i,'');
  let u;try{u=new URL('https://'+t)}catch(e){return''}
  return u.username||u.port==='0'||!/^([a-z0-9-]+(\.[a-z0-9-]+)+|\[[0-9a-f:]+\])$/.test(u.hostname)?'':u.host;
}
/* Whether the address only works inside a home, office or VPN network. */
function discoveryHostIsLocal(host){
  return/^(0|127|10)\.\d+\.\d+\.\d+(:|$)|^192\.168\.\d+\.\d+(:|$)|^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+(:|$)|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+(:|$)|^169\.254\.|\.(local|lan|internal|localhost|home\.arpa)(:|$)|^\[(::1|f[cde])/.test(host);
}
/* The address from config.yaml's TLS domain, when the panel may read it. */
function discoveryKnownHost(facts){
  if(!facts||!facts.tls_domain)return'';
  return discoveryHost(facts.tls_domain+(facts.server_port?':'+facts.server_port:''));
}

function discoveryCard(v,facts){
  const owner=isOwner(),off=owner?'':' disabled';
  const on=settingNorm('discovery_enabled',v('discovery_enabled'))==='true';
  const tags=discoveryList(v('discovery_tags')),langs=discoveryList(v('discovery_languages'));
  const tagBoxes=discoveryOptions('discovery_tags').map(t=>'<label class="check-row"><input type="checkbox" name="discovery_tag" value="'+esc(t)+'"'+(tags.includes(t)?' checked':tags.length>=DISCOVERY_TAGS_MAX&&owner?' disabled':'')+off+' data-change-action="discoveryChanged">'+esc(discoveryTagName(t))+'</label>').join('');
  const langOptions=[['','None'],...discoveryOptions('discovery_languages').map(c=>[c,discoveryLangName(c)]).sort((a,b)=>a[1].localeCompare(b[1]))];
  const langSelects=Array.from({length:DISCOVERY_LANGS_MAX},(_,i)=>'<label class="sr-only" for="discoveryLang'+i+'">Language '+(i+1)+'</label>'+afkSelect('discoveryLang'+i,langOptions,langs[i]||'',' data-change-action="discoveryChanged"'+off)).join('');
  const regions=discoveryOptions('discovery_region').map(r=>[r,DISCOVERY_REGIONS[r]||r]);
  return settingsCard('Discovery',
    '<p class="setting-desc">Ask to be shown in the Discover list in the OwnCord app, so people can find your server without an invite. It is off until you turn it on, and a person checks every request before a server is listed.'+(owner?'':' Only the server owner can change this.')+'</p>'
    +'<div class="setting-row"><div class="setting-info"><div class="setting-name" id="s-discovery_enabled-name">Allow this server in the public list</div><div class="setting-desc" id="s-discovery_enabled-desc">While this is on, anyone who knows the address can read the text below. Turn it off and your server leaves the list by itself, usually within a few hours</div></div><div class="setting-ctrl"><button class="toggle '+(on?'on':'')+'" id="s-discovery_enabled" role="switch" aria-checked="'+on+'" aria-labelledby="s-discovery_enabled-name" aria-describedby="s-discovery_enabled-desc" data-action="toggleSetting"'+off+'></button></div></div>'
    +'<div class="callout-warning" role="note"><strong>Your server\'s address becomes public.</strong> Anyone can see it in the list, also people who look for servers to attack. If the server runs at home, that is your home connection\'s address. A tunnel keeps it hidden.</div>'
    +settingsRow('discovery_description','Description','One or two sentences about your server. Up to '+DISCOVERY_DESC_MAX+' characters','<textarea class="form-input form-textarea" id="s-discovery_description" maxlength="'+DISCOVERY_DESC_MAX+'" rows="3" aria-describedby="s-discovery_description-desc" data-input-action="discoveryChanged"'+off+'>'+esc(v('discovery_description'))+'</textarea>')
    +'<fieldset class="discovery-tags" aria-describedby="discoveryTagsState"><legend class="setting-name">Tags</legend><div class="setting-desc" id="discoveryTagsState">Choose up to '+DISCOVERY_TAGS_MAX+'</div><div class="discovery-tag-grid">'+tagBoxes+'</div></fieldset><data hidden id="s-discovery_tags" value="'+esc(tags.join(','))+'"></data>'
    +'<div class="setting-row" role="group" aria-labelledby="discoveryLangName" aria-describedby="discoveryLangDesc"><div class="setting-info"><div class="setting-name" id="discoveryLangName">Languages</div><div class="setting-desc" id="discoveryLangDesc">What people speak on your server. Up to '+DISCOVERY_LANGS_MAX+'</div></div><div class="setting-ctrl afk-ctrl">'+langSelects+'</div></div><data hidden id="s-discovery_languages" value="'+esc(langs.join(','))+'"></data>'
    +settingsRow('discovery_region','Region','Where most of your members are, or where the server runs',afkSelect('s-discovery_region',regions,v('discovery_region'),' aria-describedby="s-discovery_region-desc" data-change-action="discoveryChanged"'+off))
    +'<h4 class="setting-sub">Preview</h4><div id="discoveryPreview">'+discoveryPreview({name:v('server_name'),icon:v('server_icon'),description:v('discovery_description'),tags,langs,region:v('discovery_region')}).outerHTML+'</div>'
    +(owner?discoveryApplyHtml(facts,on):''));
}

/* What the list will show. The owner's text goes in through textContent. */
function discoveryPreview(p){
  const box=importEl('div','discovery-preview'),text=importEl('div','discovery-preview-text');
  if(p.icon){
    const img=document.createElement('img');
    img.className='server-icon-preview';img.src='/api/v1/server-icon?v='+encodeURIComponent(p.icon);img.alt='';img.width=48;img.height=48;
    box.append(img);
  }
  text.append(importEl('div','discovery-preview-name',p.name||'Unnamed server'),importEl('div','setting-desc',p.description||'No description yet.'));
  const chips=[...p.tags.map(t=>importEl('span','badge badge-accent',discoveryTagName(t))),
    ...p.langs.map(c=>importEl('span','badge badge-muted',discoveryLangName(c))),
    ...(p.region?[importEl('span','badge badge-muted',DISCOVERY_REGIONS[p.region]||p.region)]:[])];
  if(chips.length){const row=importEl('div','discovery-chips');row.append(...chips);text.append(row)}
  box.append(text);
  return box;
}

function discoveryApplyHtml(facts,on){
  const host=discoveryKnownHost(facts);
  return'<h4 class="setting-sub">Apply</h4>'
    +'<div class="setting-row"><div class="setting-info"><label class="setting-name" for="discoveryAddress">Address people connect to</label><div class="setting-desc" id="discoveryAddressDesc">As typed from outside your network, with the port unless it is 443. Used for the request only, not saved here</div></div><div class="setting-ctrl"><input class="form-input" id="discoveryAddress" value="'+esc(host)+'" placeholder="chat.example.org:8443" autocapitalize="off" autocomplete="off" spellcheck="false" aria-describedby="discoveryAddressDesc" data-input-action="syncDiscoveryApply"></div></div>'
    +'<p class="setting-desc discovery-apply-note">Apply opens a form on GitHub that is filled in for you, so you need a GitHub account. The form is public and shows the address and a code that proves the server is yours. If you change the description or tags later, the new text is checked before the list shows it.</p>'
    +'<div class="discovery-apply" id="discoveryApply">'+discoveryApplyControl(discoveryApplyProblem({on,description:(state._settings||{}).discovery_description||'',mode:settingNorm('registration_mode',(state._settings||{}).registration_mode)||'invite',host}),host)+'</div>';
}
/* Why the server cannot apply yet, or '' when it can. */
function discoveryApplyProblem(p){
  const saved=state._settings||{};
  if(!p.on)return'Turn on Discovery and save first.';
  if(state.settingsChanged||settingNorm('discovery_enabled',saved.discovery_enabled)!=='true')return'Save your changes first.';
  if(!saved.discovery_apply_token)return'The code for the form is missing. Turn Discovery off, save, turn it on and save again.';
  if(!p.description.trim())return'Write a description first.';
  if(!DISCOVERY_JOIN_MODES.includes(p.mode))return'People cannot join without an invite right now. Choose Approval or Open under Access & registration, and save.';
  if(!p.host)return'Fill in the address people connect to, like chat.example.org:8443.';
  if(discoveryHostIsLocal(p.host))return'That address only works inside your own network. Use the one people type from outside.';
  return'';
}
function discoveryApplyControl(problem,host){
  if(problem)return'<span class="setting-desc" id="discoveryApplyWhy">'+esc(problem)+'</span><button class="btn btn-accent" disabled aria-describedby="discoveryApplyWhy">Apply on GitHub</button>';
  const q=new URLSearchParams({template:'apply.yml',host,token:state._settings.discovery_apply_token});
  return'<a class="btn btn-accent" href="'+esc(DISCOVERY_APPLY_URL+'?'+q)+'" target="_blank" rel="noopener noreferrer">Apply on GitHub<span class="sr-only"> (opens in a new tab)</span></a>';
}

function discoveryValue(id){
  const el=document.getElementById(id);
  return el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement||el instanceof HTMLSelectElement?el.value:'';
}
function syncDiscoveryApply(){
  const box=document.getElementById('discoveryApply');if(!box)return;
  const form=settingsFormValues(['discovery_enabled','discovery_description','registration_mode']);
  const host=discoveryHost(discoveryValue('discoveryAddress'));
  const html=discoveryApplyControl(discoveryApplyProblem({on:form.discovery_enabled==='true',description:form.discovery_description,mode:form.registration_mode,host}),host);
  if(box.innerHTML!==html)box.innerHTML=html;
}
/* Copies the tag boxes and language selects into the two values the save
   bar reads, in the order the server stores them. */
function syncDiscoveryLists(){
  /** @type {HTMLInputElement[]} */
  const boxes=[...document.querySelectorAll('input[name="discovery_tag"]')].filter(b=>b instanceof HTMLInputElement);
  const tags=boxes.filter(b=>b.checked).map(b=>b.value),full=tags.length>=DISCOVERY_TAGS_MAX;
  if(isOwner())boxes.forEach(b=>{b.disabled=full&&!b.checked});
  const note=document.getElementById('discoveryTagsState');
  if(note)note.textContent=full?'You have chosen '+DISCOVERY_TAGS_MAX+', the most. Clear one to pick another':'Choose up to '+DISCOVERY_TAGS_MAX;
  const langs=[...new Set(Array.from({length:DISCOVERY_LANGS_MAX},(_,i)=>discoveryValue('discoveryLang'+i)).filter(Boolean))];
  [['s-discovery_tags',tags],['s-discovery_languages',langs]].forEach(([id,list])=>{
    const el=document.getElementById(String(id));if(el instanceof HTMLDataElement)el.value=String(list);
  });
}
/* Redraws what follows the form: the lists, the preview and the Apply part.
   Runs on each edit and after a save (setSettingsChanged). */
function syncDiscovery(){
  const box=document.getElementById('discoveryPreview');if(!box)return;
  const form=settingsFormValues(['server_name',...DISCOVERY_KEYS]);
  box.replaceChildren(discoveryPreview({name:form.server_name,icon:(state._settings||{}).server_icon,description:form.discovery_description,tags:discoveryList(form.discovery_tags),langs:discoveryList(form.discovery_languages),region:form.discovery_region}));
  syncDiscoveryApply();
}
function discoveryChanged(){syncDiscoveryLists();markSettingsChanged()}

Object.assign(ACTIONS,{discoveryChanged,syncDiscoveryApply});
