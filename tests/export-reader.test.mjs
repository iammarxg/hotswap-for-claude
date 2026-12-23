import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { exportClaudeConversationInPage } from '../extension/export/reader.js';

test('MAIN reader transfers exact ordered binary chunks and never patches downloads',async()=>{
  const org='org',chat='chat',jobId='synthetic';
  const expected=Uint8Array.from({length:700000},(_,i)=>i%251);
  const payload={uuid:chat,name:'Synthetic',current_leaf_message_uuid:'message',chat_messages:[],updated_at:'fixed'};
  let fileRequests=0,abandonedCancelled=0;
  const fileResponse=()=>{
    const finish=++fileRequests===1;
    const stream=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(0));controller.enqueue(expected);if(finish)controller.close();},cancel(){abandonedCancelled++;}});
    return new Response(stream,{headers:{'Content-Disposition':'attachment; filename="file.zip"','X-Served-File-Size':String(expected.length)}});
  };
  const context=vm.createContext({window:{},document:{querySelector:()=>null},location:{pathname:'/chat/chat',origin:'https://claude.ai'},performance:{getEntriesByType:()=>[]},AbortController,URL,Uint8Array,TextEncoder,TextDecoder,Response,btoa,clearTimeout,setTimeout:(fn,ms)=>{const timer=setTimeout(fn,ms);timer.unref();return timer;},fetch:async url=>url.includes('download-file')?fileResponse():new Response(JSON.stringify(payload))});
  const reader=vm.runInContext(`(${exportClaudeConversationInPage.toString()})`,context);
  const call=args=>reader({jobId,orgId:org,chatId:chat,...args});
  const metadata=await call({action:'snapshot'});
  assert.equal(metadata.source,'api');
  const text=await call({action:'textChunk',offset:0});
  assert.deepEqual(JSON.parse(text.text),payload);
  assert.equal((await call({action:'textChunk',offset:0})).text,text.text,'lost replies are replayable before acknowledgement');
  assert.equal((await call({action:'textAck',offset:1})).failed,'CHUNK_OFFSET_MISMATCH','problems come back as values, because Chrome drops the reason of a failed function');
  await call({action:'textAck',offset:text.text.length});
  const file=await call({action:'fileStart',url:'https://claude.ai/api/organizations/org/conversations/chat/wiggle/download-file?path=%2Fsample.zip'});
  assert.equal(file.expectedBytes,700000);
  let offset=0;
  const chunks=[];
  while(true){const next=await call({action:'fileChunk',offset});assert.deepEqual(await call({action:'fileChunk',offset}),next,'file replies can be replayed without consuming more bytes');if(next.done){assert.equal(next.length,offset);break;}const bytes=Buffer.from(next.base64,'base64');assert.ok(bytes.length<=256*1024);chunks.push(bytes);offset+=bytes.length;}
  assert.deepEqual(Buffer.concat(chunks),Buffer.from(expected));
  assert.equal((await call({action:'verify'})).unchanged,true);
  await call({action:'fileStart',url:'https://claude.ai/api/organizations/org/conversations/chat/wiggle/download-file?path=%2Fsample.zip'});
  await call({action:'fileChunk',offset:0});
  assert.equal((await call({action:'verify'})).unchanged,true);
  assert.equal(abandonedCancelled,1,'verification cancels a partially read file stream');
  await call({action:'release'});
  assert.equal(context.window.__hotSwapExportV3.jobs.size,0);
  assert.equal((await call({action:'snapshot'})).failed,'CANCELLED','closed jobs cannot restart from a late injection');
});
