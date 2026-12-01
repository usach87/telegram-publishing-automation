const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../src/Code.gs'), 'utf8');
const headers = ['id','post_text','source_url','status','created_at','approved_at','scheduled_at','published_at','telegram_message_id','error','approved_text'];
const approved = (overrides = {}) => {
  const row = ['post-1','Example post','','APPROVED','2025-01-01','2025-01-01T00:00:00Z','','','','','Example post'];
  for (const [column, value] of Object.entries(overrides)) row[headers.indexOf(column)] = value;
  return row;
};
function fixture(input, { outcome = 'success', locked = false, invalidChannel = false, formula = '' } = {}) {
  const grid = [headers.slice(), ...input.map(r => r.slice())];
  const calls = [];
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
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => key === 'TELEGRAM_BOT_TOKEN' ? 'fake-token' : key === 'TELEGRAM_CHAT_ID' ? (invalidChannel ? '-1' : vm.runInContext('SANDBOX_CHAT_ID', context)) : null }) },
    SpreadsheetApp: { openById: () => ({ getSheetByName: () => sheet }), flush() {} },
    LockService: { getScriptLock: () => ({ tryLock: () => !locked, releaseLock: () => { released = true; } }) },
    UrlFetchApp: { fetch(url, options) {
      const payload = JSON.parse(options.payload);
      calls.push({ payload, statusAtSend: grid.find(r => r[3] === 'PUBLISHING')?.[3] });
      if (outcome === 'network') throw Error('network');
      const data = outcome === 'rejected' ? { ok: false } : { ok: true, result: { message_id: calls.length, chat: { id: payload.chat_id } } };
      return { getContentText: () => JSON.stringify(data), getResponseCode: () => outcome === 'rejected' ? 400 : 200 };
    } }
  });
  vm.runInContext(source, context);
  return { grid, calls, run: () => vm.runInContext('publishApprovedPosts()', context), released: () => released };
}

test('draft and already published posts are ignored', () => {
  const f = fixture([approved({status:'DRAFT'}), approved({id:'post-2',status:'PUBLISHED'})]);
  f.run(); assert.equal(f.calls.length, 0); assert.equal(f.grid[1][3], 'DRAFT');
});
test('approved post is sent exactly once across successive runs', () => {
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
test('incorrect sandbox channel fails closed', () => {
  const f = fixture([approved()],{invalidChannel:true}); assert.throws(f.run,/incorrect sandbox/); assert.equal(f.calls.length,0);
});
test('at most five sends per run', () => {
  const f = fixture(Array.from({length:6},(_,i)=>approved({id:'post-'+i}))); f.run();
  assert.equal(f.calls.length,5); assert.equal(f.grid[6][3],'APPROVED');
});
