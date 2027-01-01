const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const resultPath=path.join(__dirname,'results.json');
const result=JSON.parse(fs.readFileSync(resultPath,'utf8'));
const review=JSON.parse(fs.readFileSync(path.join(__dirname,'faithfulness-review.json'),'utf8'));
const claims=result.answers.flatMap(a=>(a.response?.answer?.claims||[]).map((c,index)=>({queryKey:a.key,index,text:c.text})));
for(const claim of claims) {
  const labels=review.claims.filter(l=>l.queryKey===claim.queryKey&&l.index===claim.index&&l.text===claim.text);
  if(labels.length!==1||typeof labels[0].supported!=='boolean') throw new Error('Missing or duplicate annotation: '+claim.queryKey+'/'+claim.index);
}
if(claims.length!==review.claims.length) throw new Error('Unexpected extra annotation');
const scorable=review.claims.filter(c=>c.scorable!==false);
const supported=scorable.filter(c=>c.supported).length;
const answered=result.answers.filter(a=>a.response?.answer?.status==='answered');
const answerable=result.answers.filter(a=>a.relevantKeys?.length);
const macro=answered.map(a=>{const rows=scorable.filter(c=>c.queryKey===a.key);return rows.length?rows.filter(c=>c.supported).length/rows.length:null;}).filter(v=>v!==null);
const contexts=answerable.flatMap(a=>{
  const call=a.modelCalls.find(c=>JSON.parse(c.request.messages[1].content).excerpts);
  if(!call)return [];
  const excerpts=JSON.parse(call.request.messages[1].content).excerpts;
  if(!excerpts.length)return [];
  const relevant=a.sourceKeys.slice(0,excerpts.length).filter(k=>a.relevantKeys.includes(k)).length;
  return [{queryKey:a.key,relevant,total:excerpts.length,score:relevant/excerpts.length}];
});
result.summary.generation={
  model:'qwen2.5:3b (local Ollama)',queries:result.answers.length,
  answerableQueries:answerable.length,answerableQueriesAnswered:answerable.filter(a=>a.response?.answer?.status==='answered').length,
  noAnswerQueries:result.answers.length-answerable.length,
  noAnswerQueriesAbstained:result.answers.filter(a=>!a.relevantKeys?.length&&a.response?.answer?.status==='insufficient').length,
  acceptedClaimObjects:claims.length,nonfactualClaimObjectsExcluded:claims.length-scorable.length,
  factualClaimStatements:scorable.length,supportedClaimStatements:supported,
  faithfulnessMicro:scorable.length?supported/scorable.length:null,
  faithfulnessMacro:macro.length?macro.reduce((a,b)=>a+b,0)/macro.length:null,
  actualGenerationDocumentContextRelevance:contexts.length?contexts.reduce((s,c)=>s+c.score,0)/contexts.length:null,
  nonemptyGenerationContexts:contexts.length,
  generationContexts:contexts,
  reviewMethod:review.methodology,
  caveat:'Small synthetic sample; an accepted substantive claim statement is the scoring unit. Unsupported conjuncts and unqualified obsolete instructions contradicted by newer supplied context fail the statement. Nonfactual markers and abstentions are excluded from faithfulness and reported separately. Faithfulness is distinct from answer completeness/correctness.'
};
result.sourceHashes=Object.fromEntries(['inboxSearch','inboxAnswer','localChat'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,'../dist/services/'+name+'.js'))).digest('hex')]));
fs.writeFileSync(resultPath,JSON.stringify(result,null,2));
console.log(JSON.stringify(result.summary,null,2));
