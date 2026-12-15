/* OwnCord admin panel: shared core. The panel is classic scripts with no build
   step, loaded in the order index.html lists them: this core (icons, state,
   the API helper, permissions, formatters, toasts, dialogs, auth overlays,
   navigation, the content router and the ACTIONS dispatcher), one file per
   page group, and boot.js last. Classic scripts share one global scope, so a
   page file calls these helpers directly and the router reaches each page's
   render function by name at call time. */

/* ═══ Icons ═══ */
const I={
  dashboard:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>',
  users:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  channels:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/></svg>',
  settings:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
  backup:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="12" x2="2" y2="12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
  updates:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="8 17 12 21 16 17"/><line x1="12" y1="12" x2="12" y2="21"/><path d="M20.88 18.09A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.29"/></svg>',
  star:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  audit:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  logout:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
  edit:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
  trash:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
  ban:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>',
  disconnect:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  check:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  plus:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  refresh:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>',
  download:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  voice:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
  megaphone:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  logs:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  lock:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  plugins:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3v6"/><path d="M18 3v6"/><path d="M4 9h16v4a8 8 0 0 1-16 0z"/><path d="M12 21v-4"/></svg>',
  upload:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
  arrowUp:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>',
  arrowDown:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>',
  key:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="M21 2l-9.6 9.6"/><path d="M15.5 7.5l3 3L22 7l-3-3"/></svg>',
  activity:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
  chevronDown:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>',
  smile:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>',
  /* Status icons (Lucide circle-check, triangle-alert, circle-x, circle-dashed),
     always drawn next to a word: statusIcon() below. */
  circleCheck:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>',
  triangleAlert:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  circleX:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>',
  circleDashed:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.1 2.18a10 10 0 0 1 3.8 0"/><path d="M13.9 21.82a10 10 0 0 1-3.8 0"/><path d="M17.61 3.72a10 10 0 0 1 2.69 2.7"/><path d="M2.18 13.9a10 10 0 0 1 0-3.8"/><path d="M20.28 17.61a10 10 0 0 1-2.7 2.69"/><path d="M21.82 10.1a10 10 0 0 1 0 3.8"/><path d="M3.72 6.39a10 10 0 0 1 2.7-2.69"/><path d="M6.39 20.28a10 10 0 0 1-2.69-2.7"/></svg>',
  disk:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="12" x2="2" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" y1="16" x2="6.01" y2="16"/><line x1="10" y1="16" x2="10.01" y2="16"/></svg>',
  chevronRight:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
};

/* ═══ State ═══ */
const PAGE_SIZE=50;
const state={section:'dashboard',token:localStorage.getItem('admin_token')||'',
  me:null,partialToken:'',
  usersPage:1,auditPage:1,auditSearch:'',auditActionFilter:'all',auditShowSignins:false,auditCache:[],settingsChanged:false,_settingsSchema:null,configChanged:false,backupRunning:false,archiveRunning:false,updateApplying:false,
  modalDirty:false,
  supportPreview:null,supportBusy:false,badges:{pending:0,warnings:0,update:false},
  cachedStats:null,cachedUpdate:null,channelCache:{},roleList:[],pluginRuntime:'unknown',pluginBusy:false,
  logEntries:[],logLevels:{DEBUG:true,INFO:true,WARN:true,ERROR:true},
  logLevel:'',logLevelBase:'',logLevelUntil:0,logLevelTimer:null,
  logSearch:'',logAutoScroll:true,logPaused:false,logEventSource:null,logReconnectTimer:null,logConnectSeq:0,logMaxLines:10000,
  logCounts:{DEBUG:0,INFO:0,WARN:0,ERROR:0},logPending:[],logRepaint:false,logPaintFrame:0,logUnseen:0,logAtBottom:true,
  logMode:'live',logHistorySeq:0,logHistory:{range:'24h',from:'',to:'',q:'',params:'',cursors:[''],entries:[],next:'',partial:false,enabled:true}};

/* ═══ API ═══ */
/* A 401 means the admin session is gone. Handle it here rather than letting
   every call site toast "invalid or expired session" forever while the panel
   stays on screen with no way back to the login form. */
function handleSessionExpired(){
  state.logConnectSeq++;
  if(state.logEventSource){state.logEventSource.close();state.logEventSource=null}
  if(state.logReconnectTimer){clearTimeout(state.logReconnectTimer);state.logReconnectTimer=null}clearLogLevelTimer();
  state.supportPreview=null;state.supportBusy=false;state.token='';state.me=null;localStorage.removeItem('admin_token');
  forceCloseModal();
  resetShell();
  const err=document.getElementById('loginErr');if(err)err.textContent='Your session expired — sign in again.';
  showOverlay('loginOverlay');
}

/* A request is one in flight at a time per key: a second click on the same
   control while the first is pending does nothing, so a double click cannot
   mint two tokens or report a spurious failure over a success. */
const onceInFlight=new Set();
async function once(key,fn){
  if(onceInFlight.has(key))return;
  onceInFlight.add(key);
  try{return await fn()}finally{onceInFlight.delete(key)}
}

/* The words for a reply that is not the panel's own JSON: a reverse proxy's
   502, 504 or 413 page, which would otherwise surface as a parse error. */
function httpFailureText(status){
  if(status===502||status===503||status===504)return'The server did not answer in time ('+status+'). It may still be working, so check before trying again.';
  if(status===413)return'The request was too large for the server or a proxy in front of it (413).';
  return'The server sent a reply the panel could not read ('+status+').';
}

async function api(method,path,body,headers){return(await apiRes(method,path,body,headers)).data}
async function apiRes(method,path,body,headers){
  const opts={method,headers:{'Authorization':'Bearer '+state.token,'Content-Type':'application/json',...headers}};
  if(body!==undefined)opts.body=JSON.stringify(body);
  const res=await fetch('/admin/api'+path,opts);
  if(res.status===401){handleSessionExpired();throw new Error('Your session expired — sign in again.')}
  if(res.status===204)return{data:null,res};
  let data;
  try{data=await res.json()}catch(e){
    throw Object.assign(new Error(httpFailureText(res.status)),{status:res.status});
  }
  if(!res.ok){
    /* status and code ride on the Error so a caller can tell a conflict from a
       failure without parsing the message. */
    throw Object.assign(new Error(data.message||res.statusText),{status:res.status,code:data.error});
  }
  if(method==='GET')noteBadgeSource(path,data);
  return{data,res};
}

/* ═══ Permissions ═══ */
/* The panel perimeter admits any role holding one moderation bit, so what a
   principal may actually do varies. GET /admin/api/me reports the caller's
   role mask; tabs and row actions hide what it cannot use. Hiding is an
   affordance only — every route re-checks the bit server-side. */
const PERM={MANAGE_CHANNELS:0x20000,KICK_MEMBERS:0x40000,BAN_MEMBERS:0x80000,
  MUTE_MEMBERS:0x100000,MOVE_MEMBERS:0x2000,MANAGE_BACKUPS:0x4000,MANAGE_NICKNAMES:0x800000,MANAGE_ROLES:0x1000000,MANAGE_SERVER:0x2000000,
  MANAGE_INVITES:0x4000000,VIEW_AUDIT_LOG:0x8000000,ADMINISTRATOR:0x40000000,
  MANAGE_CONFIG:0x4,MANAGE_UPDATES:0x8,MANAGE_TOKENS:0x10,ISSUE_RECOVERY:0x80,VIEW_DIAGNOSTICS:0x100,RESTORE_BACKUPS:0x8000,ERASE_ACCOUNTS:0x10000000};
function can(bit){
  const p=(state.me&&state.me.permissions)||0;
  if((p&PERM.ADMINISTRATOR)!==0)return true;
  return (p&bit)===bit;
}
/* The owner is recognised by role position, not by a bit, so the mask alone
   cannot answer this. */
function isOwner(){return !!(state.me&&state.me.is_owner)}
/* The owner-type bits (WP 8.4d) that were owner-only before they were bits:
   restore, config, updates, tokens, recovery. The server judges them as owner
   OR the bit held explicitly, and ADMINISTRATOR does not stand in for the bit,
   so this must not go through can(). View Diagnostics and Erase Accounts keep
   the Administrator bypass and use can(). */
function holds(bit){const p=(state.me&&state.me.permissions)||0;return (p&bit)===bit}
function ownerOrHolds(bit){return isOwner()||holds(bit)}

/* ═══ Utilities ═══ */
function esc(s){if(s===null||s===undefined)return'';return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
function fmtBytes(b){if(b<1024)return b+' B';if(b<1048576)return(b/1024).toFixed(1)+' KB';if(b<1073741824)return(b/1048576).toFixed(1)+' MB';return(b/1073741824).toFixed(2)+' GB'}
/* SQLite's datetime('now') writes "YYYY-MM-DD HH:MM:SS" — UTC with no zone
   marker — and new Date() reads that non-ISO form as LOCAL time, shifting the
   rendered clock by the viewer's offset. Add the marker the string is missing;
   a value that already carries one (or an offset) is passed through unchanged,
   so this is a no-op on the columns the server formats itself. */
function utcDate(s){const v=String(s);return new Date(/[Zz]|[+-]\d\d:?\d\d$/.test(v)?v:v.replace(' ','T')+'Z')}
/* U9/AO-7: the panel's one timestamp formatter, for SQLite naive-UTC strings
   and ISO instants alike. The UTC instant stays available as a tooltip; the
   visible text is the viewer's local time. fmt, when given, is an
   Intl.DateTimeFormat (the log viewer asks for the time alone). */
function fmtLocal(s,fmt){if(!s)return'';const d=utcDate(s);if(isNaN(d.getTime()))return esc(String(s));return'<span title="'+esc(d.toISOString())+'">'+esc(fmt?fmt.format(d):d.toLocaleString())+'</span>'}
function actionBadge(a){if(!a)return'badge-muted';if(a.includes('ban')||a.includes('kick')||a.includes('delete'))return'badge-red';if(a.includes('create'))return'badge-green';if(a.includes('update'))return'badge-yellow';return'badge-accent'}
/* Audit actions in plain words: the verb phrase that follows the actor's
   name. A phrase that acts on the entry's target ends in {t}, which
   auditTarget always fills; any other phrase names its own object, and a
   numbered target only adds its number. The raw code stays in
   each row's tooltip, in the action filter's values and in Copy page and
   Export CSV; an action missing here reads as its code with spaces. */
const ACTION_LABEL={
  user_login:'signed in',user_logout:'signed out',ws_connect:'connected',login_blocked_banned:'tried to sign in while banned',
  user_register:'joined the server',profile_update:'updated their profile',password_change:'changed their password',
  identity_key_update:'changed their encryption key',totp_enabled:'turned on two-factor sign-in',totp_disabled:'turned off two-factor sign-in',
  totp_verified:'confirmed two-factor sign-in',recovery_codes_regenerated:'made new recovery codes',recovery_kit_issued:'created a recovery kit',
  recovery_kit_locked:'locked a recovery kit',recovery_kit_used:'recovered their account with a recovery kit',
  recovery_assist_issued:'issued account recovery for {t}',recovery_assist_used:'recovered their account with help from an owner',
  owner_recovery_issued:'issued their own account recovery from the server command line',owner_recovery_used:'recovered their account with a credential from the server command line',
  account_deleted:'deleted an account',account_erasure_replayed:'replayed an account erasure',
  session_revoke:'signed out a session',session_revoke_all:'signed out all their sessions',force_logout:'signed out {t}',
  user_ban:'banned {t}',user_ban_purge:'deleted recent messages of {t}',user_unban:'unbanned {t}',user_kick:'kicked {t}',user_timeout:'timed out {t}',user_untimeout:'ended the timeout of {t}',user_warn:'warned {t}',nickname_change:'changed the nickname of {t}',
  user_warning_acknowledged:'withdrew the warning of {t}',mod_action:'took a moderation action on {t}',
  voice_mod_mute:'changed the server mute of {t}',voice_mod_deafen:'changed the server deafen of {t}',voice_mod_move:'moved {t}',voice_mod_kick:'disconnected {t}',
  message_delete:'deleted a message',message_purge:'purged messages in {t}',message_pin:'pinned a message',
  appeal_submit:'appealed a moderation action',appeal_withdraw:'withdrew an appeal',appeal_assign:'took an appeal',appeal_decide:'decided an appeal',
  registration_approve:'approved the registration of {t}',registration_deny:'denied the registration of {t}',invite_create:'created an invite',invite_revoke:'revoked an invite',
  channel_create:'created {t}',channel_update:'edited {t}',channel_delete:'deleted {t}',channel_perms_update:'changed role access to {t}',channel_perms_clear:'reset role access to {t}',
  channel_user_perms_update:'changed member access to {t}',channel_user_perms_clear:'reset member access to {t}',category_perms_update:'changed role access on {t}',category_perms_clear:'reset role access on {t}',category_user_perms_update:'changed member access on {t}',category_user_perms_clear:'reset member access on {t}',channel_perms_sync:'synced category access into {t}',channel_retention_change:'changed message retention for {t}',
  role_create:'created {t}',role_update:'edited {t}',role_delete:'deleted {t}',role_reorder:'reordered the roles',role_change:'changed the role of {t}',role_add:'added a role to {t}',role_remove:'removed a role from {t}',
  permission_explain:'checked the permissions of {t}',permission_preview:'previewed permissions for {t}',emoji_create:'added an emoji',emoji_delete:'removed an emoji',sticker_create:'added a sticker',sticker_update:'renamed a sticker',sticker_delete:'removed a sticker',webhook_create:'created a webhook',webhook_update:'edited a webhook',webhook_rotate:'rotated the token of a webhook',webhook_delete:'deleted a webhook',
  setting_change:'changed a server setting',settings_change:'changed the server settings',registration_mode_change:'changed who can join',
  retention_policy_change:'changed the message retention policy',config_write:'wrote config.yaml',server_setup:'set up the server',
  config_override_change:'changed a server configuration override',server_restart_requested:'requested a server restart',voice_server_restart_requested:'restarted the voice server',
  backup_create:'took a backup',backup_delete:'deleted a backup',backup_restore:'restored a backup',backup_restore_applied:'finished restoring a backup',backup_restore_rolled_back:'could not restore a backup (previous data kept)',backup_restore_refused:'could not restore a backup (previous data kept)',backup_archive:'downloaded the full archive',backup_link:'asked for a backup download link',archive_link:'asked for a full archive download link',backup_download:'downloaded a backup',discord_import_start:'started importing a Discord channel into {t}',discord_import_publish:'finished importing a Discord channel into {t}',discord_import_cancel:'cancelled a Discord import',
  log_level_debug_on:'turned on debug logging for 15 minutes',log_level_reverted:'turned debug logging off',
  update_apply:'applied a server update',update_applied:'finished a server update',update_failed:'failed to apply a server update',
  api_token_create:'created an API token',api_token_revoke:'revoked an API token',support_bundle_create:'created a support bundle',
  plugin_install:'installed a plugin',plugin_uninstall:'uninstalled a plugin',
  upload_delete:'deleted a file uploaded by {t}',upload_limit_change:'changed the upload limit of {t}',storage_cleanup:'removed leftover files from storage',
};
/* What an entry acted on, in words, never empty and never a bare row id: an
   erased account keeps only its token, a named target reads by the name the
   server lists with it (or a channel the Channels page has loaded), and
   anything else reads as its kind, since the Details column names it. */
const AUDIT_NAMED={user:n=>n,role:n=>'role '+n,channel:n=>'#'+n,category:n=>'category '+n};
function auditTarget(e){
  const t=e.target_type||'',id=e.target_id;
  if(t==='user'){if(id&&id===e.actor_id)return'themselves';if(!id)return e.subject_token?'an erased account':'a member'}
  const ch=t==='channel'&&state.channelCache[id];
  const name=ch&&ch.name?ch.name:e.target_name;
  if(name&&AUDIT_NAMED[t])return AUDIT_NAMED[t](name);
  if(!t)return'something';
  if(t==='server')return'the server';
  if(t==='user')return'a member';
  const noun=t.replace(/_/g,' ');
  return(/^[aeiou]/.test(noun)?'an ':'a ')+noun;
}
/* One entry as a sentence: actor, action, target. HTML-escaped. */
function auditSentence(e){
  const actor=e.actor_name||(e.actor_token?'An erased account':e.actor_id?'user #'+e.actor_id:'The server');
  const numbered=!!e.target_id&&!(e.target_type==='user'&&e.target_id===e.actor_id);
  const label=ACTION_LABEL[e.action]||String(e.action||'').replace(/_/g,' ')+(numbered?' {t}':'');
  const takesTarget=label.endsWith(' {t}');
  const obj=takesTarget?auditTarget(e):'';
  return'<strong>'+esc(actor)+'</strong> <span class="audit-verb">'+esc(takesTarget?label.slice(0,-4):label)+'</span>'+(obj?' <strong>'+esc(obj)+'</strong>':'');
}
/* Sign-in and connection rows, hidden by default behind the audit log's
   Sign-ins filter. */
const SIGNIN_ACTIONS=['user_login','ws_connect'];
/* A status is never colour alone: the icon is aria-hidden and sits next to a
   word, visible or .sr-only. Unknown keeps its own grey icon and is never
   drawn as healthy. */
const STATUS_ICON={ok:['st-ok','circleCheck'],warning:['st-warn','triangleAlert'],critical:['st-crit','circleX'],unknown:['st-pending','circleDashed']};
function statusIcon(s){const v=STATUS_ICON[s]||STATUS_ICON.unknown;return'<span class="st-ic '+v[0]+'" aria-hidden="true">'+I[v[1]]+'</span>'}
/* An empty page section: what the thing is, and the one action that starts it. */
function emptyState(icon,title,body,action){return'<section class="section-card empty-state"><div class="empty-state-icon" aria-hidden="true">'+icon+'</div><h3>'+esc(title)+'</h3><p>'+esc(body)+'</p>'+(action||'')+'</section>'}
/* Roles are createable now, so the four seeded ids are a fallback, not the set.
   Anything role-shaped prefers the live list (state.roleList, filled by the
   Roles section and by openEditUser) and only then the seeded map — otherwise a
   custom role renders as "Member" in its own colour. */
function roleFromCache(rid){return (state.roleList||[]).find(r=>r.id===rid)||null}
/* Nothing clears users.banned when a temporary ban lapses — expiry is decided
   lazily, by auth.IsEffectivelyBanned and by db.notBannedClause's
   `replace(ban_expires,' ','T') <= strftime(...)` arm. So a row keeps
   banned=1 with a past ban_expires for life while the account is fully active
   everywhere else, and this panel was the one surface still calling it
   banned. Apply the same rule here: banned, and either no expiry or an expiry
   still in the future. The replace() matches notBannedClause's normalisation
   of SQLite's space-separated form. */
function effectiveBan(u){
  if(!(u.Banned||u.banned))return false;
  const exp=u.ban_expires||u.BanExpires;
  if(!exp)return true;
  const t=utcDate(String(exp).replace(' ','T')).getTime();
  return isNaN(t)||t>Date.now();
}
function roleColor(rid){
  const r=roleFromCache(rid);
  if(r&&r.color)return r.color;
  return{1:'var(--role-owner)',2:'var(--role-admin)',3:'var(--role-mod)'}[rid]||'var(--role-member)';
}
/* Role colours are server-set, so an admin can pick a value that is
   unreadable as text. The client clamps every role colour through
   readableRoleColor() (B9 Q13); this is the same rule over the same four
   --bg-* surfaces: keep the colour only at 4.5:1 or better, otherwise fall
   back to --text-normal. Seeded var() tokens and the surfaces are read from
   the :root tokens, because a CSS var cannot be parsed as a colour here. */
function aoCssVar(value){
  const m=/^var\((--[\w-]+)\)$/.exec(String(value||'').trim());
  return m?getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim():value;
}
function aoParseColor(value){
  let v=(value||'').trim().replace(/^#/,'');
  if(/^[0-9a-f]{3}$/i.test(v))v=v.replace(/./g,'$&$&');
  if(!/^([0-9a-f]{6})$/i.test(v))return null;
  return [0,2,4].map(i=>parseInt(v.slice(i,i+2),16));
}
function aoLum(c){const s=c/255;return s<=0.03928?s/12.92:Math.pow((s+0.055)/1.055,2.4)}
function aoContrast(a,b){const l=x=>0.2126*aoLum(x[0])+0.7152*aoLum(x[1])+0.0722*aoLum(x[2]);const x=l(a),y=l(b);return(Math.max(x,y)+0.05)/(Math.min(x,y)+0.05)}
const aoRoleTextCache={};
function readableRoleColor(color){
  const raw=aoCssVar(color);
  if(aoRoleTextCache[raw]!==undefined)return aoRoleTextCache[raw];
  const rgb=aoParseColor(raw);
  const surfaces=['--bg-primary','--bg-secondary','--bg-tertiary','--bg-input'].map(n=>aoParseColor(aoCssVar('var('+n+')')));
  const out=(rgb&&surfaces.every(s=>s&&aoContrast(rgb,s)>=4.5))?raw:'var(--text-normal)';
  aoRoleTextCache[raw]=out;
  return out;
}
/* name is the server-supplied role_name where the caller has one (the users
   list ships it); it wins over any cache because it is always current. */
function roleName(rid,name){
  if(name)return name;
  const r=roleFromCache(rid);
  if(r)return r.name;
  return{1:'Owner',2:'Admin',3:'Moderator',4:'Member'}[rid]||'Member';
}

const TOAST_WARNING_MS=8000;
function showToast(msg,type='success'){
  const t=document.getElementById('toast');
  t.className='toast visible '+type;
  /* Errors persist until dismissed (U7): a message that vanishes after three
     seconds cannot be re-read or acted on. Success/info auto-dismiss. A
     warning is a best-effort step that did not happen (a refused clipboard
     copy): long enough to read, closable, and never left on screen. */
  t.innerHTML=(type==='error'?I.ban:type==='warning'?I.triangleAlert:I.check)+'<span>'+esc(msg)+'</span>'
    +(type==='error'||type==='warning'?'<button class="toast-close" aria-label="Dismiss notification" data-action="dismissToast">&times;</button>':'');
  clearTimeout(toastTimer);
  if(type!=='error')toastTimer=setTimeout(()=>t.classList.remove('visible'),type==='warning'?TOAST_WARNING_MS:3000);
}
function dismissToast(){clearTimeout(toastTimer);document.getElementById('toast').classList.remove('visible')}

/* U6: every .toggle is a role=switch button; this keeps its visual class and
   its aria-checked state in step in one place. A toggle inside a dialog is an
   edit like any field, so flipping one marks the dialog dirty (UX-10). */
function toggleSwitch(el){el.classList.toggle('on');el.setAttribute('aria-checked',el.classList.contains('on')?'true':'false');if(el.closest&&el.closest('#modalInner'))markModalDirty()}

/* U5: the reused dialog moves focus in, traps Tab, and restores it on close.
   One modal exists at a time, so a module-level opener is enough. */
let modalOpener=null;
/* Bumped by every openModal and closeModal so a stale deferred focus is dropped. */
let modalSeq=0;
/* Pending toast auto-hide timer. */
let toastTimer=0;
const MODAL_FOCUSABLE='a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';
/* Writes dialog content and gives the reused wrapper its accessible name from
   the first heading, so role=dialog is never unnamed (U5). */
function setModalHTML(html){
  const o=document.getElementById('modal');
  const inner=document.getElementById('modalInner');
  inner.innerHTML=html;
  inner.querySelectorAll('h1,h2,h3').forEach((h,i)=>{h.id=h.id||('modalTitle'+(i||''))});
  const head=inner.querySelector('h1,h2,h3');
  if(head)o.setAttribute('aria-labelledby',head.id);else o.removeAttribute('aria-labelledby');
  /* Reset scroll so a second long dialog does not open past its header. */
  inner.scrollTop=0;
  if(o.classList.contains('visible')&&!o.contains(document.activeElement))focusModalStart(inner);
}
function focusModalStart(inner){
  const first=inner.querySelector(MODAL_FOCUSABLE);
  if(first instanceof HTMLElement)first.focus();
  else{inner.setAttribute('tabindex','-1');inner.focus()}
}
/* A dialog whose work cannot be abandoned — an update or restore already sent,
   and the restart wait after it — holds this lock: Escape, the scrim and its
   close buttons leave it open until the work settles (CLI-02). A new dialog
   starts unlocked. */
let modalLocked=false;
function lockModal(on){
  modalLocked=on;
  const inner=document.getElementById('modalInner');
  inner.setAttribute('aria-busy',String(on));
  inner.querySelectorAll('[data-action="closeModal"],[data-action="closeModalAndRefresh"]').forEach(b=>{if(b instanceof HTMLButtonElement)b.disabled=on});
}
function openModal(html){
  lockModal(false);
  state.retentionProposal=null;
  /* A fresh dialog starts clean; the previous one's edits are gone with its
     markup. */
  state.modalDirty=false;
  const o=document.getElementById('modal');
  const inner=document.getElementById('modalInner');
  if(!o.classList.contains('visible'))modalOpener=document.activeElement;
  setModalHTML(html);
  o.classList.add('visible');o.setAttribute('aria-hidden','false');
  /* A later openModal replaces the content; an earlier one's deferred focus
     must not steal it. */
  const seq=++modalSeq;
  setTimeout(()=>{
    if(seq!==modalSeq)return;
    focusModalStart(inner);
  },0);
}
/* UX-10: a dialog that holds edits must not vanish silently. Edits inside the
   dialog body set state.modalDirty, and the operator's own dismissals — a
   Cancel or × button, the scrim, or Escape — go through dismissModal(), which
   asks before discarding. closeModal() stays the internal close, for callers
   that have finished their work. The two channel-access drawer paths that
   drop edits outside dismissModal() go through confirmDiscardModal() first:
   Clear override would close the drawer over pending Access-tab edits, and
   switching the permission target repaints the matrix over edits made for the
   previous target. */
function markModalDirty(){state.modalDirty=true}
/* The one dialog discard confirm, so every path that would drop a dirty
   dialog's edits asks the same question. */
function confirmDiscardModal(){
  return !state.modalDirty||confirm('Discard your unsaved changes?');
}
/* A dialog that changed what the page behind it shows marks itself stale, so
   every way of closing it refreshes that page, not only its Close button. */
let modalStale=false;
function markModalStale(){modalStale=true}
function dismissModal(refresh){
  if(modalLocked)return false;
  if(!confirmDiscardModal())return false;
  const stale=modalStale||refresh===true;
  closeModal();
  if(stale)renderContent();
  return true;
}
/* A session that ends while a dialog is open closes it whatever it holds, so
   the sign-in form is not left underneath. */
function forceCloseModal(){modalLocked=false;closeModal()}
function closeModal(){
  if(modalLocked)return;
  state.modalDirty=false;modalStale=false;
  state.retentionProposal=null;
  const o=document.getElementById('modal');
  o.classList.remove('visible');o.setAttribute('aria-hidden','true');
  modalSeq++;
  if(modalOpener instanceof HTMLElement)modalOpener.focus();
  modalOpener=null;
}
/* Only real form fields count as edits. Two kinds of control are transient,
   not unsaved work, so Cancel on them must not ask to discard:
   the typed-name confirmation inputs (delete channel/role, restore, erase),
   and the update dialog's back-up-first checkbox, a decision about the action
   being cancelled rather than a value to save. The selects that only change
   which panel or target is shown are navigation, not edits. */
const MODAL_TRANSIENT_INPUTS=new Set(['typedConfirm','restoreConfirm','eraseConfirm','updateBackupFirst']);
const MODAL_NAV_SELECTS=new Set(['permTarget','explainUser','explainAction']);
function modalEditMarksDirty(el){
  return document.getElementById('modal').classList.contains('visible')&&el instanceof HTMLElement&&!MODAL_TRANSIENT_INPUTS.has(el.id)&&!MODAL_NAV_SELECTS.has(el.id);
}
document.getElementById('modal').addEventListener('input',e=>{if(modalEditMarksDirty(e.target))markModalDirty()});
document.getElementById('modal').addEventListener('change',e=>{if(modalEditMarksDirty(e.target))markModalDirty()});
/* Reload or close with unsaved work anywhere — a dialog edit or the Settings
   form — asks the browser to confirm first. beforeunload is the only event
   that can, and the browser owns the prompt text. */
window.addEventListener('beforeunload',e=>{
  if(state.settingsChanged||state.configChanged||state.modalDirty){e.preventDefault();e.returnValue=''}
});
/* Keep Tab inside the dialog while it is open. */
document.getElementById('modal').addEventListener('keydown',e=>{
  if(e.key!=='Tab')return;
  const inner=document.getElementById('modalInner');
  const focusables=Array.from(inner.querySelectorAll(MODAL_FOCUSABLE));
  if(!focusables.length)return;
  const first=focusables[0],last=focusables[focusables.length-1];
  if(e.shiftKey&&document.activeElement===first){e.preventDefault();if(last instanceof HTMLElement)last.focus()}
  else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();if(first instanceof HTMLElement)first.focus()}
});

/* ═══ Letter avatars ═══ */
/* A member's letter avatar colour, the same one the app gives them: this
   mirrors pickAvatarColor in Client/src/features/profiles/avatar.ts (palette
   and hash), and Client/tests/contract/server-admin-static-avatar.test.ts
   fails if the two drift. Every colour keeps white initials at 4.5:1. */
const AVATAR_COLORS=['#5865f2','#2e6db4','#00796b','#2f7d32','#8a6d00','#a35200','#c62828','#ad1457','#7b3fb3','#5c6b7a'];
function avatarColor(name){
  let h=0x811c9dc5;
  for(let i=0;i<name.length;i++){h^=name.charCodeAt(i);h=Math.imul(h,0x01000193)}
  h^=h>>>16;h=Math.imul(h,0x85ebca6b);h^=h>>>13;h=Math.imul(h,0xc2b2ae35);h^=h>>>16;
  return AVATAR_COLORS[(h>>>0)%AVATAR_COLORS.length];
}
/** The letter avatar span for a username; the name beside it is the label. */
function avatarHtml(name){
  return '<span class="avatar" aria-hidden="true" style="background:'+avatarColor(name)+'">'+esc((name.charAt(0)||'?').toUpperCase())+'</span>';
}

/* ═══ Auth ═══ */
function hideAll(){['setupOverlay','setupSuccessOverlay','loginOverlay'].forEach(id=>document.getElementById(id).classList.remove('visible'));document.getElementById('adminShell').classList.add('hidden')}
function showOverlay(id){hideAll();if(id==='loginOverlay')resetLoginSteps();document.getElementById(id).classList.add('visible')}
/* Back to the username/password step, dropping any outstanding 2FA
   challenge. Deliberately leaves #loginErr alone: handleSessionExpired writes
   its message before calling showOverlay. */
function resetLoginSteps(){
  state.partialToken='';
  const t=document.getElementById('loginTotp');if(t instanceof HTMLInputElement)t.value='';
  const s1=document.getElementById('loginStep1');if(s1)s1.classList.remove('hidden');
  const s2=document.getElementById('loginTotpStep');if(s2)s2.classList.add('hidden');
}
function showApp(){hideAll();document.getElementById('adminShell').classList.remove('hidden')}

async function checkAuth(){
  try{const r=await fetch('/admin/api/setup/status');const d=await r.json();if(d.needs_setup){wizInit(d.defaults);showOverlay('setupOverlay');return}}catch(e){console.error('setup check:',e)}
  if(!state.token){showOverlay('loginOverlay');return}
  try{await enterApp()}catch(e){showOverlay('loginOverlay')}
}

/* Loads the caller's permissions before the first render — the nav is built
   from them, so rendering earlier would flash tabs the principal cannot open.
   Throws on an unusable session so callers fall back to the login overlay. */
/* A #section fragment deep-links the panel: the desktop client's "Audit Log"
   entry opens /admin#audit, so the operator lands on the log rather than on the
   dashboard with a tab still to find. Applied before the permission fallback
   below, so a fragment naming a section the principal may not open falls back
   to the dashboard exactly like a stale stored section does. */
function sectionFromHash(){
  const id=(location.hash||'').replace(/^#/,'');
  return NAV.some(n=>n.id===id)?id:'';
}
/* UX-12(a): the URL tracks the page. Opening a section writes its #id to the
   hash, so the address bar names where you are and a copy of it returns there;
   the browser's back and forward buttons change the hash and fire hashchange,
   which navigates through the same permission gate a click does. An unknown
   fragment, or one naming a section the principal may not open, leaves the
   page as it is and puts the current section's #id back in the address bar. */
function syncHash(id){const frag='#'+id;if(location.hash!==frag)location.hash=frag}
function hashSection(){
  if(!state.me)return;
  const id=sectionFromHash();
  if(id&&id!==state.section&&sectionAllowed(id))navigateTo(id);
  else replaceHash();
}
function replaceHash(){if(location.hash!=='#'+state.section)history.replaceState(null,'','#'+state.section)}
window.addEventListener('hashchange',hashSection);

async function enterApp(){
  state.me=await api('GET','/me');
  const deepLink=sectionFromHash();
  if(deepLink)state.section=deepLink;
  if(!sectionAllowed(state.section))state.section='dashboard';
  showApp();renderTopbar();renderNav();renderContent();refreshBadges();
  /* Reflect the section actually opened without adding a history entry: a
     stale or forbidden fragment is replaced by the real one, so the address
     bar never names a page that is not on screen. */
  replaceHash();
}

/* ═══ Nav ═══ */
/* `allowed` mirrors the server-side gate on each section's routes; omitted
   means perimeter-level (any principal the panel let in). The groups are the
   information architecture; the ids are the #hash routes and never change, so
   a deep link such as /admin#audit keeps landing on its section. `badge`
   returns a count (or true for a dot) shown on the item; Sign out lives in
   the top bar's user menu, not here. */
const NAV=[
  {section:'Overview'},
  {id:'dashboard',label:'Dashboard',icon:I.dashboard,badge:()=>state.badges.warnings,badgeText:'active warnings'},
  {section:'Community'},
  {id:'users',label:'Members',icon:I.users,badge:()=>state.badges.pending,badgeText:'pending registrations'},
  {id:'roles',label:'Roles & permissions',icon:I.key,allowed:()=>can(PERM.MANAGE_ROLES)},
  {id:'channels',label:'Channels',icon:I.channels,allowed:()=>can(PERM.MANAGE_CHANNELS)},
  {id:'invites',label:'Invites',icon:I.key,allowed:()=>can(PERM.MANAGE_INVITES)},
  {id:'emoji',label:'Emoji',icon:I.smile,allowed:()=>can(PERM.MANAGE_SERVER)},
  {id:'stickers',label:'Stickers',icon:I.smile,allowed:()=>can(PERM.MANAGE_SERVER)},
  {section:'Moderation'},
  {id:'audit',label:'Audit log',icon:I.audit,allowed:()=>can(PERM.VIEW_AUDIT_LOG)},
  {section:'Server'},
  {id:'settings',label:'Settings',icon:I.settings,unsaved:()=>state.settingsChanged,allowed:()=>can(PERM.MANAGE_SERVER)},
  {id:'config',label:'Server configuration',icon:I.settings,unsaved:()=>state.configChanged,allowed:()=>ownerOrHolds(PERM.MANAGE_CONFIG)},
  {id:'retention',label:'Message retention',icon:I.trash,allowed:()=>can(PERM.MANAGE_SERVER)},
  {id:'storage',label:'Storage',icon:I.disk,allowed:()=>can(PERM.MANAGE_SERVER)},
  {id:'backups',get label(){return ownerOrHolds(PERM.RESTORE_BACKUPS)?'Backups & restore':'Backups'},icon:I.backup,allowed:()=>ownerOrHolds(PERM.RESTORE_BACKUPS)||can(PERM.MANAGE_BACKUPS)},
  {id:'updates',label:'Updates',icon:I.updates,badge:()=>state.badges.update,badgeText:'update available',allowed:()=>ownerOrHolds(PERM.MANAGE_UPDATES)},
  {id:'whatsnew',label:'What\'s new',icon:I.star},
  {section:'Operations'},
  {id:'health',label:'System health',icon:I.activity,allowed:()=>can(PERM.VIEW_DIAGNOSTICS)},
  {id:'logs',label:'Server logs',icon:I.logs,allowed:()=>can(PERM.VIEW_DIAGNOSTICS)},
  {id:'diagnostics',label:'Diagnostics',icon:I.activity,allowed:()=>can(PERM.VIEW_DIAGNOSTICS)},
  {section:'Integrations'},
  {id:'webhooks',label:'Webhooks',icon:I.plugins,allowed:()=>can(PERM.MANAGE_SERVER)},
  {id:'tokens',label:'API tokens',icon:I.lock,allowed:()=>ownerOrHolds(PERM.MANAGE_TOKENS)},
  {id:'plugins',label:'Plugins',icon:I.plugins,allowed:()=>can(PERM.ADMINISTRATOR)},
];

/* True when the principal may open the section. Unknown ids are refused so a
   stale localStorage/section value can't route into a hidden page. */
function sectionAllowed(id){
  const n=NAV.find(x=>x.id===id);
  if(!n)return false;
  return !n.allowed||n.allowed();
}

/* Drops group labels with no visible item under them. */
function visibleNav(){
  const kept=NAV.filter(n=>n.section||!n.allowed||n.allowed());
  return kept.filter((n,i)=>!n.section||(kept[i+1]&&!kept[i+1].section));
}

function navBadge(n){
  const v=n.badge&&n.badge();
  if(!v)return'';
  const sr='<span class="sr-only"> ('+(v===true?'':v+' ')+n.badgeText+')</span>';
  return v===true?'<span class="nav-dot" aria-hidden="true"></span>'+sr:'<span class="nav-badge" aria-hidden="true">'+(v>99?'99+':v)+'</span>'+sr;
}

function renderNav(){
  const nav=document.getElementById('sidebarNav');
  const focused=nav.contains(document.activeElement)?document.activeElement.getAttribute('data-args'):null;
  nav.innerHTML=visibleNav().map(n=>{
    if(n.section)return'<div class="sidebar-label">'+n.section+'</div>';
    const active=state.section===n.id;
    const unsaved=n.unsaved&&n.unsaved()?'<span class="unsaved-dot" aria-hidden="true"></span><span class="sr-only"> (unsaved changes)</span>':'';
    return'<button class="nav-item'+(active?' active':'')+'"'+(active?' aria-current="page"':'')+' data-action="navigateTo" data-args="'+actArgs(n.id)+'">'+n.icon+'<span class="nav-label">'+esc(n.label)+'</span>'+unsaved+navBadge(n)+'</button>';
  }).join('');
  if(focused!==null){const b=[...nav.querySelectorAll('.nav-item')].find(b=>b.getAttribute('data-args')===focused);if(b instanceof HTMLElement)b.focus()}
}

/* ═══ Top bar ═══ */
/* Which server this is and who is signed in: the name comes from the live
   server_name setting and the version from GET /me. */
function renderTopbar(){
  const me=state.me||{};
  document.getElementById('topbarServer').textContent=me.server_name||'OwnCord';
  const ver=String(me.version||'');
  document.getElementById('topbarVersion').textContent=/^\d/.test(ver)?'v'+ver:ver;
  const name=me.username||'';
  document.getElementById('userMenuBtn').innerHTML=avatarHtml(name)
    +'<span class="user-menu-who"><span class="user-menu-name">'+esc(name)+'</span><span class="user-menu-role">'+esc(me.role_name||'')+'</span></span>'+I.chevronDown;
  document.getElementById('userMenuBtn').setAttribute('aria-label','Account: '+name+(me.role_name?', '+me.role_name:''));
  document.getElementById('userMenu').innerHTML='<button class="user-menu-item danger" data-action="doLogout">'+I.logout+'<span>Sign out</span></button>';
}
function isUserMenuOpen(){return !document.getElementById('userMenu').classList.contains('hidden')}
function openUserMenu(){
  document.getElementById('userMenu').classList.remove('hidden');
  document.getElementById('userMenuBtn').setAttribute('aria-expanded','true');
  const first=document.querySelector('#userMenu button');if(first instanceof HTMLElement)first.focus();
}
function closeUserMenu(restoreFocus){
  document.getElementById('userMenu').classList.add('hidden');
  const b=document.getElementById('userMenuBtn');b.setAttribute('aria-expanded','false');
  if(restoreFocus)b.focus();
}
/* A click, or focus moving, anywhere outside the open menu closes it. */
document.addEventListener('click',e=>{
  if(isUserMenuOpen()&&!(e.target instanceof Element&&e.target.closest('.user-menu-wrap')))closeUserMenu(false);
});
document.querySelector('.user-menu-wrap').addEventListener('focusout',e=>{
  if(isUserMenuOpen()&&!(e instanceof FocusEvent&&e.relatedTarget instanceof Node&&e.currentTarget instanceof Node&&e.currentTarget.contains(e.relatedTarget)))closeUserMenu(false);
});

/* ═══ Nav drawer (below 900px) ═══ */
/* Below the breakpoint the sidebar is a modal drawer: the menu button opens
   it and moves focus in, the rest of the shell is inert while it is open,
   Escape, the scrim, the close button or a chosen section close it, and focus
   returns to the menu button. While closed it is visibility:hidden (admin.css),
   so it is out of the tab order. */
function isNavOpen(){return document.getElementById('adminShell').classList.contains('nav-open')}
function openNav(){
  document.getElementById('adminShell').classList.add('nav-open');
  const main=document.querySelector('#adminShell .main');if(main instanceof HTMLElement)main.inert=true;
  document.getElementById('navToggle').setAttribute('aria-expanded','true');
  const target=document.querySelector('#sidebarNav .nav-item.active')||document.getElementById('navClose');
  if(target instanceof HTMLElement)target.focus();
}
function closeNav(restoreFocus=true){
  if(!isNavOpen())return;
  document.getElementById('adminShell').classList.remove('nav-open');
  const main=document.querySelector('#adminShell .main');if(main instanceof HTMLElement)main.inert=false;
  const t=document.getElementById('navToggle');t.setAttribute('aria-expanded','false');
  if(restoreFocus)t.focus();
}
/* Widening past the breakpoint (admin.css) turns the drawer back into the
   sidebar, so nothing stays inert behind a drawer that is no longer shown. */
window.addEventListener('resize',()=>{if(window.innerWidth>900)closeNav(false)});
/* Sign-out and session expiry: close the popups and forget the last
   principal's badge counts. */
function resetShell(){closeNav(false);closeUserMenu(false);state.badges={pending:0,warnings:0,update:false};state.settingsChanged=false;state.configChanged=false;state.modalDirty=false;state.connectivity=null}

/* ═══ Nav badges ═══ */
/* Pending registrations (Members), active attention warnings (Dashboard) and
   an available update (Updates). Every GET of a source route refreshes its
   badge, so a page that loads the data keeps the count current for free;
   refreshBadges loads what the principal may read on sign-in, and again —
   every source — whenever the operator comes back to the tab, so a warning
   raised while they were away shows without a re-login (UX-12(b)). */
const REGISTRATIONS_PAGE=50;
/* The Members > Pending view over-fetches its first page by one row, so there
   more than REGISTRATIONS_PAGE rows means more; the plain GET cannot tell a
   full page from a longer queue. Later pages leave the badge alone. */
/* A newer release is news, except on a development build: the server will
   not apply it there, so neither the nav badge nor the Dashboard strip
   offers it. */
function updateOffered(u){return!!u&&!!u.update_available&&u.apply_blocked!=='development_build'}
function noteBadgeSource(path,data){
  let v;
  const firstPage=/^\/registrations\?limit=\d+&offset=0$/.test(path);
  if((path==='/registrations'||firstPage)&&Array.isArray(data))v=['pending',(firstPage?data.length>REGISTRATIONS_PAGE:data.length>=REGISTRATIONS_PAGE)?REGISTRATIONS_PAGE+'+':data.length];
  else if(path==='/attention'&&data&&Array.isArray(data.warnings))v=['warnings',data.warnings.filter(w=>!w.recovered_at&&!isDismissed('attn:'+w.id,attnSig(w))).length];
  else if(path==='/updates'&&data&&typeof data==='object')v=['update',updateOffered(data)];
  if(!v||state.badges[v[0]]===v[1])return;
  state.badges[v[0]]=v[1];
  if(document.getElementById('sidebarNav').childElementCount)renderNav();
}
function refreshBadges(everySource){
  const quiet=()=>{};
  if(can(PERM.MANAGE_SERVER)&&(everySource||state.section!=='users'))api('GET','/registrations').catch(quiet);
  if(can(PERM.VIEW_DIAGNOSTICS)&&(everySource||state.section!=='dashboard'))api('GET','/attention').catch(quiet);
  if(ownerOrHolds(PERM.MANAGE_UPDATES)&&(everySource||(state.section!=='dashboard'&&state.section!=='updates')))api('GET','/updates').catch(quiet);
}
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible'&&state.me)refreshBadges(true);
});

/* Leaving the page — a nav click, a link, or the browser's back and forward
   buttons — closes an open dialog through dismissModal() and asks before
   discarding an edited Settings form. Declining stays put. */
function leaveSection(){
  if(document.getElementById('modal').classList.contains('visible')&&!dismissModal())return false;
  return !(state.settingsChanged||state.configChanged)||confirm('Discard your unsaved changes?');
}
function navigateTo(id){
  if(!sectionAllowed(id)){showToast('You do not have permission to open that section','error');return}
  if(!leaveSection()){if(location.hash!=='#'+state.section)history.pushState(null,'','#'+state.section);return}
  try{
    if(state.section==='logs'&&id!=='logs'){state.logConnectSeq++;if(state.logEventSource){state.logEventSource.close();state.logEventSource=null}if(state.logReconnectTimer){clearTimeout(state.logReconnectTimer);state.logReconnectTimer=null}clearLogLevelTimer();}
    state.settingsChanged=false;
    state.configChanged=false;
    state.section=id;renderNav();renderContent();closeNav();syncHash(id);
  }catch(err){
    console.error('[Admin] Tab navigation failed for', id, err);
    var c=document.getElementById('content');
    if(c)c.innerHTML='<div class="page-title">Error</div><p style="color:var(--text-danger)">Failed to navigate to '+esc(id)+': '+esc(err&&err.message||String(err))+'</p><button class="btn btn-accent" data-action="navigateTo" data-args="'+actArgs('dashboard')+'">Back to Dashboard</button>';
  }
}

function doLogout(){state.logConnectSeq++;if(state.logEventSource){state.logEventSource.close();state.logEventSource=null}if(state.logReconnectTimer){clearTimeout(state.logReconnectTimer);state.logReconnectTimer=null}clearLogLevelTimer();state.supportPreview=null;state.supportBusy=false;state.token='';state.me=null;localStorage.removeItem('admin_token');resetShell();showOverlay('loginOverlay')}

/* ═══ Dismissable notices ═══ */
/* A dashboard notice (a warning card, the update strip) can be dismissed. The
   panel has no per-admin preferences store, so this lives in localStorage,
   keyed by admin id, noticeId -> a hash of one occurrence of the notice (a warning:
   severity, title and first_observed); it stays hidden until that changes. Blocking banners (restart pending) never use it. */
const DISMISS_KEY='admin_dismissed';
function noticeSig(...parts){let h=5381;const t=parts.join('\u241f');for(let i=0;i<t.length;i++)h=((h<<5)+h+t.charCodeAt(i))|0;return String(h>>>0)}
function dismissStore(){try{return JSON.parse(localStorage.getItem(DISMISS_KEY)||'{}')||{}}catch(e){return{}}}
function dismissedFor(){const m=dismissStore()[state.me&&state.me.id];return m&&typeof m==='object'?m:{}}
function isDismissed(id,sig){return dismissedFor()[id]===sig}
function dismissNotice(id,sig){
  const all=dismissStore(),uid=state.me&&state.me.id;if(uid===undefined||uid===null)return;
  all[uid]=Object.assign(dismissedFor(),{[id]:sig});
  try{localStorage.setItem(DISMISS_KEY,JSON.stringify(all))}catch(e){/* storage unavailable: the dismiss does not stick */}
  return rerenderDismissed();
}
function restoreDismissed(){
  const all=dismissStore();delete all[state.me&&state.me.id];
  try{localStorage.setItem(DISMISS_KEY,JSON.stringify(all))}catch(e){/* nothing was stored */}
  return rerenderDismissed();
}
function rerenderDismissed(){
  return Promise.resolve(renderContent()).then(()=>{const h=document.getElementById('attnTitle');if(h)h.focus()});
}
function dismissButton(id,sig,what){return'<button class="notice-dismiss" aria-label="Dismiss '+esc(what)+'" title="Dismiss" data-action="dismissNotice" data-args="'+actArgs(id,sig)+'">&times;</button>'}

/* ═══ Content Router ═══ */
function renderContent(){
  const c=document.getElementById('content');if(!c)return;c.scrollTop=0;
  const r={dashboard:renderDashboard,users:renderUsers,channels:renderChannels,roles:renderRoles,emoji:renderEmoji,stickers:renderStickers,webhooks:renderWebhooks,invites:renderInvites,audit:renderAudit,tokens:renderTokens,plugins:renderPlugins,logs:renderLogs,diagnostics:renderDiagnostics,health:renderSystemHealth,settings:renderSettings,config:renderServerConfig,retention:renderRetention,storage:renderStorage,backups:renderBackups,updates:renderUpdates,whatsnew:renderWhatsNew};
  c.innerHTML='<div class="page-title">Loading...</div>';
  const fn=r[state.section];
  if(typeof fn!=='function'){console.error('[Admin] No render function for section: '+state.section);c.innerHTML='<div class="page-title">Error</div><p style="color:var(--text-danger)">Unknown section: '+esc(state.section)+'</p><button class="btn btn-accent" data-action="navigateTo" data-args="'+actArgs('dashboard')+'">Back to Dashboard</button>';return}
  try{
    const result=fn();
    if(result instanceof Promise){
      const renderSection=state.section;
      return result.then(function(html){if(state.section===renderSection)c.innerHTML=html}).catch(function(e){
        console.error('[Admin] Render error in "'+renderSection+'":', e);
        if(state.section===renderSection)c.innerHTML='<div class="page-title">Error</div><p style="color:var(--text-danger)">'+esc(e&&e.message||String(e))+'</p><button class="btn btn-accent" data-action="renderContent">Retry</button>';
      });
    }else{c.innerHTML=result}
  }catch(e){
    console.error('[Admin] Sync render error in "'+state.section+'":', e);
    c.innerHTML='<div class="page-title">Error</div><p style="color:var(--text-danger)">'+esc(e&&e.message||String(e))+'</p><button class="btn btn-accent" data-action="renderContent">Retry</button>';
  }
}

/* One themed file control for every upload page: the native input is
   visually hidden but stays focusable and keyboard-operable, a label styled
   as a button opens it, and the chosen file's name shows beside it.
   opts.after names an ACTIONS handler to run, as the input, after a choice. */
function pickFile(id,accept,label,opts){
  const o=opts||{};
  return'<span class="file-pick"><input type="file" class="file-pick-input" id="'+esc(id)+'" accept="'+esc(accept)+'"'+(label?' aria-label="'+esc(label)+'"':'')+(o.disabled?' disabled':'')
    +' data-change-action="filePicked" data-args="'+actArgs(o.after||'')+'">'
    +'<label class="btn btn-outline file-pick-btn" for="'+esc(id)+'" aria-hidden="true">'+I.upload+' Choose file</label>'
    +'<span class="file-pick-name" id="'+esc(id)+'Name">No file chosen</span></span>';
}
function filePicked(after){
  const f=this.files&&this.files[0];
  const name=document.getElementById(this.id+'Name');
  if(name)name.textContent=f?f.name:'No file chosen';
  const fn=after&&ACTIONS[after];
  if(typeof fn==='function')fn.apply(this,[]);
}

/* ═══ Actions ═══ */
/* The admin CSP is script-src 'self', so no markup carries an on*= handler.
   A control names its handler instead: data-action runs on click,
   data-input-action on input and data-change-action on change, with the
   arguments as a JSON array in data-args (build it with actArgs, which also
   HTML-escapes it for the attribute). Each script registers the handlers it
   defines in ACTIONS; a handler runs with `this` bound to the control, as an
   inline handler did. Only registered names can run, never any global. */
const ACTIONS=Object.create(null);
function actArgs(...args){return esc(JSON.stringify(args))}
function delegateActions(type,attr){
  document.addEventListener(type,e=>{
    const el=e.target instanceof Element?e.target.closest('['+attr+']'):null;
    if(!el)return;
    const fn=ACTIONS[el.getAttribute(attr)];
    if(typeof fn!=='function'){console.error('[Admin] No handler registered for '+attr+'="'+el.getAttribute(attr)+'"');return}
    fn.apply(el,el.dataset.args?JSON.parse(el.dataset.args):[]);
  });
}
delegateActions('click','data-action');
delegateActions('input','data-input-action');
delegateActions('change','data-change-action');
Object.assign(ACTIONS,{filePicked,closeModal(){dismissModal()},renderContent,navigateTo,doLogout,dismissToast,openNav,dismissNotice,restoreDismissed,
  closeNav(){closeNav()},
  toggleUserMenu(){if(isUserMenuOpen())closeUserMenu(true);else openUserMenu()},
  closeModalAndRefresh(){dismissModal(true)},
  toggleSwitch(){toggleSwitch(this)}});
