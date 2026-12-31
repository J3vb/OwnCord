/* OwnCord admin panel: Settings, Message Retention, Backups and Updates. */

/* ═══ Settings ═══ */
/* The keys this page edits. Config-file values (upload limit, voice quality)
   are read-only facts from GET /config, and the owner-only backup policy
   lives on Backups & restore. The owner-only upload file-type lists show
   config.yaml's value until the owner saves one here, which replaces it. */
const EXT_KEYS=['upload_blocked_extensions','upload_allowed_extensions'];
/* Every setting's kind, default and limits come from GET /settings/schema
   (service.SettingsSchema), loaded with the settings, so this page keeps no
   copy of a default or a range: labels and help text stay here, numbers do
   not. Keyed by setting; null until loaded, and while it is null the
   Settings page shows an error and nothing can be saved, since a value could
   be neither checked nor told apart from its default. */
function schemaRow(k){const s=state._settingsSchema;return s&&Object.hasOwn(s,k)?s[k]:null}
/* The stored value the server applies while the setting has no row; '' when unknown. */
function settingDefault(k){const r=schemaRow(k);return r&&typeof r.default==='string'?r.default:''}
/* The schema reply keyed by setting, or null when it does not describe every
   setting this page edits (each number with its range). */
function parseSettingsSchema(body){
  if(!body||!Array.isArray(body.settings))return null;
  const out={};
  body.settings.forEach(r=>{if(r&&typeof r.key==='string')out[r.key]=r});
  const usable=k=>Object.hasOwn(out,k)&&(out[k].kind!=='int'||(Number.isInteger(out[k].min)&&Number.isInteger(out[k].max)))&&(out[k].kind!=='enum'||(Array.isArray(out[k].options)&&out[k].options.length>0));
  return SETTINGS_KEYS.every(usable)?out:null;
}
/* Whether an int setting's schema row accepts raw as typed (digits only, as the field sends it). */
function intAccepts(r,raw){
  if(raw==='')return!!r.allows_empty;
  if(!/^\d{1,9}$/.test(raw))return false;
  const n=Number(raw);
  return(n>=r.min&&n<=r.max)||(n===0&&!!r.allows_zero);
}
/* An int setting's accepted values as a phrase: "0 (off) or 2 to 1000". */
function intRule(r){
  const empty=r.allows_empty?'empty (automatic), ':'';
  if(r.min===0)return empty+'0 (off) or up to '+r.max;
  return empty+(r.allows_zero?'0 (off) or ':'')+r.min+' to '+r.max;
}
/* A switch as the page compares it: 'true' or 'false', anything else reading as the server's default. */
function boolNorm(k,v){
  const t=String(v==null?'':v);
  if(t==='true'||t==='1')return'true';
  if(t==='false'||t==='0')return'false';
  const d=settingDefault(k);
  return d==='true'||d==='1'?'true':'false';
}
/* The AFK timeouts the server accepts, labelled in minutes. */
function afkTimeoutOptions(){
  const r=schemaRow('afk_timeout_seconds');
  return(r&&Array.isArray(r.options)?r.options:[]).map(v=>{const m=Number(v)/60;return[v,Number.isInteger(m)?m+' minute'+(m===1?'':'s'):v+' seconds']});
}
const AFK_JOIN_BITS=0x202; /* READ_MESSAGES | CONNECT_VOICE: both are needed to join */
/* Owner-only: whether a Move Members holder may move the owner. Unset reads as
   the schema's default (on), as the server does (service.VoiceOwnerMovable). */
const OWNER_MOVABLE_KEY='voice_owner_movable';
/* Whether members' game activity is shown on this server. Unset reads as the
   schema's default (on), as the server does (service.GameActivityEnabled).
   Manage Server may change it; it is not owner-only. */
const GAME_ACTIVITY_KEY='game_activity_enabled';
/* The text chat of every voice channel that follows the server. Unset reads
   as the schema's default (on), as the server does
   (service.VoiceTextChatEnabled). A voice channel can turn its own chat on or
   off in its settings. */
const VOICE_TEXT_CHAT_KEY='voice_text_chat_enabled';
/* Downstream video repair (FlexFEC): members' apps ask the media server for
   repair packets on the video they receive. Unset reads as on, as the server
   does (service.VoiceVideoFECEnabled). */
const VIDEO_FEC_KEY='voice_video_fec_enabled';
/* The level members' apps use when the member chose none: '' (no default), 'all' or 'mentions'. */
const NOTIF_DEFAULT_KEY='default_notification_level';
const NOTIF_DEFAULTS=[['','No default'],['all','All messages'],['mentions','Only @mentions']];
/* The text channel that greets each new member; empty is off (WP 8.6). */
const WELCOME_KEY='welcome_channel_id';
/* The video upload cap per person, camera and screen share together, in
   kbit/s; 0 is no limit (service.VoiceMaxVideoKbpsKey). The list offers the
   presets the schema's range accepts; a stored value not in it is shown as
   its own choice so a save never changes it by accident. */
const VIDEO_CAP_KEY='voice_max_video_kbps';
const VIDEO_CAPS=[['0','No limit'],['1000','1 Mbps'],['2500','2.5 Mbps'],['4000','4 Mbps'],['6000','6 Mbps'],['8000','8 Mbps'],['10000','10 Mbps'],['15000','15 Mbps'],['20000','20 Mbps']];
function videoCapOptions(cur){
  const r=schemaRow(VIDEO_CAP_KEY);
  const caps=r?VIDEO_CAPS.filter(([v])=>intAccepts(r,v)):VIDEO_CAPS;
  return caps.some(([v])=>v===cur)?caps:caps.concat([[cur,Number.isFinite(Number(cur))?(Number(cur)/1000)+' Mbps':'No limit (unreadable value)']]);
}
/* The server's own upload speed in Mbit/s, typed once by the admin; empty or 0
   is not set (service.ServerUploadMbpsKey). Only the viewer hint below reads
   it. A stored value that is not a whole number reads as not set. */
const UPLOAD_MBPS_KEY='server_upload_mbps';
/* What one viewer of a full-quality stream takes when no cap is set: the Source
   screen share rate. Pinned to SCREENSHARE_PUBLISH_BITRATES.source in the client
   by a contract test. */
const SOURCE_STREAM_MBPS=10;
/* The share of the line a stream may use; the rest is for voice, chat and overhead. */
const UPLOAD_USABLE=0.8;
/* The upload field's value as a whole number of Mbit/s, or 0 when not set or
   unreadable. */
function uploadMbps(v){const t=String(v==null?'':v).trim();return/^\d{1,9}$/.test(t)?Number(t):0}
/* How many viewers one stream of perViewerMbps can reach on an upload line. */
function viewerCount(upload,perViewerMbps){return Math.floor(upload*UPLOAD_USABLE/perViewerMbps)}
/* The hint under the cap row; empty when no upload speed is set. */
function videoViewerHint(upload,capKbps){
  const up=uploadMbps(upload),r=schemaRow(UPLOAD_MBPS_KEY);
  if(!up||(r&&up>r.max))return'';
  const cap=Number(capKbps);
  const who=n=>n<1?'Not even one person':'About '+n+' '+(n===1?'person':'people');
  if(!(Number.isFinite(cap)&&cap>0)){
    const n=viewerCount(up,SOURCE_STREAM_MBPS),c=viewerCount(up,4);
    return who(n)+' can watch a full-quality stream with no cap (at 4 Mbps: '+c+')';
  }
  const n=viewerCount(up,cap/1000),u=viewerCount(up,SOURCE_STREAM_MBPS);
  return who(n)+' can watch a stream at this cap (with no cap: '+u+')';
}
function updateVideoHint(){
  const el=document.getElementById('videoCapHint');if(!el)return;
  const up=document.getElementById('s-'+UPLOAD_MBPS_KEY),cap=document.getElementById('s-'+VIDEO_CAP_KEY);
  el.textContent=up&&cap?videoViewerHint(/** @type {HTMLInputElement} */(up).value,/** @type {HTMLSelectElement} */(cap).value):'';
}
function videoCapChanged(){updateVideoHint();markSettingsChanged()}
/* The most people one voice room may hold; 0 is no limit, unset is the
   schema's default, the measured size (service.VoiceRoomMaxUsersKey). A
   channel's own user limit can only lower it. The measurements are
   docs/capacity.md's: a 2 vCPU server carries 200 in one room with no loss and
   its voice server is full at about 400. Administrators get a notice in the
   app at 80% of it. */
const ROOM_MAX_KEY='voice_room_max_users';
const ROOM_MEASURED=200;
const ROOM_FULL=400;
/* A stored value as the field shows it; unset is the default the server applies. */
function roomMaxNorm(v){const t=String(v==null?'':v).trim();return t===''?settingDefault(ROOM_MAX_KEY):t}
/* The guide under the field: what was measured and when the notice comes. */
function roomMaxHint(v){
  const t=String(v==null?'':v).trim(),r=schemaRow(ROOM_MAX_KEY);
  if(!r)return'';
  if(t===''||!intAccepts(r,t))return'Enter 0 for no limit, or a number from '+r.min+' to '+r.max+'.';
  const n=Number(t);
  const measured='Measured: a 2 vCPU server carries '+ROOM_MEASURED+' people in one room with no loss; its voice server is full at about '+ROOM_FULL+', where sound breaks up.';
  if(n===0)return'Warning: no limit. '+measured+' Administrators still get a notice in the app at '+Math.ceil(ROOM_MEASURED*0.8)+' people.';
  const warnAt=Math.max(Math.ceil(n*0.8),2);
  if(n>ROOM_MEASURED)return'Warning: above what was measured. '+measured+' Only go higher on a bigger server. Administrators get a notice in the app at '+warnAt+' people.';
  return measured+' Administrators get a notice in the app at '+warnAt+' people.';
}
function updateRoomMaxHint(){
  const el=document.getElementById('roomMaxHint'),input=document.getElementById('s-'+ROOM_MAX_KEY);
  if(el&&input)el.textContent=roomMaxHint(/** @type {HTMLInputElement} */(input).value);
}
function roomMaxChanged(){updateRoomMaxHint();markSettingsChanged()}
/* New members and raids: the join alarm, the new-member wait and the mention
   budget ride the save bar; the lockdown has its own endpoint and applies at
   once. Each number's default and range are the schema's, so a value the
   server would refuse is caught here first and says why. */
const AUTO_LOCKDOWN_KEY='join_alarm_auto_lockdown';
const RAID_NUMBERS={
  join_alarm_count:{label:'New accounts that raise the alarm',unit:''},
  join_alarm_minutes:{label:'Within',unit:' minutes'},
  new_member_wait_minutes:{label:'New-member wait',unit:' minutes'},
  mention_spam_limit:{label:'Mentions per minute',unit:''},
};
const RAID_KEYS=[...Object.keys(RAID_NUMBERS),AUTO_LOCKDOWN_KEY];
/* The Discovery card (discovery.js). */
const DISCOVERY_KEYS=['discovery_enabled','discovery_description','discovery_tags','discovery_languages','discovery_region'];
const SETTINGS_KEYS=['server_name','motd','appeal_contact','registration_mode','require_2fa','afk_timeout_seconds',ROOM_MAX_KEY,VIDEO_CAP_KEY,UPLOAD_MBPS_KEY,WELCOME_KEY,OWNER_MOVABLE_KEY,GAME_ACTIVITY_KEY,VOICE_TEXT_CHAT_KEY,VIDEO_FEC_KEY,NOTIF_DEFAULT_KEY,...EXT_KEYS,...RAID_KEYS,...DISCOVERY_KEYS];
/* A raid setting as the server reads it: unset is its default, a toggle is true/false. */
function raidNorm(k,v){
  if(k===AUTO_LOCKDOWN_KEY)return boolNorm(k,v);
  return String(v==null?'':v).trim()||settingDefault(k);
}
/* The first raid value in `body` the server would refuse, as a sentence, with its key; null when all pass. */
/* A raid number as typed, never filled with the default: a cleared required
   field or a number input the browser could not read (it reads as '') must
   be refused with a message, not saved as the default or as automatic. */
function raidFieldValue(el,raw){
  return el instanceof HTMLInputElement&&el.validity&&el.validity.badInput?'invalid':raw.trim();
}
function raidSettingsProblem(body){
  for(const k of Object.keys(RAID_NUMBERS)){
    if(!(k in body))continue;
    const r=schemaRow(k),raw=String(body[k]);
    if(!r||!intAccepts(r,raw))return{key:k,text:RAID_NUMBERS[k].label+': use '+(r?intRule(r)+RAID_NUMBERS[k].unit:'a number the server accepts')+'.'};
  }
  return null;
}
/* An extension list as the server stores it: lower case, no dots, deduped,
   comma-separated; so a respelled but equal list is not a change. */
function extListNorm(v){return[...new Set(String(v||'').split(/[\s,]+/).map(x=>x.replace(/^\.+/,'').toLowerCase()).filter(Boolean))].join(',')}
function settingNorm(k,v){if(RAID_KEYS.includes(k))return raidNorm(k,v);if(k==='discovery_description')return String(v||'').replace(/\s+/g,' ').trim();return k==='discovery_enabled'||k===OWNER_MOVABLE_KEY||k===GAME_ACTIVITY_KEY||k===VOICE_TEXT_CHAT_KEY||k===VIDEO_FEC_KEY||k==='require_2fa'?boolNorm(k,v):k==='afk_timeout_seconds'?(v||settingDefault(k)):k===VIDEO_CAP_KEY?(String(v||'').trim()||settingDefault(k)):k===ROOM_MAX_KEY?roomMaxNorm(v):k===UPLOAD_MBPS_KEY?String(uploadMbps(v)):EXT_KEYS.includes(k)?extListNorm(v):(v||'')}
function settingsFormValues(keys){
  const out={};
  keys.forEach(k=>{
    const el=document.getElementById('s-'+k);if(!el)return;
    if(el instanceof HTMLFieldSetElement){const r=el.querySelector('input:checked');out[k]=r instanceof HTMLInputElement?r.value:'';return}
    const raw=/** @type {HTMLInputElement} */(el).value;
    // A typed upload speed or room limit goes to the server as typed, so a bad edit is refused instead of
    // saved as 0 (for the room limit, an emptied field would otherwise lift it).
    out[k]=el.classList.contains('toggle')?(el.classList.contains('on')?'true':'false'):k===UPLOAD_MBPS_KEY?(raw.trim()||'0'):k===ROOM_MAX_KEY?raw.trim():Object.hasOwn(RAID_NUMBERS,k)?raidFieldValue(el,raw):settingNorm(k,raw);
  });
  return out;
}
/* Only what actually changed. The server's require_2fa enrollment
   precondition (service.validateRequire2FAUpdate) keys on the key's mere
   presence in the PATCH, not on whether its value moved — so resending it
   unchanged re-runs that precondition for a save that never touched it and
   can wedge the whole page once any TOTP-less user exists. */
function settingsDiff(values){
  const cur=state._settings||{};const body={};
  Object.keys(values).forEach(k=>{if(values[k]!==settingNorm(k,cur[k]))body[k]=values[k]});
  return body;
}
function settingsRow(key,name,desc,ctrl){
  return'<div class="setting-row"><div class="setting-info"><label class="setting-name" for="s-'+key+'">'+name+'</label>'+(desc?'<div class="setting-desc" id="s-'+key+'-desc">'+desc+'</div>':'')+'</div><div class="setting-ctrl">'+ctrl+'</div></div>';
}
function settingsCard(title,body){const id='sc-'+title.replace(/\W+/g,'-');return'<section class="section-card" aria-labelledby="'+id+'"><div class="section-card-header"><h3 id="'+id+'">'+esc(title)+'</h3></div><div class="section-card-body">'+body+'</div></section>'}
function voiceQualityLabel(q){return{low:'Low',medium:'Medium',high:'High'}[q]||q||'Unknown'}

/* ═══ Server icon ═══ */
/* Saved at once, not with the Save bar: the picture is a file the server stores
   (PUT/DELETE /server-icon), not a settings value. The chosen image is centre
   cropped to a square and drawn on a 128 px canvas, so what the server gets is
   a small PNG inside its 32-256 px square limit. */
const SERVER_ICON_PX=128;
function serverIconRow(hash){
  const shown=hash?'<img class="server-icon-preview" src="/api/v1/server-icon?v='+encodeURIComponent(hash)+'" alt="Current server icon" width="48" height="48">':'<span class="setting-desc">No icon set</span>';
  return'<div class="setting-row" id="serverIconRow"><div class="setting-info"><div class="setting-name">Server icon</div><div class="setting-desc" id="serverIconDesc">Shown in the server list of the desktop client. The picture is cropped to a square and shrunk to '+SERVER_ICON_PX+' px. It applies as soon as you choose it, without Save</div></div>'
    +'<div class="setting-ctrl server-icon-ctrl">'+shown+pickFile('serverIconFile','image/*','Choose a server icon',{after:'uploadServerIcon'})
    +(hash?'<button class="btn btn-ghost" data-action="removeServerIcon">Remove</button>':'')+'</div></div>';
}
async function serverIconRequest(method,body){
  const headers={'Authorization':'Bearer '+state.token};
  if(body)headers['Content-Type']='image/png';
  const res=await fetch('/admin/api/server-icon',{method,headers,body});
  if(res.status===401){handleSessionExpired();throw new Error('Your session expired — sign in again.')}
  const data=await res.json().catch(()=>null);
  if(!res.ok)throw new Error((data&&data.message)||res.statusText);
  return data||{icon:''};
}
function showServerIcon(hash){
  state._settings={...state._settings,server_icon:hash};
  const row=document.getElementById('serverIconRow');
  if(row)row.outerHTML=serverIconRow(hash);
  syncDiscovery();
}
/* The picture as a 128 px PNG, centre cropped to a square. */
async function serverIconBlob(file){
  const bmp=await createImageBitmap(file);
  const side=Math.min(bmp.width,bmp.height);
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=SERVER_ICON_PX;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw new Error('This browser cannot draw the icon');
  ctx.drawImage(bmp,(bmp.width-side)/2,(bmp.height-side)/2,side,side,0,0,SERVER_ICON_PX,SERVER_ICON_PX);
  if(typeof bmp.close==='function')bmp.close();
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!blob)throw new Error('Could not turn the picture into a PNG');
  return blob;
}
/** @this {HTMLInputElement} */
async function uploadServerIcon(){
  const input=this;
  const file=input.files&&input.files[0];
  if(!file)return;
  try{
    const blob=await serverIconBlob(file);
    const out=await serverIconRequest('PUT',blob);
    showServerIcon(out.icon);showToast('Server icon updated');
  }catch(e){showToast(e&&e.message?e.message:'Could not use that picture','error')}
  /* Cleared so choosing the same file again fires a change event; a success has
     already replaced the row, so this reaches the old input only on failure. */
  input.value='';
  const name=document.getElementById('serverIconFileName');
  if(name)name.textContent='No file chosen';
}
async function removeServerIcon(){
  try{await serverIconRequest('DELETE');showServerIcon('');showToast('Server icon removed')}
  catch(e){showToast(e.message,'error')}
}

async function renderSettings(){
  let settings,facts=null,schemaErr='';
  try{settings=await api('GET','/settings')}catch(e){return'<div class="page-title">Settings</div><p style="color:var(--text-danger)">'+esc(e.message)+'</p>'}
  try{state._settingsSchema=parseSettingsSchema(await api('GET','/settings/schema'))}catch(e){state._settingsSchema=null;schemaErr=e.message||''}
  if(!state._settingsSchema)return'<div class="page-title">Settings</div><p class="callout-warning" id="settingsSchemaError" role="alert">'+esc('The settings could not be shown: the server did not send their limits'+(schemaErr?' ('+schemaErr+')':'')+'. Nothing was changed, and nothing can be saved here until they load.')+'</p><button class="btn btn-accent" data-action="renderContent">Retry</button>';
  try{facts=await api('GET','/config')}catch(e){}
  EXT_KEYS.forEach(k=>{if(!(k in settings)&&facts&&Array.isArray(facts[k]))settings[k]=facts[k].join(',')});
  state._settings={...settings};
  setSettingsChanged(false);
  const v=k=>settings[k]||'';
  const on=settingNorm('require_2fa',v('require_2fa'))==='true';
  let html='<div class="page-title">Settings</div><div class="page-desc">How your server presents itself and who can join.'+(isOwner()?' The backup schedule is on <button class="link-btn" data-action="navigateTo" data-args="'+actArgs('backups')+'">Backups &amp; restore</button>.':'')+'</div>';
  html+=settingsCard('General',
    settingsRow('server_name','Server name','Shown in the client and at the top of this panel','<input class="form-input" id="s-server_name" value="'+esc(v('server_name'))+'" aria-describedby="s-server_name-desc" data-input-action="markSettingsChanged">')
    +settingsRow('motd','Message of the day','Shown to members when they connect','<input class="form-input" id="s-motd" value="'+esc(v('motd'))+'" aria-describedby="s-motd-desc" data-input-action="markSettingsChanged">')
    +settingsRow('appeal_contact','Appeal contact','Shown to a banned member when they try to sign in, so they know how to reach you. Leave empty to show nothing. Up to 200 characters.','<input class="form-input" id="s-appeal_contact" value="'+esc(v('appeal_contact'))+'" aria-describedby="s-appeal_contact-desc" data-input-action="markSettingsChanged">')
    +serverIconRow(v('server_icon')));
  html+=settingsCard('Access & registration',regModeCards(v('registration_mode')||'invite'));
  html+=await raidCard(v);
  html+=discoveryCard(v,facts);
  html+=settingsCard('Security',
    '<div class="setting-row"><div class="setting-info"><div class="setting-name" id="s-require_2fa-name">Require two-factor authentication</div><div class="setting-desc" id="s-require_2fa-desc">Every member must turn on 2FA before they can use the server</div></div><div class="setting-ctrl"><button class="toggle '+(on?'on':'')+'" id="s-require_2fa" role="switch" aria-checked="'+on+'" aria-labelledby="s-require_2fa-name" aria-describedby="s-require_2fa-desc" data-action="toggleSetting"></button></div></div>');
  html+=await voiceCard(v('afk_timeout_seconds')||settingDefault('afk_timeout_seconds'),isOwner()?settingNorm(OWNER_MOVABLE_KEY,v(OWNER_MOVABLE_KEY))==='true':null,settingNorm(VIDEO_CAP_KEY,v(VIDEO_CAP_KEY)),v(UPLOAD_MBPS_KEY),settingNorm(ROOM_MAX_KEY,v(ROOM_MAX_KEY)),settingNorm(VIDEO_FEC_KEY,v(VIDEO_FEC_KEY))==='true');
  const voiceTextChatOn=settingNorm(VOICE_TEXT_CHAT_KEY,v(VOICE_TEXT_CHAT_KEY))==='true';
  html+=settingsCard('Voice channel chat',
    '<div class="setting-row"><div class="setting-info"><div class="setting-name" id="s-'+VOICE_TEXT_CHAT_KEY+'-name">Text chat in voice channels</div><div class="setting-desc" id="s-'+VOICE_TEXT_CHAT_KEY+'-desc">Turn it off and voice channels have no chat: members\' apps hide it and the server refuses new messages there. Old messages are kept and come back when you turn it on again. A voice channel can turn its own chat on or off in its settings</div></div><div class="setting-ctrl"><button class="toggle '+(voiceTextChatOn?'on':'')+'" id="s-'+VOICE_TEXT_CHAT_KEY+'" role="switch" aria-checked="'+voiceTextChatOn+'" aria-labelledby="s-'+VOICE_TEXT_CHAT_KEY+'-name" aria-describedby="s-'+VOICE_TEXT_CHAT_KEY+'-desc" data-action="toggleSetting"></button></div></div>');
  const gameActivityOn=settingNorm(GAME_ACTIVITY_KEY,v(GAME_ACTIVITY_KEY))==='true';
  html+=settingsCard('Member activity (games and music)',
    '<div class="setting-row"><div class="setting-info"><div class="setting-name" id="s-'+GAME_ACTIVITY_KEY+'-name">Show what members are playing and listening to</div><div class="setting-desc" id="s-'+GAME_ACTIVITY_KEY+'-desc">This covers games and music. Turn it off and no one sees what anyone is playing or listening to on this server. Games and songs already shown are cleared at once, and members\' apps stop sending them</div></div><div class="setting-ctrl"><button class="toggle '+(gameActivityOn?'on':'')+'" id="s-'+GAME_ACTIVITY_KEY+'" role="switch" aria-checked="'+gameActivityOn+'" aria-labelledby="s-'+GAME_ACTIVITY_KEY+'-name" aria-describedby="s-'+GAME_ACTIVITY_KEY+'-desc" data-action="toggleSetting"></button></div></div>');
  html+=settingsCard('Default notifications',
    settingsRow(NOTIF_DEFAULT_KEY,'Default notification level','What members\' apps notify for when the member has not chosen a level for the server or a channel. A channel can set its own default in its settings. It can make members\' apps quieter, never louder than the level set in the app: Only @mentions quiets apps set to All messages, and All messages changes nothing for apps set to Only @mentions or Nothing (new installs start at Only @mentions). Phone push is not affected',afkSelect('s-'+NOTIF_DEFAULT_KEY,NOTIF_DEFAULTS,settingNorm(NOTIF_DEFAULT_KEY,v(NOTIF_DEFAULT_KEY)),' aria-describedby="s-'+NOTIF_DEFAULT_KEY+'-desc" data-change-action="markSettingsChanged"')));
  html+=await welcomeCard(v(WELCOME_KEY));
  const owner=isOwner();
  const extInput=k=>'<input class="form-input" id="s-'+k+'" value="'+esc(v(k).split(',').filter(Boolean).join(', '))+'" aria-describedby="s-'+k+'-desc" data-input-action="markSettingsChanged"'+(owner?'':' disabled')+'>';
  html+=settingsCard('Upload file types',
    '<p class="setting-desc">Executables and scripts that start with a program signature are refused by their content. The one exception: removing <code>exe</code> or <code>dll</code> from the blocked list lets Windows programs with that extension through (a renamed one is still refused). These lists refuse files by their last extension, however it is capitalised, so <code>report.pdf.bat</code> is refused for <code>bat</code>. Separate extensions with commas.'+(owner?'':' Only the server owner can change the file types.')+'</p>'
    +settingsRow('upload_blocked_extensions','Blocked file types','Never accepted',extInput('upload_blocked_extensions'))
    +settingsRow('upload_allowed_extensions','Allow only these file types','Leave empty to accept any file type that is not blocked',extInput('upload_allowed_extensions')));
  /* Facts, not inputs: these take effect from config.yaml at start-up, so
     an editable-looking field here would change nothing. The running-config
     card shows the effective values an operator would otherwise read
     config.yaml for (SRE-07). Secrets only ever cross as a configured flag,
     and the server leaves out the host path and endpoints for a caller that
     is not an administrator, so those rows drop out. A value left empty in
     config.yaml reads "Not set", and a zero that switches a feature off reads
     as what it means. */
  let factRows;
  if(facts)factRows=[
    ['Port',facts.server_port,'server.port'],
    ['TLS',facts.tls_mode,'tls.mode'],
    ['TLS domain','tls_domain' in facts?facts.tls_domain:undefined,'tls.domain'],
    ['Max upload size',facts.upload_max_size_mb+' MB','upload.max_size_mb'],
    ['Per-user quota',facts.user_quota_mb?facts.user_quota_mb+' MB':'Unlimited','upload.user_quota_mb'],
    ['Voice quality',voiceQualityLabel(facts.voice_quality),'voice.quality'],
    ['Voice URL','voice_url' in facts?facts.voice_url:undefined,'voice.livekit_url'],
    ['Max connections',facts.max_ws_connections||'Unlimited','server.max_ws_connections'],
    ['Reserved disk headroom',facts.min_free_disk_mb?facts.min_free_disk_mb+' MB':'Off','server.min_free_disk_mb'],
    ['Backup directory','backup_dir' in facts?facts.backup_dir:undefined,'backup.dir'],
    ['Log level',facts.logging_level,'logging.level'],
    ['GIF',facts.gif_configured?'Configured':'Not configured','gif.api_key'],
    ['GitHub updates',facts.github_configured?'Configured':'Not configured','github.token'],
    ['Report retention',facts.moderation_report_retention_days?facts.moderation_report_retention_days+' days':'Never','moderation.report_retention_days'],
    ['Action retention',facts.moderation_action_retention_days?facts.moderation_action_retention_days+' days':'Never','moderation.action_retention_days'],
  ].filter(([,val])=>val!==undefined).map(([n,val,key])=>'<div class="fact-row"><dt>'+n+'</dt><dd><span class="fact-value">'+esc(val===''?'Not set':String(val))+'</span><code class="fact-key">'+key+'</code></dd></div>').join('');
  html+=settingsCard('Running configuration','<p class="setting-desc">The values this server started with. Change them on the '+configPageLink()+'; they apply after a restart. Only a value set by an <code>OWNCORD_</code> environment variable has to be changed on the host. Use the Logs page to raise the log level for a while.</p>'
    +(facts?'<dl class="fact-list">'+factRows+'</dl>':'<p class="setting-desc" style="margin-top:8px">The running configuration could not be read.</p>'));
  html+='<div class="save-bar" id="settingsSaveBar" role="region" aria-label="Save settings"><span class="save-bar-status" id="settingsSaveState" role="status">All changes saved</span>'
    +'<button class="btn btn-ghost" id="discardSettingsBtn" data-action="discardSettings" disabled>Discard</button>'
    +'<button class="btn btn-accent" id="saveSettingsBtn" data-action="saveSettings" disabled>Save changes</button></div>';
  return html;
}

/* Voice: one card, two parts. AFK: the timeout is an ordinary setting and
   rides the save bar. The channel has its own endpoint, so its select saves
   on change and reports beside itself; neither save claims the other. GET
   /channels is Manage Channels, so a Manage Server admin without it sees the
   select disabled. Moving members is the owner's own toggle (movable is null
   for everyone else, and the part is left out). */
function afkSelect(id,opts,cur,attrs){
  return'<select class="filter-select" id="'+id+'"'+attrs+'>'+opts.map(([val,label])=>'<option value="'+esc(val)+'"'+(val===cur?' selected':'')+'>'+esc(label)+'</option>').join('')+'</select>';
}
async function voiceCard(timeout,movable,videoCap,uploadRaw,roomMax,videoFec){
  let channels=null,chErr='';
  try{const r=await api('GET','/channels');if(Array.isArray(r))channels=r}catch(e){chErr=e.message||''}
  const voice=(channels||[]).filter(c=>c.type==='voice');
  const current=voice.find(c=>c.afk)||null;
  state._afkChannel=current?current.id:null;
  state._afkVoice=voice;
  const opts=[['','None']].concat(voice.filter(c=>!c.archived||c.afk).map(c=>[String(c.id),c.name+(c.archived?' (archived)':'')]));
  const chSel=channels
    ?afkSelect('s-afk_channel',opts,current?String(current.id):'',' aria-describedby="s-afk_channel-desc" data-change-action="saveAfkChannel"')
    :afkSelect('s-afk_channel',[['','Channels unavailable']],'',' disabled aria-describedby="s-afk_channel-desc"');
  const timeoutSel=afkSelect('s-afk_timeout_seconds',afkTimeoutOptions(),timeout,' aria-describedby="s-afk_timeout_seconds-desc" data-change-action="markSettingsChanged"');
  const warnings=await afkWarningsHtml(current);
  const moving=movable===null?'':'<h4 class="setting-sub">Moving members</h4>'
    +'<div class="setting-row"><div class="setting-info"><div class="setting-name" id="s-'+OWNER_MOVABLE_KEY+'-name">Members with Move Members can move the owner</div><div class="setting-desc" id="s-'+OWNER_MOVABLE_KEY+'-desc">Turn this off and nobody can move the owner between voice channels</div></div><div class="setting-ctrl"><button class="toggle '+(movable?'on':'')+'" id="s-'+OWNER_MOVABLE_KEY+'" role="switch" aria-checked="'+movable+'" aria-labelledby="s-'+OWNER_MOVABLE_KEY+'-name" aria-describedby="s-'+OWNER_MOVABLE_KEY+'-desc" data-action="toggleSetting"></button></div></div>';
  return settingsCard('Voice',
    '<h4 class="setting-sub">Idle members (AFK)</h4>'
    +settingsRow('afk_channel','AFK channel','Members idle for 10 minutes, then the time below, are moved here and can only listen: no microphone, camera or screen sharing. Only idle members are moved, and anyone who could not join the channel stays where they are. Saves as soon as you choose.'
      ,'<div class="afk-ctrl">'+chSel+'<span class="setting-desc" id="afkChannelState" role="status">'+(channels?'':esc((chErr||'Could not load channels')+' Choosing the AFK channel needs Manage Channels.'))+'</span></div>')
    +'<div id="afkWarnings" aria-live="polite">'+warnings+'</div>'
    +settingsRow('afk_timeout_seconds','Move after','How long a member must stay idle, on top of the 10 minutes the app waits before marking them idle',timeoutSel)
    +moving
    +'<h4 class="setting-sub">Room size</h4>'
    +settingsRow(ROOM_MAX_KEY,'Largest voice room','The most people one voice channel may hold at once. 0 is no limit. A channel\'s own user limit can only make it smaller. Voice moderators can still join a full room',
      '<input class="form-input" type="number" min="0" max="'+schemaRow(ROOM_MAX_KEY).max+'" step="1" inputmode="numeric" id="s-'+ROOM_MAX_KEY+'" value="'+esc(roomMax)+'" aria-describedby="s-'+ROOM_MAX_KEY+'-desc roomMaxHint" data-input-action="roomMaxChanged">')
    +'<div class="setting-desc" id="roomMaxHint" role="status" aria-live="polite">'+esc(roomMaxHint(roomMax))+'</div>'
    +'<h4 class="setting-sub">Video</h4>'
    +settingsRow(VIDEO_CAP_KEY,'Max video upload per person','The most one person may send for camera and screen share together. Lower it when your server\'s upload line is limited: every viewer of a stream gets their own copy from the server. Members\' apps follow it at once, with no rejoin: each viewer receives at most this much from one person (camera and share together)',afkSelect('s-'+VIDEO_CAP_KEY,videoCapOptions(videoCap),videoCap,' aria-describedby="s-'+VIDEO_CAP_KEY+'-desc" data-change-action="videoCapChanged"'))
    +'<div class="setting-desc" id="videoCapHint" role="status" aria-live="polite">'+esc(videoViewerHint(uploadRaw,videoCap))+'</div>'
    +settingsRow(UPLOAD_MBPS_KEY,'Server upload speed (Mbit/s)','Your server\'s upload speed, as your provider states it. Used only for the estimate above; it changes nothing else',
      '<input class="form-input" type="number" min="1" max="'+schemaRow(UPLOAD_MBPS_KEY).max+'" step="1" inputmode="numeric" id="s-'+UPLOAD_MBPS_KEY+'" value="'+(uploadMbps(uploadRaw)?uploadMbps(uploadRaw):'')+'" aria-describedby="s-'+UPLOAD_MBPS_KEY+'-desc" data-input-action="videoCapChanged">')
    +'<div class="setting-row"><div class="setting-info"><div class="setting-name" id="s-'+VIDEO_FEC_KEY+'-name">Repair lost video packets</div><div class="setting-desc" id="s-'+VIDEO_FEC_KEY+'-desc">When a member\'s connection loses packets, the server adds repair data to the video they watch, so the picture freezes less. It costs nothing on a clean connection; on a lossy one that member downloads about half again as much. Members\' apps follow it at once. A LiveKit you run yourself needs the flexfec block from livekit.yaml.example</div></div><div class="setting-ctrl"><button class="toggle '+(videoFec?'on':'')+'" id="s-'+VIDEO_FEC_KEY+'" role="switch" aria-checked="'+videoFec+'" aria-labelledby="s-'+VIDEO_FEC_KEY+'-name" aria-describedby="s-'+VIDEO_FEC_KEY+'-desc" data-action="toggleSetting"></button></div></div>');
}
/* Welcome messages: an ordinary setting that rides the save bar. The choices
   are Off and every non-archived text channel; a saved channel that has since
   been archived stays listed (marked) so a save never clears it by accident.
   GET /channels is Manage Channels, so without it the select is shown disabled
   under another id, which keeps it out of the save: an unreadable list must not
   read as Off. */
async function welcomeCard(current){
  let channels=null;
  try{const r=await api('GET','/channels');if(Array.isArray(r))channels=r}catch(e){}
  const hint='A line greets each new member in this channel.';
  if(!channels)return settingsCard('Welcome messages',settingsRow('welcome_channel_unavailable','Welcome channel',hint+' Choosing it needs Manage Channels.',afkSelect('s-welcome_channel_unavailable',[['','Channels unavailable']],'',' disabled aria-describedby="s-welcome_channel_unavailable-desc"')));
  const text=channels.filter(c=>c.type==='text'&&(!c.archived||String(c.id)===current));
  const opts=[['','Off']].concat(text.map(c=>[String(c.id),c.name+(c.archived?' (archived)':'')]));
  return settingsCard('Welcome messages',settingsRow(WELCOME_KEY,'Welcome channel',hint,afkSelect('s-'+WELCOME_KEY,opts,current,' aria-describedby="s-'+WELCOME_KEY+'-desc" data-change-action="markSettingsChanged"')));
}
/* New members and raids. The lockdown part reads GET /api/v1/server/lockdown
   (Manage Server, as this page is) and saves on its own buttons; the rest are
   ordinary settings on the save bar. */
const LOCKDOWN_DURATIONS=[['30','30 minutes'],['60','1 hour'],['360','6 hours'],['1440','24 hours'],['0','Until turned off']];
const LOCKDOWN_REASON_MAX=128;
async function lockdownApi(method,body){
  const init={method,headers:{'Authorization':'Bearer '+state.token}};
  if(body!==undefined){init.headers['Content-Type']='application/json';init.body=JSON.stringify(body)}
  const res=await fetch('/api/v1/server/lockdown',init);
  if(res.status===401){handleSessionExpired();throw new Error('Your session expired — sign in again.')}
  const text=await res.text();
  let data=null;
  if(text){try{data=JSON.parse(text)}catch(e){data=null}}
  if(!res.ok)throw new Error((data&&(data.message||data.error))||text.trim()||res.statusText);
  return data||{active:false};
}
function lockdownStateText(ld){
  if(!ld||!ld.active)return'Off. People can join as the sign-up mode allows.';
  const d=ld.until?utcDate(ld.until):null;
  const when=d&&!isNaN(d.getTime())?'On until '+d.toLocaleString():'On until turned off';
  return when+'. Sign-ups and invite codes are paused.'+(ld.reason?' Reason: '+ld.reason:'');
}
function showLockdownState(ld){
  const st=document.getElementById('lockdownState');if(st){st.textContent=lockdownStateText(ld);st.style.color=''}
  const off=document.getElementById('lockdownOffBtn');if(off)off.hidden=!(ld&&ld.active);
  const on=document.getElementById('lockdownOnBtn');if(on)on.textContent=ld&&ld.active?'Replace lockdown':'Turn on lockdown';
}
function lockdownFailed(e){
  const st=document.getElementById('lockdownState');
  if(st){st.textContent='Not changed: '+e.message;st.style.color='var(--text-danger)'}
}
async function startLockdown(){return once('lockdown',async()=>{
  const sel=document.getElementById('lockdownMinutes');
  const input=document.getElementById('lockdownReason');
  if(!(sel instanceof HTMLSelectElement)||!(input instanceof HTMLInputElement))return;
  const reason=input.value.replace(/\s+/g,' ').trim();
  if([...reason].length>LOCKDOWN_REASON_MAX){lockdownFailed(new Error('The reason can be at most '+LOCKDOWN_REASON_MAX+' characters.'));return}
  const body={minutes:parseInt(sel.value,10)};
  if(reason)body.reason=reason;
  try{showLockdownState(await lockdownApi('PUT',body));showToast('Lockdown on')}
  catch(e){lockdownFailed(e)}
})}
async function stopLockdown(){return once('lockdown',async()=>{
  try{showLockdownState(await lockdownApi('DELETE'));showToast('Lockdown off')}
  catch(e){lockdownFailed(e)}
})}
function raidNumberRow(k,name,desc,v){
  const r=schemaRow(k),def=settingDefault(k);
  return settingsRow(k,name,desc,'<input class="form-input" type="number" min="'+(r.allows_zero?0:r.min)+'" max="'+r.max+'" step="1" inputmode="numeric" id="s-'+k+'" value="'+esc(def?raidNorm(k,v(k)):String(v(k)||'').trim())+'"'+(def?' required':' placeholder="Automatic"')+' aria-describedby="s-'+k+'-desc" data-input-action="markSettingsChanged">');
}
async function raidCard(v){
  let ld=null,ldErr='';
  try{ld=await lockdownApi('GET')}catch(e){ldErr=e.message||'Could not read the lockdown.'}
  const auto=raidNorm(AUTO_LOCKDOWN_KEY,v(AUTO_LOCKDOWN_KEY))==='true';
  const count=schemaRow('join_alarm_count'),wait=schemaRow('new_member_wait_minutes'),mentions=schemaRow('mention_spam_limit');
  return settingsCard('New members and raids',
    '<h4 class="setting-sub">Lockdown</h4>'
    +'<div class="setting-row"><div class="setting-info"><label class="setting-name" for="lockdownMinutes">Pause new members</label><div class="setting-desc" id="lockdownDesc">Stops sign-ups and invite codes in every sign-up mode without changing it. Members already here are not affected. It ends by itself. Applies as soon as you choose, without Save</div>'
    +'<div class="setting-desc" id="lockdownState" role="status"'+(ldErr?' style="color:var(--text-danger)"':'')+'>'+esc(ldErr?'Not read: '+ldErr:lockdownStateText(ld))+'</div></div>'
    +'<div class="setting-ctrl afk-ctrl">'+afkSelect('lockdownMinutes',LOCKDOWN_DURATIONS,'60',' aria-describedby="lockdownDesc"')
    +'<label class="sr-only" for="lockdownReason">Lockdown reason (optional)</label><input class="form-input" id="lockdownReason" maxlength="'+LOCKDOWN_REASON_MAX+'" placeholder="Reason (optional)">'
    +'<div class="btn-row"><button class="btn btn-accent" id="lockdownOnBtn" data-action="startLockdown">'+(ld&&ld.active?'Replace lockdown':'Turn on lockdown')+'</button>'
    +'<button class="btn btn-ghost" id="lockdownOffBtn" data-action="stopLockdown"'+(ld&&ld.active?'':' hidden')+'>Turn off</button></div></div></div>'
    +'<h4 class="setting-sub">Join alarm</h4>'
    +'<div class="callout-warning" id="raidSettingsError" role="alert" hidden></div>'
    +raidNumberRow('join_alarm_count','New accounts that raise the alarm','Moderators are told when this many accounts join within the time below. 0 turns the alarm off; otherwise '+count.min+' to '+count.max,v)
    +raidNumberRow('join_alarm_minutes','Within (minutes)','The window the accounts are counted in, '+intRule(schemaRow('join_alarm_minutes'))+' minutes',v)
    +'<div class="setting-row"><div class="setting-info"><div class="setting-name" id="s-'+AUTO_LOCKDOWN_KEY+'-name">Lock down by itself</div><div class="setting-desc" id="s-'+AUTO_LOCKDOWN_KEY+'-desc">When the alarm goes off, also pause new members for one hour. After you turn a lockdown off, the alarm waits one window before it can do this again</div></div><div class="setting-ctrl"><button class="toggle '+(auto?'on':'')+'" id="s-'+AUTO_LOCKDOWN_KEY+'" role="switch" aria-checked="'+auto+'" aria-labelledby="s-'+AUTO_LOCKDOWN_KEY+'-name" aria-describedby="s-'+AUTO_LOCKDOWN_KEY+'-desc" data-action="toggleSetting"></button></div></div>'
    +'<h4 class="setting-sub">New members</h4>'
    +raidNumberRow('new_member_wait_minutes','New-member wait (minutes)','How long a new account that holds only the default role waits before it can post, react, upload, start a DM or join voice. Empty is automatic: 5 minutes in open sign-up mode, off in the others. 0 turns it off; at most '+wait.max,v)
    +raidNumberRow('mention_spam_limit','Mentions per minute','How many mentions a member may send in a minute; @everyone and @here count 10. A message over it is not sent, and a second one within 10 minutes times the sender out for 10 minutes. Moderators are exempt. 0 turns it off; at most '+mentions.max,v));
}
async function afkWarningsHtml(ch){
  if(!ch)return'';
  const out=[];
  if(ch.voice_max_users>0)out.push('This channel has a user limit of '+ch.voice_max_users+'. When it is full, idle members stay where they are. Set the limit to 0 so nobody is skipped.');
  try{
    /* GET /roles is Manage Roles; without it the check is skipped. The
       channel's list is sorted by position and does not mark the default. */
    const defId=((await api('GET','/roles'))||[]).find(r=>r.is_default);
    const roles=((await api('GET','/channels/'+ch.id+'/permissions'))||{}).roles||[];
    const def=defId&&roles.find(r=>r.role_id===defId.id);
    if(def&&(def.permissions&ADMIN_BIT)===0&&((((def.permissions&~def.deny)|def.allow)&AFK_JOIN_BITS)!==AFK_JOIN_BITS))
      out.push('"'+def.role_name+'" cannot join this channel (it needs Read Messages and Connect), so members without another role that can will not be moved. Allow both for it in the channel access settings.');
  }catch(e){}
  return out.map(m=>'<div class="callout-warning" role="note">'+esc(m)+'</div>').join('');
}
async function saveAfkChannel(){
  const sel=document.getElementById('s-afk_channel');
  const st=document.getElementById('afkChannelState');
  if(!(sel instanceof HTMLSelectElement))return;
  const id=sel.value?parseInt(sel.value,10):null;
  const prev=state._afkChannel;
  sel.disabled=true;if(st){st.textContent='Saving…';st.style.color=''}
  try{
    await api('PUT','/afk-channel',{channel_id:id});
    state._afkChannel=id;
    if(st)st.textContent='Saved';
    showToast(id===null?'AFK channel cleared':'AFK channel saved');
    const w=document.getElementById('afkWarnings');
    const ch=(state._afkVoice||[]).find(c=>c.id===id)||null;
    const html=await afkWarningsHtml(ch);
    if(w&&state._afkChannel===id)w.innerHTML=html;
  }catch(e){
    sel.value=prev===null||prev===undefined?'':String(prev);
    if(st){st.textContent='Not saved: '+e.message;st.style.color='var(--text-danger)'}
  }
  sel.disabled=false;
}

/* Registration as four radio cards, each with what it means for someone
   trying to join; only the chosen one's line is at full contrast. A change
   feeds the same markSettingsChanged tracking as every other field, so the
   save bar, the nav's unsaved dot and B5's unload guard all see it. */
const REG_MODE_EFFECT={
  closed:'Nobody can create an account.',
  invite:'People need a valid invite code to join.',
  approval:'New accounts wait in Members until you approve them.',
  open:'Anyone who can reach the server can join.',
};
function regModeCards(cur){
  const cards=REG_MODES.map(([val,label])=>'<label class="radio-card"><input type="radio" name="registration_mode" value="'+val+'"'+(cur===val?' checked':'')+' data-change-action="markSettingsChanged">'
    +'<span class="radio-card-text"><span class="radio-card-title">'+esc(label)+'</span><span class="radio-card-desc">'+esc(REG_MODE_EFFECT[val]||'')+'</span></span></label>').join('');
  return'<fieldset class="radio-cards" id="s-registration_mode"'+(cur==='approval'?' aria-describedby="s-registration_mode-desc"':'')+'><legend class="setting-name">Who can join</legend>'
    +'<div class="radio-card-grid">'+cards+'</div>'
    +'<p class="setting-desc" id="s-registration_mode-desc"'+(cur==='approval'?'':' hidden')+'>Waiting accounts are under <button type="button" class="link-btn" data-action="showPendingMembers">Members › Pending</button>.</p></fieldset>';
}
function syncRegModeHint(){
  const approval=!!document.querySelector('input[name="registration_mode"][value="approval"]:checked');
  const hint=document.getElementById('s-registration_mode-desc');if(hint)hint.hidden=!approval;
  const set=document.getElementById('s-registration_mode');
  if(set){if(approval)set.setAttribute('aria-describedby','s-registration_mode-desc');else set.removeAttribute('aria-describedby')}
}
function showPendingMembers(){
  const prev=state.membersTab;state.membersTab='pending';
  navigateTo('users');
  if(state.section!=='users')state.membersTab=prev;
}

function setSettingsChanged(changed){
  if(state.settingsChanged!==changed){state.settingsChanged=changed;renderNav()}
  const s=document.getElementById('settingsSaveState');if(s)s.textContent=changed?'Unsaved changes':'All changes saved';
  const bar=document.getElementById('settingsSaveBar');if(bar)bar.classList.toggle('dirty',changed);
  ['saveSettingsBtn','discardSettingsBtn'].forEach(id=>{const b=document.getElementById(id);if(b instanceof HTMLButtonElement)b.disabled=!changed});
  syncDiscovery();
}

function markSettingsChanged(){
  syncRegModeHint();
  setSettingsChanged(Object.keys(settingsDiff(settingsFormValues(SETTINGS_KEYS))).length>0);
}

function discardSettings(){renderContent()}

async function saveSettings(){
  const btn=document.getElementById('saveSettingsBtn');
  if(!state._settingsSchema){showToast('Not saved: the settings\' limits did not load. Reload the page to try again.','error');return}
  if(btn instanceof HTMLButtonElement){if(btn.disabled)return;btn.disabled=true}
  const body=settingsDiff(settingsFormValues(SETTINGS_KEYS));
  if(!Object.keys(body).length){setSettingsChanged(false);showToast('Settings saved');return}
  const bad=raidSettingsProblem(body);
  if(bad){
    showToast(bad.text,'error');
    const msg=document.getElementById('raidSettingsError');if(msg){msg.textContent=bad.text;msg.hidden=false}
    const el=document.getElementById('s-'+bad.key);if(el){el.setAttribute('aria-invalid','true');el.focus()}
    if(btn instanceof HTMLButtonElement)btn.disabled=false;
    return;
  }
  RAID_KEYS.forEach(k=>{const el=document.getElementById('s-'+k);if(el)el.removeAttribute('aria-invalid')});
  const raidMsg=document.getElementById('raidSettingsError');if(raidMsg){raidMsg.textContent='';raidMsg.hidden=true}
  try{
    state._settings={...state._settings,...await api('PATCH','/settings',body)};
    if('server_name' in body&&state.me){state.me.server_name=body.server_name;renderTopbar()}
    setSettingsChanged(false);showToast('Settings saved');
  }catch(e){
    showToast(e.message,'error');
    if(btn instanceof HTMLButtonElement)btn.disabled=false;
  }
}

/* ═══ Message Retention (B4-11) ═══ */
/* Retention deletes message history continuously and irreversibly, so this
   page leads with GET /retention/preview: per channel with an effective
   window, how many messages the next sweep takes under the policy as it
   stands. The server-wide window is the retention_days setting; a channel may
   override it in either direction, and 0 on a channel keeps that channel
   forever even under a server window. DMs are never in scope — the server
   refuses a policy on one — so they are not listed. */
function retentionLabel(days){return days>0?days+' day'+(days===1?'':'s'):'Kept forever'}

async function renderRetention(){
  let policy,preview;
  try{policy=await api('GET','/retention');preview=await api('GET','/retention/preview')}
  catch(e){return'<div class="page-title">Message retention</div><p style="color:var(--text-danger)">'+esc(e.message)+'</p>'}
  /* /channels is MANAGE_CHANNELS while this page is MANAGE_SERVER, so the
     list comes from the retention route (id and name, no DMs). Still degrade
     to the channels the policy and the preview name if it fails. */
  let channels=null;
  try{channels=await api('GET','/retention/channels')}catch(e){}
  const serverDays=(policy&&policy.server_days)||0;
  state.retentionRevision=policy&&policy.revision;
  state.retentionPolicyChannels=(policy&&policy.channels)||[];
  const overrides={};state.retentionPolicyChannels.forEach(c=>{overrides[c.channel_id]=c.days});
  const windows={};let totalDue=0;
  (preview||[]).forEach(w=>{windows[w.channel_id]=w;totalDue+=w.would_delete||0});
  const rows=[];const seen={};
  (channels||[]).forEach(ch=>{
    const id=ch.id||ch.ID;const type=ch.type||ch.Type||'text';
    if(type==='dm')return;
    seen[id]=true;rows.push({id:id,name:ch.name||ch.Name||('#'+id)});
  });
  Object.keys(overrides).concat(Object.keys(windows)).forEach(k=>{
    const id=parseInt(k,10);
    if(seen[id])return;
    seen[id]=true;
    rows.push({id:id,name:(windows[id]&&windows[id].channel_name)||('#'+id)});
  });
  rows.sort((a,b)=>String(a.name).localeCompare(String(b.name)));

  const plural=(n,w)=>n.toLocaleString()+' '+w+(n===1?'':'s');
  const excepted=rows.filter(r=>Object.prototype.hasOwnProperty.call(overrides,r.id));
  const following=rows.length-excepted.length;
  const own=plural(excepted.length,'channel')+(excepted.length===1?' has its own rule':' have their own rules');
  const shown=channels?'Show all '+plural(rows.length,'channel'):'Show listed channels';
  const sweep=!preview||!preview.length||totalDue===0
    ?'Nothing will be deleted on the next sweep.'
    :'The next sweep permanently deletes <strong>'+totalDue.toLocaleString()+'</strong> '+(totalDue===1?'message':'messages')+' across '+plural(preview.length,'channel')+'. This cannot be undone.';
  const follow=!channels?(excepted.length?own+'; every other channel follows this.':'Every channel follows this.')
    :!rows.length?'':excepted.length?plural(following,'channel')+(following===1?' follows':' follow')+' this; '+own+'.':(rows.length===1?'The one channel follows this.':'All '+rows.length+' channels follow this.');

  let html='<div class="page-title">Message retention</div><div class="page-desc">How long messages are kept before they are deleted permanently. Pinned messages and direct messages are never deleted.</div>';

  /* The policy in words first; the number field waits behind Change…, with
     the preview-then-confirm flow unchanged. */
  html+='<section class="section-card" aria-labelledby="ret-policy-h"><div class="section-card-header"><h3 id="ret-policy-h">Server-wide policy</h3></div><div class="section-card-body">';
  html+='<div class="ret-policy">'+statusIcon('ok')+'<div class="ret-policy-text"><div class="ret-policy-big">'+(serverDays>0?'Messages are deleted after '+esc(retentionLabel(serverDays)):'Messages are kept forever')+'</div>'
    +(follow?'<div class="ret-policy-sub">'+follow+'</div>':'')+'</div>'
    +'<button class="btn btn-outline" id="retentionChangeBtn" aria-expanded="false" aria-controls="retentionEdit" data-action="toggleRetentionEdit">Change…</button></div>';
  html+='<div id="retentionEdit" class="ret-edit" hidden><div class="setting-row"><div class="setting-info"><label class="setting-name" for="retentionDays">Keep messages for (days)</label><div class="setting-desc">0 keeps everything forever, which is the default; otherwise between 1 and 3650 days. The next step shows what would be deleted before anything changes.</div></div>'
    +'<div class="setting-ctrl ret-edit-ctrl"><input class="form-input" id="retentionDays" type="number" min="0" max="3650" value="'+esc(serverDays)+'"><button class="btn btn-accent" data-action="openApplyRetention">Preview change</button></div></div>'
    +'<p class="ret-sweep">'+(totalDue>0?statusIcon('warning'):'')+'<span>'+sweep+'</span></p></div>';
  html+='</div></section>';

  /* Only channels with their own window are listed; the full list waits
     behind a disclosure. */
  html+='<section class="section-card" aria-labelledby="ret-exc-h"><div class="section-card-header"><h3 id="ret-exc-h">Channel exceptions</h3></div>';
  if(!excepted.length)html+='<div class="empty-line">'+I.channels+'<span>No channel has its own rule.'+(rows.length?' To keep a channel\'s messages for a different time, open '+shown+' below.':'')+'</span></div>';
  excepted.forEach(r=>{
    html+='<div class="ret-row" data-channel="'+esc(r.id)+'">'+I.channels+'<strong>'+esc(r.name)+'</strong><span class="muted">'+esc(retentionLabel(overrides[r.id]))+'</span>'
      +'<div class="act-group"><button class="btn btn-ghost" data-action="openChannelRetention" data-args="'+actArgs(r.id,r.name)+'">Edit</button><button class="btn btn-ghost" data-action="clearChannelRetention" data-args="'+actArgs(r.id)+'">Use server policy</button></div></div>';
  });
  if(rows.length){
    let all='';
    rows.forEach(r=>{
      const has=Object.prototype.hasOwnProperty.call(overrides,r.id);
      all+='<div class="ret-row" data-channel="'+esc(r.id)+'">'+I.channels+'<strong>'+esc(r.name)+'</strong>'
        +(has?'<span class="badge badge-yellow">channel</span>':'<span class="badge badge-muted">server</span>')
        +'<span class="muted">'+esc(retentionLabel(has?overrides[r.id]:serverDays))+'</span>'
        +'<button class="btn btn-ghost" data-action="openChannelRetention" data-args="'+actArgs(r.id,r.name)+'">'+(has?'Edit exception':'Set exception')+'</button></div>';
    });
    html+=disclosure(shown,all,false,'ret-all');
  }
  html+='</section>';
  return html;
}

/* Proposed previews are observations, never writes. Only the final explicit
   confirmation sends the signed proposal back through the existing routes. */
function readRetentionDays(id){
  const el=document.getElementById(id);
  const raw=el instanceof HTMLInputElement?el.value.trim():'';
  const days=Number(raw);
  if(!raw||!Number.isInteger(days)||days<0||days>3650){showToast('Window must be 0 (keep forever) or between 1 and 3650 days','error');return null}
  return days;
}

async function openApplyRetention(){
  const days=readRetentionDays('retentionDays');
  if(days===null)return;
  await previewRetentionChange({scope:'server',days:days});
}

function proposedRetentionLabel(change){
  if(change.scope==='server')return 'Server-wide window: '+retentionLabel(change.days);
  if(change.days===null)return 'Remove override for channel #'+change.channel_id+' and use the server policy (including removal of keep-forever protection).';
  return 'Channel #'+change.channel_id+': '+retentionLabel(change.days);
}

async function previewRetentionChange(change){
  openModal('<div class="modal-header"><h3>Preview retention change</h3></div><div class="modal-body" role="status">Calculating affected messages…</div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button></div>');
  const pending={change:change,revision:state.retentionRevision,preview:null};
  state.retentionProposal=pending;
  try{
    const preview=await api('POST','/retention/preview',{proposed:change,revision:pending.revision});
    if(state.retentionProposal!==pending)return;
    pending.preview=preview;
    let html='<div class="modal-header"><h3>Confirm retention change</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body">';
    html+='<p><strong>'+esc(proposedRetentionLabel(change))+'</strong></p>';
    html+='<p style="color:var(--text-warning);margin-top:12px">Under the proposed policy, <strong>'+Number(preview.would_delete).toLocaleString()+'</strong> messages are currently eligible for permanent deletion across '+Number(preview.affected_channels).toLocaleString()+' channels.</p>';
    html+='<p style="color:var(--text-danger);margin-top:8px">Deletion cannot be undone. The policy continues to apply on future maintenance sweeps.</p>';
    html+='<p style="margin-top:8px">Protected exclusions: '+Number(preview.protected_pinned).toLocaleString()+' pinned messages, '+Number(preview.protected_indefinite).toLocaleString()+' messages kept indefinitely, and '+Number(preview.protected_direct_messages).toLocaleString()+' direct messages. Counts are separate; pinned messages in indefinite channels are counted as indefinite.</p>';
    html+='<p style="color:var(--text-muted);margin-top:8px">Observed at '+esc(preview.observed_at)+'. Counts can change as messages arrive, age or are pinned. This preview expires after 15 minutes.</p>';
    html+='<table class="tbl" style="margin-top:12px"><thead><tr><th>Channel</th><th>Proposed window</th><th>Would delete</th><th>Protected</th></tr></thead><tbody>';
    (preview.channels||[]).forEach(ch=>{html+='<tr><td>'+esc(ch.channel_name)+'</td><td>'+esc(retentionLabel(ch.days))+' ('+esc(ch.source)+')</td><td>'+Number(ch.would_delete).toLocaleString()+'</td><td>'+Number(ch.protected_pinned+ch.protected_indefinite).toLocaleString()+'</td></tr>'});
    html+='</tbody></table></div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button id="applyRetentionPreview" class="btn btn-danger" data-action="applyRetention">Apply window</button></div>';
    setModalHTML(html);
  }catch(e){
    if(state.retentionProposal!==pending)return;
    state.retentionProposal=null;
    setModalHTML('<div class="modal-header"><h3>Preview unavailable</h3></div><div class="modal-body" role="alert">'+esc(e.message)+'</div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModalAndRefresh">Reload policy</button></div>');
  }
}

async function applyRetention(){
  const pending=state.retentionProposal;
  if(!pending||!pending.preview||pending.applying)return;
  if(pending.change.scope==='server'&&readRetentionDays('retentionDays')!==pending.change.days){
    state.retentionProposal=null;closeModal();showToast('The window changed. Preview it again before applying.','error');return;
  }
  pending.applying=true;
  const button=document.getElementById('applyRetentionPreview');if(button instanceof HTMLButtonElement)button.disabled=true;
  const change=pending.change;
  const headers={'X-Retention-Preview':pending.preview.token};
  try{
    if(change.scope==='server')await api('PATCH','/settings',{retention_days:String(change.days)},headers);
    else if(change.days===null)await api('DELETE','/channels/'+change.channel_id+'/retention',undefined,headers);
    else await api('PUT','/channels/'+change.channel_id+'/retention',{days:change.days},headers);
    if(state.retentionProposal!==pending)return;
    closeModal();showToast('Retention policy updated');renderContent();
  }catch(e){
    if(state.retentionProposal!==pending)return;
    state.retentionProposal=null;
    setModalHTML('<div class="modal-header"><h3>Retention change needs review</h3></div><div class="modal-body" role="alert">'+esc(e.message)+'</div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModalAndRefresh">Reload policy</button></div>');
  }
}

function openChannelRetention(id,name){
  const row=(state.retentionPolicyChannels||[]).find(c=>c.channel_id===id);
  const current=row?row.days:0;
  openModal('<div class="modal-header"><h3>Retention — #'+esc(name)+'</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div>'
    +'<div class="modal-body">'
    +'<p style="color:var(--text-muted);font-size:13px;margin-bottom:12px">An override replaces the server-wide window for this channel, in either direction. <strong style="color:var(--text-normal)">0 keeps this channel forever</strong>, even under a server window. <strong style="color:var(--text-danger)">Messages the window removes are deleted permanently.</strong></p>'
    +'<div class="form-group"><label class="form-label" for="chRetDays">Keep messages for (days)</label><input class="form-input" id="chRetDays" type="number" min="0" max="3650" value="'+esc(current)+'"></div>'
    +'</div>'
    +'<div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" data-action="saveChannelRetention" data-args="'+actArgs(id)+'">Preview override</button></div>');
}

async function saveChannelRetention(id){
  const days=readRetentionDays('chRetDays');
  if(days===null)return;
  await previewRetentionChange({scope:'channel',channel_id:id,days:days});
}

async function clearChannelRetention(id){
  await previewRetentionChange({scope:'channel',channel_id:id,days:null});
}

/* Change… reveals the server-wide field in place and moves focus to it. */
function toggleRetentionEdit(){
  const panel=document.getElementById('retentionEdit'),btn=document.getElementById('retentionChangeBtn');
  if(!panel||!btn)return;
  const open=panel.hidden;
  panel.hidden=!open;btn.setAttribute('aria-expanded',String(open));
  if(open){const input=document.getElementById('retentionDays');if(input)input.focus()}
}

/* ═══ Restart wait ═══ */
/* Restoring a backup and applying an update both end in a self-restart.
   Poll the unauthenticated setup-status route until the old process has
   gone and a new one answers, then reload. A restart quicker than one poll
   never shows the gap, so an answer after 20 s counts as back too. */
function waitForRestart(statusId,verify){
  const started=Date.now();let sawDown=false;
  const tick=async()=>{
    let up=false;
    try{up=(await fetch('/admin/api/setup/status',{cache:'no-store'})).ok}catch(e){}
    if(!up)sawDown=true;
    const elapsed=Date.now()-started;
    if(up&&(sawDown||elapsed>20000)){
      /* verify, when given, says why this restart should not simply reload
         (an update that did not take effect); it returns that message or ''. */
      const problem=verify?await verify():'';
      if(!problem){location.reload();return}
      lockModal(false);state.updateApplying=false;
      const el=document.getElementById(statusId);
      if(el)el.innerHTML=esc(problem)+' <button class="link-btn" data-action="reloadPage">Reload this page</button>.';
      return;
    }
    if(elapsed>120000){
      /* Nothing left to wait for: let the dialog close again. */
      lockModal(false);
      const el=document.getElementById(statusId);
      if(el)el.innerHTML='The server has not come back after two minutes. Check it on the host, then <button class="link-btn" data-action="reloadPage">reload this page</button>.';
      return;
    }
    setTimeout(tick,2000);
  };
  setTimeout(tick,2000);
}
function restartingHTML(title,lead){
  return'<div class="modal-header"><h3>'+esc(title)+'</h3></div><div class="modal-body"><p>'+esc(lead)+'</p><p class="restart-wait" id="restartWait" role="status"><span class="spinner" aria-hidden="true"></span>Waiting for the server to come back. This page reloads by itself; you may need to sign in again.</p></div>';
}

/* ═══ Backups ═══ */
const BACKUP_KEYS=['backup_schedule','backup_retention','backup_scope'];
async function renderBackups(){
  /* The owner sees everything. A MANAGE_BACKUPS holder sees the page cut down
     to what the server lets them do: create, list and download. A RESTORE_BACKUPS
     holder (WP 8.4d) sees the list, Restore, Delete and the full archive. The
     schedule is the owner's alone. */
  const owner=isOwner();
  const restorer=ownerOrHolds(PERM.RESTORE_BACKUPS);
  const keeper=owner||can(PERM.MANAGE_BACKUPS);
  const title=restorer?'Backups &amp; restore':'Backups';
  let backups;
  try{backups=await api('GET','/backups')}catch(e){return'<div class="page-title">'+title+'</div><p style="color:var(--text-danger)">'+esc(e.message)+'</p>'}
  /* The schedule is owner-only policy in the settings table (BPR-072); only the
     owner edits it here rather than on Settings, and nobody else reads it. */
  let policyErr='';
  if(owner){try{state._settings=await api('GET','/settings')}catch(e){policyErr=e.message}}
  const v=k=>(state._settings||{})[k]||'';
  const desc=restorer?'Copies of the server database. Restoring one replaces everything that happened after it was taken.'
    :'Copies of the server database. You can take a backup and download one; restoring and deleting backups stay with the owner, or members they give Restore Backups.';
  const createBtn=keeper?'<button class="btn btn-accent" data-action="createBackup"'+(state.backupRunning?' disabled':'')+'>'+(state.backupRunning?'<span class="spinner" aria-hidden="true"></span> Backing up…':I.download+' Create backup now')+'</button>':'';
  let html='<div class="page-head"><div><div class="page-title">'+title+'</div><div class="page-desc">'+desc+'</div></div>'
    +'<div class="btn-row">'+(restorer?'<button class="btn btn-ghost" data-action="downloadArchive"'+(state.archiveRunning?' disabled':'')+'>'+(state.archiveRunning?'<span class="spinner" aria-hidden="true"></span> Preparing…':I.download+' Download full archive')+'</button>':'')
    +createBtn+'</div></div>';
  if(restorer)html+='<p class="card-note">The full archive holds the database, uploads, the key files and <code>config.yaml</code> — everything a restore needs. A database backup alone does not. “Create backup now” takes the database only.</p>';
  const signals=await backupSignals();
  const scope=(owner&&!policyErr)?(v('backup_scope')||'unset'):'';
  html+=backupStatusLine(backups||[],(owner&&!policyErr)?(v('backup_schedule')||'off'):'',signals.find(g=>g.id==='backup')||null,scope);
  if(owner&&!policyErr&&scope==='unset'&&(v('backup_schedule')||'off')!=='off')html+='<div class="callout-warning" id="backupScopeHint"><strong>Automatic backups leave out uploads and key files.</strong> They copy the database only. Choose Everything to also keep a full archive that holds uploads, key files and settings.<div class="card-actions"><button class="btn btn-accent" data-action="chooseBackupEverything">Switch to Everything</button></div></div>';
  const diskSig=signals.find(g=>g.id==='backup_disk');
  if(owner&&diskSig&&diskSig.status==='warning')html+='<div class="callout-warning" id="backupDiskHint"><strong>Your backups may be on the same disk as your server.</strong> '+esc(diskSig.detail||'')+'. If that disk fails, the server and its backups are lost together. Move <code>backup.dir</code> to another disk. If this is a false alarm (for example a Docker volume or an Unraid share), you can say so. <a href="https://github.com/J3vb/OwnCord/blob/main/docs/hosting/backups.md#keep-them-off-the-servers-disk" target="_blank" rel="noopener noreferrer">Read more</a><div class="card-actions"><button class="btn btn-ghost" data-action="confirmBackupOtherDisk" data-args="'+actArgs(diskSig.value||'')+'">This is another disk</button></div></div>';
  if(owner){
    let sched;
    if(policyErr)sched='<p style="color:var(--text-danger)">'+esc(policyErr)+'</p>';
    else sched=settingsRow('backup_schedule','Automatic backups','A copy is taken on this schedule by the server\'s maintenance sweep','<select class="filter-select" id="s-backup_schedule" aria-describedby="s-backup_schedule-desc" data-change-action="markBackupPolicyChanged">'
        +[['off','Off'],['daily','Daily'],['weekly','Weekly']].map(([o,l])=>'<option value="'+o+'"'+(v('backup_schedule')===o?' selected':'')+'>'+l+'</option>').join('')+'</select>')
      +settingsRow('backup_scope','What to back up','Database only is the quick copy. Everything also keeps a full archive: the database, uploads, key files and settings. It uses more disk; the newest 3 are kept.','<select class="filter-select" id="s-backup_scope" aria-describedby="s-backup_scope-desc" data-change-action="markBackupPolicyChanged">'
        +(scope==='unset'?'<option value="" selected disabled>Choose…</option>':'')
        +[['database','Database only'],['everything','Everything (database, uploads, keys, settings)']].map(([o,l])=>'<option value="'+o+'"'+(scope===o?' selected':'')+'>'+l+'</option>').join('')+'</select>')
      +settingsRow('backup_retention','Keep backups for (days)','0 keeps every backup; otherwise 7 to 3650 days. Older backups are deleted.','<input class="form-input" id="s-backup_retention" type="number" min="0" max="3650" value="'+esc(v('backup_retention'))+'" aria-describedby="s-backup_retention-desc" data-input-action="markBackupPolicyChanged">')
      +'<div class="card-actions"><button class="btn btn-accent" id="saveBackupPolicyBtn" data-action="saveBackupPolicy" disabled>Save schedule</button></div>';
    html+=settingsCard('Schedule',sched);
  }
  html+='<section class="section-card" aria-labelledby="sc-history"><div class="section-card-header"><h3 id="sc-history">Backup history</h3></div><div class="section-card-body no-pad"><table class="tbl"><thead><tr><th>File</th><th>Size</th><th>Created</th><th style="text-align:right">Actions</th></tr></thead><tbody>';
  if(!backups||!backups.length)html+='<tr><td colspan="4" class="tbl-empty">No backups yet.'+(keeper?' Create one now'+(owner?', or turn on automatic backups above':''):'')+'.</td></tr>';
  else backups.forEach(b=>{
    const full=b.kind==='full';
    html+='<tr><td><code style="font-family:var(--font-mono);font-size:12px">'+esc(b.name)+'</code>'+(full?' <span class="badge badge-green">Full archive</span>':'')+'</td>';
    html+='<td>'+fmtBytes(b.size)+'</td><td>'+(b.date?esc(new Date(b.date).toLocaleString()):'')+'</td>';
    if(full){
      /* A full archive holds password hashes and key files, so it is the restorer's, and it is never restored from here. */
      html+='<td><div class="act-group" style="justify-content:flex-end">'+(restorer?'<button class="btn btn-ghost" aria-label="Download '+esc(b.name)+'" data-action="downloadStoredArchive" data-args="'+actArgs(b.name)+'">Download</button><button class="act-btn danger" title="Delete '+esc(b.name)+'" aria-label="Delete '+esc(b.name)+'" data-action="openDeleteBackupModal" data-args="'+actArgs(b.name)+'">'+I.trash+'</button>':'')+'</div></td></tr>';
      return;
    }
    html+='<td><div class="act-group" style="justify-content:flex-end">'+(keeper?'<button class="btn btn-ghost" aria-label="Download '+esc(b.name)+'" data-action="downloadBackup" data-args="'+actArgs(b.name)+'">Download</button>':'')
      +(restorer?'<button class="btn btn-ghost" data-action="openRestoreModal" data-args="'+actArgs(b.name,b.date||'')+'">Restore</button><button class="act-btn danger" title="Delete '+esc(b.name)+'" aria-label="Delete '+esc(b.name)+'" data-action="openDeleteBackupModal" data-args="'+actArgs(b.name)+'">'+I.trash+'</button>':'')+'</div></td></tr>';
  });
  html+='</tbody></table></div></section>';
  return html;
}

/* The answer first: when the last backup was taken and what happens next.
   The server's own backup health signal (GET /attention, View Diagnostics)
   sets the icon when it is readable, so this line and the dashboard agree. */
async function backupSignals(){
  if(!can(PERM.VIEW_DIAGNOSTICS))return[];
  try{const rep=await api('GET','/attention');return(rep&&rep.signals)||[]}catch(e){return[]}
}
function relTime(d){
  const mins=Math.round((Date.now()-d.getTime())/60000);
  if(mins<1)return'just now';
  if(mins<60)return mins+' min ago';
  const h=Math.round(mins/60);if(h<48)return h+' h ago';
  return Math.round(h/24)+' days ago';
}
function backupStatusLine(backups,schedule,signal,scope){
  /* Two kinds: the database copy and the full archive. The line follows the database copy, and with Everything
     it also says how old the archive is, so a stuck archive is not hidden behind a fresh database copy. */
  const dated=backups.filter(b=>b.date&&!isNaN(new Date(b.date).getTime())).sort((a,b)=>new Date(b.date).getTime()-new Date(a.date).getTime());
  const latest=dated.find(b=>b.kind!=='full');
  const latestFull=dated.find(b=>b.kind==='full');
  const auto={daily:'Automatic backups run daily',weekly:'Automatic backups run weekly',off:'Automatic backups are off'}[schedule]||'';
  if(signal&&schedule&&((signal.threshold||'').split(' ')[0]||'off')!==schedule)signal=null;
  if(latest&&signal&&(!signal.value||new Date(signal.observed_at).getTime()<new Date(latest.date).getTime()))signal=null;
  const alarm=!!signal&&(signal.status==='warning'||signal.status==='critical');
  let tone,title;
  if(latest){tone='ok';title='Last backup '+relTime(new Date(latest.date))}
  else if(schedule&&schedule!=='off'&&!alarm){tone='unknown';title='No backup yet; the first automatic one is still to come'}
  else{tone='warning';title='No backups yet'}
  if(alarm)tone=signal.status;
  const parts=[];
  const dbCount=backups.filter(b=>b.kind!=='full').length;
  if(latest)parts.push(dbCount+(dbCount===1?' backup kept':' backups kept'));
  if(latestFull)parts.push('Full archive '+relTime(new Date(latestFull.date)));
  else if(scope==='everything'&&schedule&&schedule!=='off')parts.push('No full archive yet');
  if(auto)parts.push(auto);
  if(alarm&&signal.detail)parts.push(signal.detail);
  return'<div class="status-line" id="backupStatus">'+statusIcon(tone)+'<div><div class="status-line-title">'+esc(title)+'<span class="sr-only"> ('+esc(attnWord(tone))+')</span></div>'+(parts.length?'<div class="status-line-sub">'+esc(parts.join(' · '))+'</div>':'')+'</div></div>';
}

/* While the scope is still unset the select shows no choice, and that blank is not a change to send. */
function backupPolicyDiff(){
  const body=settingsDiff(settingsFormValues(BACKUP_KEYS));
  if(!body.backup_scope)delete body.backup_scope;
  return body;
}
function markBackupPolicyChanged(){
  const b=document.getElementById('saveBackupPolicyBtn');
  if(b instanceof HTMLButtonElement)b.disabled=!Object.keys(backupPolicyDiff()).length;
}

async function chooseBackupEverything(){
  try{state._settings=await api('PATCH','/settings',{backup_scope:'everything'});showToast('Automatic backups now include everything');renderContent()}
  catch(e){showToast(e.message,'error')}
}

/* The server compares this folder with the data, database and uploads folders. It cannot see every setup, so the
   owner can say the folder is on another disk. The answer holds only while backup.dir is still this folder. */
async function confirmBackupOtherDisk(dir){
  try{state._settings=await api('PATCH','/settings',{backup_disk_ack:dir});showToast('Noted. This folder is treated as another disk');renderContent()}
  catch(e){showToast(e.message,'error')}
}

async function saveBackupPolicy(){
  const btn=document.getElementById('saveBackupPolicyBtn');
  if(btn instanceof HTMLButtonElement){if(btn.disabled)return;btn.disabled=true}
  const body=backupPolicyDiff();
  if(!Object.keys(body).length)return;
  try{state._settings=await api('PATCH','/settings',body);showToast('Backup schedule saved');renderContent()}
  catch(e){showToast(e.message,'error');if(btn instanceof HTMLButtonElement)btn.disabled=false}
}

/* The page is repainted afterwards only if the Backups page is still the one
   on screen: an admin who moved on to Settings or Config keeps what they
   typed there. */
async function createBackup(){
  if(state.backupRunning)return;
  state.backupRunning=true;renderContent();
  const done=()=>{state.backupRunning=false;if(state.section==='backups')renderContent()};
  try{await api('POST','/backup');showToast('Backup created')}catch(e){showToast(e.message,'error')}
  done();
}

/* The archive can be tens of gigabytes, so it is NOT fetched into a Blob
   (which would live in the page's memory). The panel asks for a short-lived
   single-use link with its normal Bearer auth, then opens that link as a
   plain navigation: the browser streams it straight to disk, and the link
   cannot be reused or reached without the token. */
async function downloadArchive(){
  if(state.archiveRunning)return;
  const token=state.token;state.archiveRunning=true;renderContent();
  try{
    const r=await api('POST','/archive/link',{});
    const a=document.createElement('a');a.href=r.path;a.download='owncord-archive.zip';document.body.appendChild(a);a.click();a.remove();
    showToast('Preparing the archive. The download starts when it is ready; this can take a few minutes for large servers.');
  }catch(e){
    /* The link endpoint answers only for the link itself (and refuses while
       another archive is being prepared). The build, and its free-space and
       configuration checks, run when the browser opens the link, so their
       failures surface as a failed download rather than a toast. */
    if(state.token===token)showToast(e.message,'error')
  }
  finally{if(state.token===token){state.archiveRunning=false;if(state.section==='backups')renderContent()}}
}

/* A stored full archive goes through the archive's own link (restore holders only), named by file. */
async function downloadStoredArchive(name){
  try{
    const r=await api('POST','/archive/link',{name});
    const a=document.createElement('a');a.href=r.path;a.download=name;document.body.appendChild(a);a.click();a.remove();
  }catch(e){showToast(e.message,'error')}
}

/* One backup, on the archive's pattern: a single-use link for that file,
   opened as a plain navigation so the browser streams it to disk. */
async function downloadBackup(name){
  try{
    const r=await api('POST','/backups/'+encodeURIComponent(name)+'/link',{});
    const a=document.createElement('a');a.href=r.path;a.download=name;document.body.appendChild(a);a.click();a.remove();
  }catch(e){showToast(e.message,'error')}
}

/* Restore overwrites the live database and restarts the server, so it asks
   for the backup's name typed out, like erasing an account does. */
function openRestoreModal(name,date){
  openModal('<div class="modal-header"><h3>Restore backup</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body">'
    +'<p>Replace the live database with <strong>'+esc(name)+'</strong>'+(date?', taken '+esc(new Date(date).toLocaleString()):'')+'.</p>'
    +'<ul class="modal-list"><li><strong style="color:var(--text-danger)">Everything since that backup is lost</strong>: messages, members, roles and settings.</li>'
    +'<li>A safety copy of the current database (<code>pre_restore_…</code>) is saved first and shows in this list. Restore it to undo this.</li>'
    +'<li>The server restarts by itself. Everyone, including you, is disconnected and may need to sign in again.</li>'
    +'<li>People who erased their account since stay erased.</li></ul>'
    +'<div class="form-group" style="margin-top:16px"><label class="form-label" for="restoreConfirm">Type <strong style="color:var(--text-normal);text-transform:none">'+esc(name)+'</strong> to confirm</label><input class="form-input" id="restoreConfirm" autocomplete="off" autocapitalize="off" spellcheck="false" data-input-action="checkRestoreConfirm" data-args="'+actArgs(name)+'"></div>'
    +'<p class="auth-error" id="restoreErr" role="alert"></p></div>'
    +'<div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" id="restoreConfirmBtn" data-action="confirmRestore" data-args="'+actArgs(name)+'" disabled>Restore and restart</button></div>');
}

function checkRestoreConfirm(name){
  const b=document.getElementById('restoreConfirmBtn');
  const box=document.getElementById('restoreConfirm');
  if(b instanceof HTMLButtonElement)b.disabled=(box instanceof HTMLInputElement?box.value:'').trim()!==name;
}

async function confirmRestore(name){
  const box=document.getElementById('restoreConfirm');
  if((box instanceof HTMLInputElement?box.value:'').trim()!==name)return;
  const b=document.getElementById('restoreConfirmBtn');if(b instanceof HTMLButtonElement)b.disabled=true;
  lockModal(true);
  try{
    await api('POST','/backups/'+encodeURIComponent(name)+'/restore');
    setModalHTML(restartingHTML('Restoring backup','The database was restored from '+name+' and the server is restarting.'));
    waitForRestart('restartWait');
  }catch(e){
    /* Some failures still restart the server (its database is already
       closed); the message says so, and then waiting is the right thing. */
    if(/restarting/i.test(e.message)){setModalHTML(restartingHTML('Restore failed',e.message));waitForRestart('restartWait');return}
    lockModal(false);
    const err=document.getElementById('restoreErr');if(err)err.textContent=e.message;
    if(b instanceof HTMLButtonElement)b.disabled=false;
  }
}

/* Deleting a backup is irreversible — confirm it like every other destructive
   action here. It also used to report success without looking at the response,
   so a failed delete said "Backup deleted" and left the file in place. */
function openDeleteBackupModal(name){
  openModal('<div class="modal-header"><h3>Delete backup</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body"><p style="color:var(--text-muted)">Permanently delete <strong style="color:var(--text-normal)">'+esc(name)+'</strong>? This cannot be undone.</p></div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" data-action="confirmDeleteBackup" data-args="'+actArgs(name)+'">Delete</button></div>');
}

async function confirmDeleteBackup(name){
  try{await api('DELETE','/backups/'+encodeURIComponent(name));closeModal();showToast('Backup deleted');renderContent()}catch(e){showToast(e.message,'error')}
}

/* ═══ Updates ═══ */
/* Only an https release page is linked; the URL comes from the release feed. */
function releaseNotesLink(info,text){
  const u=info&&info.release_url;
  return /^https:\/\//i.test(u||'')?'<a class="text-link" href="'+esc(u)+'" target="_blank" rel="noopener noreferrer">'+esc(text)+'<span class="sr-only"> (opens in a new tab)</span></a>':'';
}

async function renderUpdates(){
  // A failed check is not the same as "up to date" — saying so would be a lie
  // that hides a broken update path.
  let info,checkError='';
  try{info=await api('GET','/updates')}catch(e){checkError=e.message||'Update check failed'}
  state.updateInfo=info||null;
  /* One line answers "am I current?": the running version, then what the
     check found, with one primary action. */
  const cur=info?verLabel(info.current):'an unknown version';
  let tone,title,sub='';
  const devBuild=!!info&&info.apply_blocked==='development_build';
  if(checkError){tone='critical';title='Could not check for updates';sub=checkError}
  else if(devBuild){tone='unknown';title='Development build';sub='Running '+esc(cur)+'. Updates are not applied automatically.'+(info.latest?' The latest release is '+esc(verLabel(info.latest))+'.':'')}
  else if(info&&info.update_available){tone='warning';title=esc(verLabel(info.latest))+' is available';sub='You are running '+esc(cur)+'.'+(releaseNotesLink(info,'Release notes')?' '+releaseNotesLink(info,'Release notes'):'')}
  else{tone='ok';title='You are on the latest version';sub='Running '+esc(cur)+'.'}
  let html='<div class="page-title">Updates</div><div class="page-desc">Which version this server runs, and whether a newer one is out.</div>';
  html+='<div class="status-line" id="updateStatus">'+statusIcon(tone)+'<div><div class="status-line-title">'+(checkError?esc(title):title)+'</div><div class="status-line-sub">'+(checkError?esc(sub):sub)+'</div></div></div>';
  if(devBuild){
    /* A source build: the server refuses apply (409 DEVELOPMENT_BUILD), as
       swapping in the release binary is almost never what a developer wants. */
    html+='<p class="card-note">This server was built from source. To run a release, install it by hand: see Upgrade and Rollback in the deployment guide.</p>';
    html+='<div class="btn-row"><button class="btn btn-ghost" data-action="renderContent">'+I.refresh+' Check again</button></div>';
  }else if(info&&info.update_available&&info.can_apply===false){
    /* In-place apply is refused server-side, so say why instead of offering a
       button that can only fail. Containers: the binary is image content
       (503 CONTAINER_DEPLOYMENT). Read-only install folder: the service
       cannot write next to its program file (503 INSTALL_READ_ONLY). */
    if(info.apply_blocked==='install_read_only')html+='<p class="card-note">This server cannot replace its own program file (the install folder is read-only to the service). Install the new release by hand: see Upgrade and Rollback in the deployment guide.</p>';
    else html+='<p class="card-note">In-place update is unavailable in container deployments. Upgrade by pulling the new image and recreating the container.</p>';
    html+='<div class="btn-row"><button class="btn btn-ghost" data-action="renderContent">'+I.refresh+' Check again</button></div>';
  }else if(info&&info.update_available){
    html+='<div class="btn-row"><button class="btn btn-accent" data-action="applyUpdate"'+(state.updateApplying?' disabled':'')+'>'+(state.updateApplying?'<span class="spinner" aria-hidden="true"></span> Updating…':'Update now…')+'</button>';
    html+='<button class="btn btn-ghost" data-action="renderContent">'+I.refresh+' Check again</button></div>';
  }else{
    html+='<div class="btn-row"><button class="btn btn-ghost" data-action="renderContent">'+I.refresh+' Check for updates</button></div>';
  }
  return html;
}
/* A version as the top bar shows it: "v" only before a number, so a dev
   build reads "dev", not "vdev". */
function verLabel(v){const s=String(v||'').replace(/^v(?=\D)/,'');return/^\d/.test(s)?'v'+s:s}

/* OP-11: an update migrates the database forward only, so the dialog leads
   with a backup (on by default), the release notes, and the latest backup. */
async function applyUpdate(){
  const info=state.updateInfo||{};
  const notes=releaseNotesLink(info,'Read the release notes for '+(info.latest||'this version'));
  openModal('<div class="modal-header"><h3>Update to '+esc(info.latest||'the latest version')+'</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body">'
    +'<p>The server downloads and verifies the release, replaces its binary and restarts. Everyone connected is disconnected for a moment.</p>'
    +'<div class="callout-warning"><strong>Database migrations only run forward.</strong> Once the new version starts, older versions cannot open the database, so the only way back is restoring a backup taken before the update.</div>'
    +(notes?'<p style="margin-top:12px">'+notes+' before you update.</p>':'')
    +'<p class="setting-desc" id="updateLastBackup" style="margin-top:12px">Checking for recent backups…</p>'
    +'<label class="check-row"><input type="checkbox" id="updateBackupFirst" checked data-change-action="syncUpdateConfirm"> Back up the database first (recommended)</label>'
    +'<p class="auth-error" id="updateErr" role="alert"></p></div>'
    +'<div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" id="updateConfirmBtn" data-action="confirmApplyUpdate">Back up and update</button></div>');
  let text;
  try{
    const list=await api('GET','/backups');
    const latest=(list||[]).filter(b=>b.date).sort((a,b)=>new Date(b.date).getTime()-new Date(a.date).getTime())[0];
    text=latest?'Latest backup: '+new Date(latest.date).toLocaleString()+' ('+latest.name+').':'There are no backups yet.';
  }catch(e){text='The backup list could not be read.'}
  const el=document.getElementById('updateLastBackup');if(el)el.textContent=text;
}

function syncUpdateConfirm(){
  const b=document.getElementById('updateConfirmBtn');
  const backup=document.getElementById('updateBackupFirst');
  if(b)b.textContent=backup instanceof HTMLInputElement&&backup.checked?'Back up and update':'Update without a backup';
}

/* The server answers "applying" before the swap runs, so a swap that then
   fails leaves the old version running. An unchanged version is the
   tell; an unreadable answer is left to the reload. */
async function updateNotApplied(before){
  if(!before)return'';
  try{
    const now=await api('GET','/updates');
    if(now&&now.current===before)return'The update did not apply and the server is still on '+verLabel(before)+'. The Audit log says why.';
  }catch(e){/* not answering yet: reload and let the page sort it out */}
  return'';
}

async function confirmApplyUpdate(){
  const btn=document.getElementById('updateConfirmBtn');
  if(btn instanceof HTMLButtonElement){if(btn.disabled)return;btn.disabled=true}
  const err=document.getElementById('updateErr');if(err)err.textContent='';
  const fail=msg=>{if(err)err.textContent=msg;if(btn instanceof HTMLButtonElement)btn.disabled=false};
  const backup=document.getElementById('updateBackupFirst');
  if(backup instanceof HTMLInputElement&&backup.checked){
    if(btn)btn.textContent='Backing up…';
    try{await api('POST','/backup')}catch(e){syncUpdateConfirm();return fail('The backup failed, so nothing was updated: '+e.message)}
    if(!btn?.isConnected||!document.getElementById('modal').classList.contains('visible')){showToast('Update cancelled. The backup was kept.');return}
  }
  if(btn)btn.textContent='Updating…';
  state.updateApplying=true;
  lockModal(true);
  const before=(state.updateInfo||{}).current;
  try{
    await api('POST','/updates/apply');
    setModalHTML(restartingHTML('Updating to '+((state.updateInfo||{}).latest||'the latest version'),'The update was started and the server is restarting.'));
    waitForRestart('restartWait',()=>updateNotApplied(before));
  }catch(e){
    lockModal(false);
    state.updateApplying=false;syncUpdateConfirm();fail(e.message);
  }
}

Object.assign(ACTIONS,{showPendingMembers,applyRetention,toggleRetentionEdit,applyUpdate,checkRestoreConfirm,clearChannelRetention,confirmApplyUpdate,
  chooseBackupEverything,confirmBackupOtherDisk,downloadStoredArchive,confirmDeleteBackup,confirmRestore,createBackup,downloadArchive,downloadBackup,discardSettings,markBackupPolicyChanged,markSettingsChanged,videoCapChanged,roomMaxChanged,
  openApplyRetention,openChannelRetention,openDeleteBackupModal,openRestoreModal,saveBackupPolicy,saveChannelRetention,
  saveSettings,saveAfkChannel,syncUpdateConfirm,uploadServerIcon,removeServerIcon,startLockdown,stopLockdown,
  reloadPage(){location.reload()},
  toggleSetting(){toggleSwitch(this);markSettingsChanged()}});
