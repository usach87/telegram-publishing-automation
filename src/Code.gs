// Telegram Publishing Automation — configuration via Script Properties.
const HEADERS = ['id','post_text','source_url','status','created_at','approved_at','scheduled_at','published_at','telegram_message_id','error','approved_text'];

function queueSheet_(c) {
  const sheet = SpreadsheetApp.openById(c.spreadsheetId).getSheetByName(c.sheetName);
  if (!sheet || sheet.getRange(1,1,1,HEADERS.length).getValues()[0].join('|') !== HEADERS.join('|')) throw new Error('Unexpected queue schema');
  return sheet;
}
function config_() {
  const p = PropertiesService.getScriptProperties();
  const get = key => p.getProperty(key);
  const required = key => {
    const value = get(key);
    if (!value || !value.trim()) throw new Error('Missing Script Property: '+key);
    return value.trim();
  };
  const integer = (key, fallback, min, max) => {
    const raw = get(key);
    const value = raw === null ? fallback : (/^\d+$/.test(raw) ? Number(raw) : NaN);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('Invalid Script Property: '+key);
    return value;
  };
  const token = required('TELEGRAM_BOT_TOKEN');
  const chatId = required('TELEGRAM_CHAT_ID');
  if (!/^-100\d+$/.test(chatId)) throw new Error('Invalid TELEGRAM_CHAT_ID: numeric channel ID required');
  const spreadsheetId = required('SPREADSHEET_ID');
  if (!/^[A-Za-z0-9_-]+$/.test(spreadsheetId)) throw new Error('Invalid SPREADSHEET_ID');
  const sheetName = get('SHEET_NAME') === null ? 'Posts' : required('SHEET_NAME');
  const pollInterval = integer('POLL_INTERVAL_MINUTES',15,1,30);
  if (![1,5,10,15,30].includes(pollInterval)) throw new Error('Invalid POLL_INTERVAL_MINUTES: use 1, 5, 10, 15 or 30');
  const maxPosts = integer('MAX_POSTS_PER_RUN',5,1,100);
  const maxLength = integer('MAX_MESSAGE_LENGTH',4096,1,4096);
  const enabled = get('PUBLISHING_ENABLED');
  if (enabled !== null && enabled !== 'true' && enabled !== 'false') throw new Error('Invalid PUBLISHING_ENABLED: use true or false');
  const boldTitle = get('BOLD_TITLE');
  if (boldTitle !== null && boldTitle !== 'true' && boldTitle !== 'false') throw new Error('Invalid BOLD_TITLE: use true or false');
  const sourceLinkLabel = (get('SOURCE_LINK_LABEL') || '').trim();
  if (sourceLinkLabel.length > 80 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(sourceLinkLabel)) throw new Error('Invalid SOURCE_LINK_LABEL: use a single line of up to 80 UTF-16 units');
  return {token, chatId, spreadsheetId, sheetName, pollInterval, maxPosts, maxLength, enabled: enabled === 'true', boldTitle: boldTitle === 'true', sourceLinkLabel};
}
function checkSetup() {
  const c = config_();
  queueSheet_(c);
  let response;
  try { response = UrlFetchApp.fetch('https://api.telegram.org/bot'+c.token+'/getChat', {method:'post',payload:{chat_id:c.chatId},muteHttpExceptions:true}); }
  catch (_) { throw new Error('Telegram connection failed'); }
  let data;
  try { data = JSON.parse(response.getContentText()); }
  catch (_) { throw new Error('Invalid Telegram response'); }
  if (!data || !data.ok || !data.result || String(data.result.id) !== c.chatId || data.result.type !== 'channel') throw new Error('Cannot verify configured Telegram channel');
  console.log('Setup OK: '+data.result.title);
}
function installTrigger() {
  const c = config_();
  checkSetup();
  stopTrigger();
  ScriptApp.newTrigger('publishApprovedPosts').timeBased().everyMinutes(c.pollInterval).create();
}
function stopTrigger() {
  ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='publishApprovedPosts').forEach(t=>ScriptApp.deleteTrigger(t));
}
function time_(v) { return v instanceof Date ? v.getTime() : (typeof v === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(v) ? Date.parse(v) : NaN); }
// Telegram entity offsets and JavaScript string lengths use UTF-16 code units.
function messagePayload_(c, text, sourceUrl) {
  const payload = {chat_id:c.chatId,text};
  const entities = [];
  // Only compact the exact, unique, standalone URL already present in approved text.
  // source_url is metadata, never authority to inject a new link target.
  if (c.sourceLinkLabel && typeof sourceUrl === 'string' && /^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:[/?#][^\s<>\\\x00-\x1f\x7f-\x9f]*)?$/.test(sourceUrl)) {
    const offset = text.indexOf(sourceUrl);
    const end = offset + sourceUrl.length;
    const firstBreak = text.search(/[\r\n]/);
    if (firstBreak !== -1 && offset > firstBreak && text.indexOf(sourceUrl, offset+1) === -1 &&
        /\s/.test(text.charAt(offset-1)) && (end === text.length || /\s/.test(text.charAt(end)))) {
      const rendered = text.slice(0,offset) + c.sourceLinkLabel + text.slice(end);
      if (rendered.length <= c.maxLength) {
        payload.text = rendered;
        entities.push({type:'text_link',offset,length:c.sourceLinkLabel.length,url:sourceUrl});
      }
    }
  }
  if (c.boldTitle) {
    const firstLine = text.split(/\r\n|\n|\r/,1)[0];
    const title = firstLine.trim();
    if (title) {
      const offset = firstLine.length - firstLine.trimStart().length;
      entities.unshift({type:'bold',offset,length:title.length});
    }
  }
  if (entities.length) payload.entities = entities;
  return payload;
}
function publishApprovedPosts() {
  const lock=LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const c=config_();
    if (!c.enabled) return;
    const sheet=queueSheet_(c), last=sheet.getLastRow();
    if(last<2) return;
    const rows=sheet.getRange(2,1,last-1,HEADERS.length).getValues();
    const counts=new Map();
    for(const row of rows) if(row[0]) counts.set(String(row[0]),(counts.get(String(row[0]))||0)+1);
    let sent=0;
    for(let i=0;i<rows.length && sent<c.maxPosts;i++) {
      const n=i+2;
      const [id,draft,url,status,created,approved,scheduled,published,messageId,error,text]=rows[i];
      if(status!=='APPROVED') continue;
      const fail=(state,reason)=>{sheet.getRange(n,10).setValue(reason);sheet.getRange(n,4).setValue(state);SpreadsheetApp.flush();};
      const reasons=[];
      if(!id) reasons.push('Missing id');
      else if(counts.get(String(id))!==1) reasons.push('Duplicate id');
      if(published || messageId) reasons.push('Existing delivery metadata');
      if(approved==='') reasons.push('Missing approved_at');
      else if(!Number.isFinite(time_(approved))) reasons.push('Invalid approved_at; use ISO 8601 with timezone');
      else if(time_(approved)>Date.now()) reasons.push('approved_at is in the future');
      if(typeof text!=='string' || !text.trim()) reasons.push('Missing or empty approved_text');
      else {
        if(text!==draft) reasons.push('approved_text differs from post_text');
        if(text.length>c.maxLength) reasons.push('approved_text exceeds MAX_MESSAGE_LENGTH');
      }
      if(sheet.getRange(n,11).getFormula()) reasons.push('Formula in approved_text');
      if(sheet.getRange(n,2).getFormula()) reasons.push('Formula in post_text');
      if(reasons.length) {fail('ERROR',reasons.join('; '));continue;}
      if(scheduled!=='' && !Number.isFinite(time_(scheduled))) {fail('ERROR','Invalid scheduled_at; use ISO 8601 with timezone');continue;}
      if(scheduled!=='' && time_(scheduled)>Date.now()) continue;
      // Re-read immediately before claiming; never sort or edit the queue while publishing.
      if(JSON.stringify(sheet.getRange(n,1,1,HEADERS.length).getValues()[0])!==JSON.stringify(rows[i])) continue;
      sheet.getRange(n,4).setValue('PUBLISHING');sheet.getRange(n,10).clearContent();SpreadsheetApp.flush();
      sent++;
      let response,data;
      try {
        response=UrlFetchApp.fetch('https://api.telegram.org/bot'+c.token+'/sendMessage',{method:'post',contentType:'application/json',payload:JSON.stringify(messagePayload_(c,text,url)),muteHttpExceptions:true});
        data=JSON.parse(response.getContentText());
      } catch (_) {fail('UNCERTAIN','Delivery unknown; check Telegram manually. Do not retry automatically.');continue;}
      if(data && data.ok===true && data.result && data.result.message_id && data.result.chat && String(data.result.chat.id)===c.chatId) {
        sheet.getRange(n,8,1,3).setValues([[new Date().toISOString(),String(data.result.message_id),'']]);
        SpreadsheetApp.flush();sheet.getRange(n,4).setValue('PUBLISHED');SpreadsheetApp.flush();
      } else if(data && data.ok===false && response.getResponseCode()>=400 && response.getResponseCode()<500) {
        fail('ERROR','Telegram rejected request; HTTP '+response.getResponseCode());
      } else {fail('UNCERTAIN','Unexpected Telegram response; reconcile manually.');}
    }
  } finally {lock.releaseLock();}
}
