const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../src/Code.gs'), 'utf8');
const exampleProperties = require('../script-properties.example.json');
const headers = ['id','post_text','source_url','status','created_at','approved_at','scheduled_at','published_at','telegram_message_id','error','approved_text'];
const approved = (overrides = {}) => {
  const row = ['post-1','Example post','','APPROVED','2025-01-01','2025-01-01T00:00:00Z','','','','','Example post'];
  for (const [column, value] of Object.entries(overrides)) row[headers.indexOf(column)] = value;
  return row;
};
function fixture(input, { outcome = 'success', locked = false, properties = {}, formula = '', chatType = 'channel' } = {}) {
  const grid = [headers.slice(), ...input.map(r => r.slice())];
  const calls = [];
  const triggers = [];
  const opened = [];
  const config = {...exampleProperties, PUBLISHING_ENABLED:'true', ...properties};
  let released = false;
  const sheet = {
    getLastRow: () => grid.length,
    getRange(row, col, height = 1, width = 1) {
      return {
        getValues: () => grid.slice(row - 1, row - 1 + height).map(r => r.slice(col - 1, col - 1 + width)),
        getFormula: () => formula,
        setValue: v => { grid[row - 1][col - 1] = v; },
        clearContent: () => { grid[row - 1][col - 1] = ''; },
        setValues: rows => rows.forEach((r, i) => r.forEach((v, j) => { grid[row - 1 + i][col - 1 + j] = v; }))
      };
    }
  };
  const context = vm.createContext({
    console: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => config[key] ?? null }) },
    SpreadsheetApp: { openById: id => ({ getSheetByName: name => { opened.push([id,name]); return sheet; } }), flush() {} },
    ScriptApp: { getProjectTriggers: () => [], newTrigger: handler => ({ timeBased: () => ({ everyMinutes: minutes => ({ create: () => triggers.push({handler,minutes}) }) }) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !locked, releaseLock: () => { released = true; } }) },
    UrlFetchApp: { fetch(url, options) {
      if (url.endsWith('/getChat')) return {getContentText: () => JSON.stringify({ok:true,result:{id:config.TELEGRAM_CHAT_ID,type:chatType,title:'Test channel'}})};
      const payload = JSON.parse(options.payload);
      calls.push({ payload, statusAtSend: grid.find(r => r[3] === 'PUBLISHING')?.[3] });
      if (outcome === 'network') throw Error('network');
      const data = outcome === 'rejected' ? { ok: false } : { ok: true, result: { message_id: calls.length, chat: { id: payload.chat_id } } };
      return { getContentText: () => JSON.stringify(data), getResponseCode: () => outcome === 'rejected' ? 400 : 200 };
    } }
  });
  vm.runInContext(source, context);
  return { grid, calls, triggers, opened, setup: () => vm.runInContext('checkSetup()', context), install: () => vm.runInContext('installTrigger()', context), run: () => vm.runInContext('publishApprovedPosts()', context), released: () => released };
}

test('draft and already published posts are ignored', () => {
  const f = fixture([approved({status:'DRAFT'}), approved({id:'post-2',status:'PUBLISHED'})]);
  f.run(); assert.equal(f.calls.length, 0); assert.equal(f.grid[1][3], 'DRAFT');
});
test('approved post is not resent after a successful recorded delivery', () => {
  const f = fixture([approved()]); f.run(); f.run();
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].statusAtSend, 'PUBLISHING');
  assert.equal(f.calls[0].payload.text, 'Example post');
  assert.equal(f.grid[1][3], 'PUBLISHED'); assert.equal(f.grid[1][8], '1');
  assert.ok(f.grid[1][7]); assert.ok(f.released());
});
test('future scheduled posts are skipped', () => {
  const f = fixture([approved({scheduled_at:'2099-01-01T00:00:00Z'})]); f.run();
  assert.equal(f.calls.length, 0); assert.equal(f.grid[1][3], 'APPROVED');
});
for (const [name, overrides] of [
  ['changed text', {post_text:'Changed'}],
  ['missing approval timestamp', {approved_at:''}],
  ['invalid scheduled timestamp', {scheduled_at:'tomorrow'}],
  ['existing delivery ID', {telegram_message_id:'42'}],
  ['oversized text', {post_text:'x'.repeat(4097), approved_text:'x'.repeat(4097)}]
]) test(name + ' is rejected', () => {
  const f = fixture([approved(overrides)]); f.run();
  assert.equal(f.calls.length, 0); assert.equal(f.grid[1][3], 'ERROR');
});
test('duplicate IDs are rejected', () => {
  const f = fixture([approved(),approved()]); f.run(); assert.equal(f.calls.length,0);
  assert.equal(f.grid[1][3],'ERROR'); assert.equal(f.grid[2][3],'ERROR');
});
test('formula in approved text is rejected', () => {
  const f = fixture([approved()],{formula:'=A1'}); f.run(); assert.equal(f.calls.length,0); assert.equal(f.grid[1][3],'ERROR');
});
test('network failure is uncertain and never retried automatically', () => {
  const f = fixture([approved()],{outcome:'network'}); f.run(); f.run();
  assert.equal(f.calls.length,1); assert.equal(f.grid[1][3],'UNCERTAIN');
});
test('Telegram rejection is recorded as ERROR', () => {
  const f = fixture([approved()],{outcome:'rejected'}); f.run(); assert.equal(f.grid[1][3],'ERROR');
});
test('locked execution does not send', () => {
  const f = fixture([approved()],{locked:true}); f.run(); assert.equal(f.calls.length,0);
});
test('invalid channel ID fails closed', () => {
  const f = fixture([approved()],{properties:{TELEGRAM_CHAT_ID:'-1'}}); assert.throws(f.run,/Invalid TELEGRAM_CHAT_ID/); assert.equal(f.calls.length,0);
});
test('at most five sends per run', () => {
  const f = fixture(Array.from({length:6},(_,i)=>approved({id:'post-'+i}))); f.run();
  assert.equal(f.calls.length,5); assert.equal(f.grid[6][3],'APPROVED');
});

test('publishing is disabled by default', () => {
  const f = fixture([approved()],{properties:{PUBLISHING_ENABLED:null}}); f.run();
  assert.equal(f.calls.length,0); assert.equal(f.grid[1][3],'APPROVED');
});
test('missing required properties fail closed', () => {
  for (const key of ['SPREADSHEET_ID','TELEGRAM_BOT_TOKEN','TELEGRAM_CHAT_ID']) {
    const f = fixture([approved()],{properties:{[key]:null}}); assert.throws(f.run,new RegExp(key)); assert.equal(f.calls.length,0);
  }
});
test('custom queue and destination are used', () => {
  const f = fixture([approved()],{properties:{SPREADSHEET_ID:'another-sheet',SHEET_NAME:'Queue',TELEGRAM_CHAT_ID:'-1009999999999'}}); f.run();
  assert.deepEqual(f.opened,[['another-sheet','Queue']]); assert.equal(f.calls[0].payload.chat_id,'-1009999999999');
});
test('custom limits are enforced', () => {
  const f = fixture([approved(),approved({id:'post-2'})],{properties:{MAX_POSTS_PER_RUN:'1'}}); f.run();
  assert.equal(f.calls.length,1);
  const g = fixture([approved()],{properties:{MAX_MESSAGE_LENGTH:'3'}}); g.run();
  assert.equal(g.calls.length,0); assert.equal(g.grid[1][3],'ERROR');
});
test('invalid configuration is rejected', () => {
  for (const [key,value] of Object.entries({POLL_INTERVAL_MINUTES:'7',MAX_POSTS_PER_RUN:'0',MAX_MESSAGE_LENGTH:'4097',PUBLISHING_ENABLED:'yes',BOLD_TITLE:'yes',SHEET_NAME:''})) {
    const f = fixture([approved()],{properties:{[key]:value}}); assert.throws(f.run,new RegExp(key)); assert.equal(f.calls.length,0);
  }
});
test('trigger uses default or configured interval', () => {
  for (const [properties,minutes] of [[{},15],[{POLL_INTERVAL_MINUTES:'30'},30]]) {
    const f = fixture([],{properties}); f.install(); assert.equal(f.triggers[0].minutes,minutes);
  }
});
test('setup rejects a non-channel destination', () => {
  const f = fixture([],{chatType:'group'}); assert.throws(f.setup,/Cannot verify/);
});

test('example configuration is safe and valid without real credentials', () => {
  assert.equal(exampleProperties.PUBLISHING_ENABLED, 'false');
  assert.ok(Object.values(exampleProperties).every(value => typeof value === 'string'));
  const f = fixture([approved()], {properties: exampleProperties});
  f.setup(); f.run();
  assert.equal(f.calls.length, 0);
  assert.equal(f.grid[1][3], 'APPROVED');
});

test('missing approval fields report exact reasons before sending', () => {
  const f = fixture([approved({approved_at:'',approved_text:''})]); f.run();
  assert.equal(f.calls.length,0); assert.match(f.grid[1][9],/Missing approved_at/); assert.match(f.grid[1][9],/Missing or empty approved_text/);
});
test('five minute interval uses native time trigger', () => {
  const f = fixture([],{properties:{POLL_INTERVAL_MINUTES:'5'}}); f.install(); assert.deepEqual(f.triggers,[{handler:'publishApprovedPosts',minutes:5}]);
});

test('BOLD_TITLE=true formats first line without changing the approved message', () => {
  const text = '🚀 Заголовок: R&D <API> ** _ [x]\n\nТекст https://example.com/a_b';
  const f = fixture([approved({post_text:text,approved_text:text})],{properties:{BOLD_TITLE:'true'}});
  f.run();
  assert.equal(f.grid[1][3],'PUBLISHED');
  const payload = f.calls[0].payload;
  assert.equal(payload.text,text);
  assert.deepEqual(payload.entities,[{type:'bold',offset:0,length:text.split('\n')[0].length}]);
  assert.equal(payload.parse_mode,undefined);
  assert.equal(f.grid[1][1],text);
  assert.equal(f.grid[1][10],text);
});
test('bold title uses UTF-16 offset and excludes surrounding whitespace and CRLF', () => {
  const text = '  🚀 AI  \r\n\r\nBody';
  const f = fixture([approved({post_text:text,approved_text:text})],{properties:{BOLD_TITLE:'true'}});
  f.run();
  assert.deepEqual(f.calls[0].payload.entities,[{type:'bold',offset:2,length:5}]);
  assert.equal(f.calls[0].payload.text,text);
});
test('BOLD_TITLE=false or absent preserves plain text', () => {
  for (const value of ['false',null]) {
    const f = fixture([approved()],{properties:{BOLD_TITLE:value}});
    f.run(); assert.equal(f.calls[0].payload.entities,undefined);
  }
});
test('empty first line does not create an invalid bold entity', () => {
  const text='  \nBody';
  const f = fixture([approved({post_text:text,approved_text:text})],{properties:{BOLD_TITLE:'true'}});
  f.run(); assert.equal(f.calls[0].payload.entities,undefined);
  assert.equal(f.calls[0].payload.text,text);
});
test('single-line message supports bold title', () => {
  const f = fixture([approved()],{properties:{BOLD_TITLE:'true'}});
  f.run(); assert.deepEqual(f.calls[0].payload.entities,[{type:'bold',offset:0,length:12}]);
});

test('SOURCE_LINK_LABEL compacts approved URL and preserves bold title and UTF-16 offsets', () => {
  const url = 'https://example.com/article?q=one&v=two';
  const text = '  🚀 Заголовок  \r\n\r\nПример 🧪 & <x>\n\nИсточник: Blog (EN) — '+url+'\n#AI';
  const label = 'читать оригинал 🔗';
  const f = fixture([approved({post_text:text,approved_text:text,source_url:url})],{properties:{BOLD_TITLE:'true',SOURCE_LINK_LABEL:label}});
  f.run(); f.run();
  const payload=f.calls[0].payload;
  assert.equal(f.calls.length,1);
  assert.equal(payload.text,text.replace(url,label));
  assert.deepEqual(payload.entities,[
    {type:'bold',offset:2,length:'🚀 Заголовок'.length},
    {type:'text_link',offset:text.indexOf(url),length:label.length,url}
  ]);
  assert.equal(payload.text.slice(payload.entities[1].offset,payload.entities[1].offset+payload.entities[1].length),label);
  assert.equal(payload.parse_mode,undefined);
  assert.equal(f.grid[1][1],text);
  assert.equal(f.grid[1][10],text);
  assert.equal(f.grid[1][3],'PUBLISHED');
});
test('SOURCE_LINK_LABEL absent or empty leaves approved URL unchanged', () => {
  const url='https://example.com/article';
  const text='Title\nSource: '+url;
  for (const label of [null,'','   ']) {
    const f=fixture([approved({post_text:text,approved_text:text,source_url:url})],{properties:{SOURCE_LINK_LABEL:label}});
    f.run(); assert.equal(f.calls[0].payload.text,text); assert.equal(f.calls[0].payload.entities,undefined);
  }
});
test('compact link uses no URL that was not approved or is ambiguous', () => {
  const url='https://example.com/article';
  for (const [sourceUrl,text] of [
    ['', 'Title\nSource: '+url],
    ['https://evil.example/other','Title\nSource: '+url],
    [url,'Title\nSource: '+url+'/child'],
    [url,'Title\nSource: '+url+'?other=1'],
    [url,'Title\nSource: ('+url+')'],
    [url,'Title\n'+url+'\nSource: '+url],
    [url,'Title '+url],
    ['javascript:alert(1)','Title\nSource: javascript:alert(1)'],
    ['https://example.com@evil.example/a','Title\nSource: https://example.com@evil.example/a'],
    ['https://example.com/a b','Title\nSource: https://example.com/a b']
  ]) {
    const f=fixture([approved({post_text:text,approved_text:text,source_url:sourceUrl})],{properties:{SOURCE_LINK_LABEL:'Read more'}});
    f.run(); const payload=f.calls[0].payload; assert.equal(payload.text,text); assert.equal(payload.entities,undefined);
  }
});
test('compact link works without bold title', () => {
  const url='https://example.com/a';
  const text='Title\nSource: '+url;
  const f=fixture([approved({post_text:text,approved_text:text,source_url:url})],{properties:{SOURCE_LINK_LABEL:'Read more',BOLD_TITLE:'false'}});
  f.run(); assert.deepEqual(f.calls[0].payload.entities,[{type:'text_link',offset:text.indexOf(url),length:9,url}]);
});
test('oversized rendered message falls back to original approved URL', () => {
  const url='https://x.co';
  const text='Title\nSource: '+url;
  const f=fixture([approved({post_text:text,approved_text:text,source_url:url})],{properties:{SOURCE_LINK_LABEL:'x'.repeat(80),MAX_MESSAGE_LENGTH:String(text.length)}});
  f.run(); assert.equal(f.calls[0].payload.text,text); assert.equal(f.calls[0].payload.entities,undefined);
});
test('invalid SOURCE_LINK_LABEL is rejected before sending', () => {
  for(const label of ['Read\nmore','x'.repeat(81),'a\u2028b']) {
    const f=fixture([approved()],{properties:{SOURCE_LINK_LABEL:label}});
    assert.throws(f.run,/Invalid SOURCE_LINK_LABEL/); assert.equal(f.calls.length,0);
  }
});
