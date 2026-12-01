// Telegram Automation — sandbox only.
const QUEUE_ID = 'REPLACE_WITH_SPREADSHEET_ID';
const SANDBOX_CHAT_ID = '-1000000000000';
const HEADERS = ['id','post_text','source_url','status','created_at','approved_at','scheduled_at','published_at','telegram_message_id','error','approved_text'];

function queueSheet_() {
  const sheet = SpreadsheetApp.openById(QUEUE_ID).getSheetByName('Posts');
  if (!sheet || sheet.getRange(1,1,1,HEADERS.length).getValues()[0].join('|') !== HEADERS.join('|')) throw new Error('Unexpected queue schema');
  return sheet;
}
function config_() {
  const p = PropertiesService.getScriptProperties();
  const token = p.getProperty('TELEGRAM_BOT_TOKEN');
  const chatId = p.getProperty('TELEGRAM_CHAT_ID');
  if (!token || chatId !== SANDBOX_CHAT_ID) throw new Error('Missing token or incorrect sandbox channel ID');
  return {token, chatId};
}
function checkSetup() {
  queueSheet_();
  const c = config_();
  let response;
  try { response = UrlFetchApp.fetch('https://api.telegram.org/bot'+c.token+'/getChat', {method:'post',payload:{chat_id:c.chatId},muteHttpExceptions:true}); }
  catch (_) { throw new Error('Telegram connection failed'); }
  const data = JSON.parse(response.getContentText());
  if (!data.ok || String(data.result.id) !== c.chatId || data.result.type !== 'channel') throw new Error('Cannot verify sandbox channel');
  console.log('Setup OK: '+data.result.title);
}
function installTrigger() {
  checkSetup();
  stopTrigger();
  ScriptApp.newTrigger('publishApprovedPosts').timeBased().everyMinutes(5).create();
}
function stopTrigger() {
  ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='publishApprovedPosts').forEach(t=>ScriptApp.deleteTrigger(t));
}
function time_(v) { return v instanceof Date ? v.getTime() : (typeof v === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(v) ? Date.parse(v) : NaN); }
function publishApprovedPosts() {
  const lock=LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const c=config_(), sheet=queueSheet_(), last=sheet.getLastRow();
    if(last<2) return;
    const rows=sheet.getRange(2,1,last-1,HEADERS.length).getValues();
    const counts=new Map();
    for(const row of rows) if(row[0]) counts.set(String(row[0]),(counts.get(String(row[0]))||0)+1);
    let sent=0;
    for(let i=0;i<rows.length && sent<5;i++) {
      const n=i+2;
      const [id,draft,url,status,created,approved,scheduled,published,messageId,error,text]=rows[i];
      if(status!=='APPROVED') continue;
      const fail=(state,reason)=>{sheet.getRange(n,10).setValue(reason);sheet.getRange(n,4).setValue(state);SpreadsheetApp.flush();};
      if(!id || counts.get(String(id))!==1 || published || messageId || !Number.isFinite(time_(approved)) || time_(approved)>Date.now() || typeof text!=='string' || !text.trim() || text!==draft || text.length>4096 || sheet.getRange(n,11).getFormula()) {fail('ERROR','Invalid approval, duplicate ID, changed text, existing delivery or invalid text');continue;}
      if(scheduled!=='' && !Number.isFinite(time_(scheduled))) {fail('ERROR','Invalid scheduled_at; use ISO 8601 with timezone');continue;}
      if(scheduled!=='' && time_(scheduled)>Date.now()) continue;
      // Re-read immediately before claiming; never sort or edit the queue while publishing.
      if(JSON.stringify(sheet.getRange(n,1,1,HEADERS.length).getValues()[0])!==JSON.stringify(rows[i])) continue;
      sheet.getRange(n,4).setValue('PUBLISHING');sheet.getRange(n,10).clearContent();SpreadsheetApp.flush();
      sent++;
      let response,data;
      try {
        response=UrlFetchApp.fetch('https://api.telegram.org/bot'+c.token+'/sendMessage',{method:'post',contentType:'application/json',payload:JSON.stringify({chat_id:c.chatId,text:text}),muteHttpExceptions:true});
        data=JSON.parse(response.getContentText());
      } catch (_) {fail('UNCERTAIN','Delivery unknown; check Telegram manually. Do not retry automatically.');continue;}
      if(data.ok===true && data.result && data.result.message_id && String(data.result.chat.id)===c.chatId) {
        sheet.getRange(n,8,1,3).setValues([[new Date().toISOString(),String(data.result.message_id),'']]);
        SpreadsheetApp.flush();sheet.getRange(n,4).setValue('PUBLISHED');SpreadsheetApp.flush();
      } else if(data.ok===false && response.getResponseCode()>=400 && response.getResponseCode()<500) {
        fail('ERROR','Telegram rejected request; HTTP '+response.getResponseCode());
      } else {fail('UNCERTAIN','Unexpected Telegram response; reconcile manually.');}
    }
  } finally {lock.releaseLock();}
}
