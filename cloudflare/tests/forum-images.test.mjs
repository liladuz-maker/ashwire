import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../src/mcp.ts';
import { viewingImage } from '../src/images.ts';

test('large original is returned as a bounded viewing preview', async t => {
  const png = new Uint8Array(3261906);
  png.set([137,80,78,71,13,10,26,10]);
  const preview = new TextEncoder().encode('RIFFxxxxWEBP');
  t.mock.method(globalThis, 'fetch', async (_url, options) => new Response(options.cf ? preview : png));
  const result = await viewingImage(new URL('https://cdn.discordapp.com/attachments/example'));
  assert.equal(result.resized, true);
  assert.deepEqual(result.bytes, preview);
});

test('creation checks the owner for a new forum and routes public threads and forum posts', async t => {
  const id = '123456789012345678';
  const bot = '987654321098765432';
  const thread = '987654321098765433';
  let type = 0;
  const writes = [];
  const env = {DISCORD_BOT_TOKEN:'test', DISCORD_CLIENT_ID:bot, DB:{prepare:()=>({bind:()=>({
    all:async()=>({results:[{guild_id:id}]}), first:async()=>({channels_json:'["*"]'}), run:async()=>({})
  })})}};
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if(opts.method === 'POST') {
      writes.push(JSON.parse(opts.body));
      return Response.json({id:thread,channel_id:thread});
    }
    if(url.endsWith('/webhooks')) return Response.json([{id:bot,name:'Ashwire',type:1,user:{id:bot},token:'test'}]);
    if(url.includes('/guilds/')) return Response.json({id,owner_id:'owner'});
    return Response.json({id,type,guild_id:id});
  });
  const owner = {id:'test',owner_discord_id:'owner',name:'Vesper'};
  const args = {guild_id:id,name:'Art'};
  assert.equal((await callTool(env,{...owner,owner_discord_id:'guest'},'create_discord_forum',args)).isError,true);
  assert.equal(writes.length,0);
  await callTool(env,owner,'create_discord_forum',args);
  await callTool(env,owner,'create_discord_thread',{channel_id:id,name:'Sketches'});
  type = 15;
  await callTool(env,owner,'create_discord_forum_post',{channel_id:id,name:'Portraits',content:'Hello'});
  assert.deepEqual(writes.map(x=>x.type ?? x.thread_name),[15,11,'Portraits']);
  assert.equal(writes[2].username,'Vesper');
});
