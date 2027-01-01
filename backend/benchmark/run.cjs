// Local benchmark: real PostgreSQL, original search/answer code, synthetic data.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const http = require('node:http');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { performance } = require('node:perf_hooks');
const { Client } = require('pg');

const directory = __dirname;
const docker = process.env.BENCH_DOCKER || 'C:/Users/sarth/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe';
const datasetBytes = fs.readFileSync(path.join(directory, 'dataset.json'));
const dataset = JSON.parse(datasetBytes);
dataset.queries = [...dataset.queries, ...(dataset.noAnswerQueries || []).map(q => ({ ...q, relevantKeys: q.relevantKeys || [] }))];
const reportFile = path.join(directory, 'results.json');
const generate = process.argv.includes('--answers');
const quantile = (values, p) => [...values].sort((a,b) => a-b)[Math.max(0, Math.ceil(values.length*p)-1)];
const mean = values => values.length ? values.reduce((a,b) => a+b,0)/values.length : null;
const round = n => n == null ? null : Math.round(n*1000000)/1000000;
const inspect = JSON.parse(execFileSync(docker, ['inspect', 'numo-postgres'], { encoding:'utf8' }))[0];
const env = Object.fromEntries(inspect.Config.Env.map(v => { const i=v.indexOf('=');return [v.slice(0,i),v.slice(i+1)]; }));
const client = new Client({ host:'127.0.0.1', port:5432, user:env.POSTGRES_USER, password:env.POSTGRES_PASSWORD, database:env.POSTGRES_DB });
const schema = 'numo_benchmark_' + crypto.randomBytes(8).toString('hex');
const ids = new Map();
const keys = new Map();
const captures = [];
let proxy;
let generationQuery;
const result = {
  startedAt:new Date().toISOString(), datasetSha256:crypto.createHash('sha256').update(datasetBytes).digest('hex'),
  methodology:{
    dataset:'Fixed agent-authored synthetic mailbox and relevance labels; not independent human labels or a production dataset; no tuning after measurement.',
    retrieval:'Unmodified searchInbox() on raw queries; no LLM query rewrite in retrieval scores.',
    precisionAt6:'relevant documents in first six / 6 (missing slots count as irrelevant)',
    recallAt6:'relevant documents in first six / all labeled relevant documents; excludes no-answer queries',
    mrrAt6:'reciprocal first relevant rank within six, else zero; excludes no-answer queries',
    contextRelevance:'Per-query relevant document excerpts / actual returned excerpts among first six; separate empty-context count. Binary document-level labels, not Ragas or semantic sentence grading.',
    latency:'searchInbox only; PostgreSQL network roundtrip + parsing/ranking/excerpt extraction; excludes model, HTTP and UI; serial warm runs.',
    answers:'Unmodified askYana with real local qwen2.5:3b through Docker HTTP relay; generation durations include relay overhead. Faithfulness must be annotated separately; never inferred from quote presence.'
  },
  environment:{ node:process.version, os:os.platform()+' '+os.release(),cpu:os.cpus()[0]?.model,logicalCpus:os.cpus().length,totalRamGiB:round(os.totalmem()/2**30) },
  sourceHashes:Object.fromEntries(['inboxSearch','inboxAnswer','localChat'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(directory,'../dist/services/'+name+'.js'))).digest('hex')])),
  queries:[],answers:[],
};
function save() { fs.writeFileSync(reportFile,JSON.stringify(result,null,2)); }
async function account(name,email,index) {
  const row=await client.query('INSERT INTO users(phone,email,display_name) VALUES($1,$2,$3) RETURNING id',[String(9000000000+index),email,name]);
  return row.rows[0].id;
}
async function bridge(body) {
  return new Promise((resolve,reject) => {
    const code = "let text='';process.stdin.on('data',v=>text+=v);process.stdin.on('end',async()=>{try{const r=await fetch('http://ollama:11434/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:text});const t=await r.text();process.stdout.write(JSON.stringify({status:r.status,body:t}));}catch(e){console.error(e.message);process.exitCode=1}})";
    const child=spawn(docker,['exec','-i','numo-backend','node','-e',code],{windowsHide:true});
    let out='',err='';
    child.stdout.on('data',v=>out+=v); child.stderr.on('data',v=>err+=v); child.on('error',reject);
    const timer=setTimeout(()=>{ child.kill();reject(new Error('Docker model relay timeout')); },115000);
    child.on('close',status=>{clearTimeout(timer);if(status!==0) return reject(new Error(err||'Docker relay failed'));try{resolve(JSON.parse(out));}catch(e){reject(e)}});
    child.stdin.on('error',()=>{});child.stdin.end(body);
  });
}
async function main() {
  await client.connect();
  result.environment.postgres=(await client.query('SELECT version() AS v')).rows[0].v;
  await client.query('BEGIN');
  try {
    await client.query('CREATE SCHEMA '+schema);
    await client.query('SET LOCAL search_path TO '+schema+', public');
    await client.query(fs.readFileSync(path.join(directory,'../src/db/init.sql'),'utf8'));
    const ownerEmail='reader@benchmark.test';
    const owner=await account('Benchmark Reader',ownerEmail,1);
    const foreignEmail='other@benchmark.test';
    await account('Other Reader',foreignEmail,2);
    const senders=new Map();let senderIndex=10;
    for(const email of dataset.emails) {
      if(!senders.has(email.senderEmail)) senders.set(email.senderEmail,await account(email.senderName,email.senderEmail,senderIndex++));
      const hash=crypto.createHash('sha256').update(email.key).digest('hex');
      const id=[hash.slice(0,8),hash.slice(8,12),hash.slice(12,16),hash.slice(16,20),hash.slice(20,32)].join('-');
      ids.set(email.key,id);keys.set(id,email.key);
      await client.query('INSERT INTO emails(id,sender_id,sender_email,subject,body,created_at,is_spam,is_trash,is_draft) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [id,senders.get(email.senderEmail),email.senderEmail,email.subject,email.body,email.date,!!email.isSpam,!!email.isTrash,!!email.isDraft]);
      await client.query('INSERT INTO email_recipients(email_id,recipient_email,is_read,is_urgent) VALUES($1,$2,$3,$4)',
        [id,email.foreign?foreignEmail:ownerEmail,!!email.isRead,!!email.isUrgent]);
    }
    for(const q of dataset.queries) for(const key of q.relevantKeys) {
      if(!ids.has(key)) throw new Error('Unknown relevance key '+key);
      const e=dataset.emails.find(e=>e.key===key);
      if(e.foreign||e.isSpam||e.isTrash||e.isDraft) throw new Error('Ineligible relevance key '+key);
    }
    // Replace only the database connection. Search and answer logic are unchanged.
    require('../dist/config/database').default=client;
    const {searchInbox}=require('../dist/services/inboxSearch');
    const {askYana}=require('../dist/services/inboxAnswer');
    const query=q=>searchInbox(q.text,q.timeZone||'UTC',owner,ownerEmail);
    for(const q of dataset.queries.slice(0,5)) await query(q);
    const timings=[];
    for(const q of dataset.queries) {
      const found=await query(q);const top=found.sources.slice(0,6).map(s=>keys.get(s.id));
      const expected=new Set(q.relevantKeys);const hits=top.filter(k=>expected.has(k)).length;
      const rank=top.findIndex(k=>expected.has(k))+1;
      const row={key:q.key,text:q.text,category:q.category,relevantKeys:q.relevantKeys,retrievedKeys:found.sources.map(s=>keys.get(s.id)),
        precisionAt6:hits/6,recallAt6:expected.size?hits/expected.size:null,mrrAt6:expected.size?(rank?1/rank:0):null,
        contextRelevance:top.length?hits/top.length:null,
        excerpts:found.sources.slice(0,6).map(s=>({key:keys.get(s.id),subject:s.subject,excerpt:s.excerpt})),latencyMs:[]};
      result.queries.push(row);
    }
    // Rotate query order across 10 serial repetitions, after warmup.
    for(let repeat=0;repeat<10;repeat++) for(let i=0;i<dataset.queries.length;i++) {
      const j=(i+repeat)%dataset.queries.length;const start=performance.now();await query(dataset.queries[j]);
      const elapsed=performance.now()-start;timings.push(elapsed);result.queries[j].latencyMs.push(round(elapsed));
    }
    const answerable=result.queries.filter(q=>q.relevantKeys.length);
    const noAnswer=result.queries.filter(q=>!q.relevantKeys.length);
    result.summary={emails:dataset.emails.length,queries:dataset.queries.length,answerableQueries:answerable.length,noAnswerQueries:noAnswer.length,
      recallAt6:round(mean(answerable.map(q=>q.recallAt6))),precisionAt6:round(mean(answerable.map(q=>q.precisionAt6))),
      mrrAt6:round(mean(answerable.map(q=>q.mrrAt6))),
      contextRelevance:round(mean(answerable.filter(q=>q.contextRelevance!==null).map(q=>q.contextRelevance))),
      answerableQueriesWithEmptyContext:answerable.filter(q=>q.contextRelevance===null).length,
      noAnswerCorrectEmpty: noAnswer.filter(q=>!q.retrievedKeys.length).length,
      latency:{runs:timings.length,p50Ms:round(quantile(timings,.5)),p95Ms:round(quantile(timings,.95)),p99Ms:round(quantile(timings,.99))}};
    save();console.log('RETRIEVAL '+JSON.stringify(result.summary));
    if(generate) {
      proxy=http.createServer(async(req,res)=>{
        const chunks=[];for await(const chunk of req) chunks.push(chunk);const raw=Buffer.concat(chunks).toString();
        const request=JSON.parse(raw);const started=performance.now();
        try{const reply=await bridge(raw);captures.push({queryKey:generationQuery,request,response:JSON.parse(reply.body),durationMs:round(performance.now()-started)});res.writeHead(reply.status,{'Content-Type':'application/json'});res.end(reply.body);}
        catch(e){captures.push({queryKey:generationQuery,request,error:e.message});res.writeHead(502);res.end('{}');}
      }).listen(0,'127.0.0.1');
      await once(proxy,'listening');
      process.env.OLLAMA_BASE_URL='http://127.0.0.1:'+proxy.address().port;
      process.env.OLLAMA_MODEL='qwen2.5:3b';
      // Freeze subset independently of measured search success: one query from
      // each of the first twelve four-query topic groups, rotating position.
      const selected=[...[0,5,10,15,16,21,26,31,32,37,42,47].map(i=>dataset.queries[i]),...dataset.queries.filter(q=>!q.relevantKeys.length).slice(0,3)];
      result.generationSubsetKeys=selected.map(q=>q.key);save();
      for(const q of selected) {
        generationQuery=q.key;const start=performance.now();const before=captures.length;
        try {
          const response=await askYana(q.text,q.timeZone||'UTC',owner,ownerEmail,[],new AbortController().signal);
          result.answers.push({key:q.key,text:q.text,relevantKeys:q.relevantKeys,durationMs:round(performance.now()-start),
            response,sourceKeys:response.sources.map(s=>keys.get(s.id)),modelCalls:captures.slice(before)});
          console.log('ANSWER '+q.key+' '+response.answer?.status+' '+Math.round(performance.now()-start)+'ms');
        }catch(e){result.answers.push({key:q.key,error:e.message,modelCalls:captures.slice(before)});console.log('ANSWER ERROR '+q.key+' '+e.message);}
        save();
      }
    }
  } finally {
    await client.query('ROLLBACK');
    await client.end();
    if(proxy) await new Promise(resolve=>proxy.close(resolve));
    result.finishedAt=new Date().toISOString();result.databaseCleanup='Transaction rolled back; benchmark schema and synthetic records were not committed.';save();
  }
}
main().catch(e=>{result.error=e.message;save();console.error(e);process.exitCode=1});
