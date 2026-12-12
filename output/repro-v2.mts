// Copiar en apps/api/tests/ de la base o v2. Solo PostgreSQL local de pruebas.
import { fixture } from "./fixture.ts";
import { catalog } from "../src/domain/catalog.ts";
import { existsSync } from "node:fs";
if (new URL(process.env.TEST_DATABASE_URL!).hostname !== "127.0.0.1") throw Error("Se requiere una base local aislada");
const v2 = existsSync(new URL("../src/adapters/inference-metrics.ts", import.meta.url));
const models = catalog(19_770_000n, 1_200_000n, {secondaryModel: {id:"other", upstream:"secondary-test"}});
const usage = {prompt_tokens:70,completion_tokens:10};
const choices = [{index:0,message:{role:"assistant",content:"ok"},finish_reason:"stop"}];
const headers = {"Content-Type":"text/event-stream"};
const cases = [
  ["messages_other", "messages", false, () => Response.json({choices,usage})],
  ["empty_json", "chat/completions", false, () => Response.json({choices:[],usage})],
  ["invalid_json_choices", "chat/completions", false, () => Response.json({choices:[{}],usage})],
  ...["chat/completions","messages","responses"].map(route => ["usage_only", route, true, () =>
    new Response("data: "+ JSON.stringify({choices:[],usage})+"\n\ndata: [DONE]\n\n",{headers})]),
  ["invalid_large","chat/completions",false,()=>new Response("x".repeat(270000),{headers:{"Content-Type":"application/json"}})],
  ["done_only","chat/completions",true,()=>new Response("data: [DONE]\n\n",{headers})],
  ["wrong_format","chat/completions",true,()=>Response.json({choices,usage})],
] as const;
for(const [label, route, stream, answer] of cases) {
  const attempts:any[] = [], requests:any[] = [];
  const f=await fixture(false,undefined,undefined,{models,harness:{inferenceMetrics:{
    record:(r:any)=>attempts.push(r), recordRequest:(r:any)=>requests.push(r)
  }}} as any);
  try {
    const user=await f.session();
    await f.seed(user.id,10_000_000n);
    await f.store.updateRouting(user.id,"manual");
    f.state.onChatCompletion=answer as ()=>Response;
    const model=label==="messages_other" ? "other" : models[0]!.public.id;
    const response=await fetch(f.url+"/v1/"+route,{method:"POST",headers:{...user.headers,"Content-Type":"application/json"},
      body:JSON.stringify({model,stream,...(route==="responses" ? {input:"hola"} : {messages:[{role:"user",content:"hola"}],max_tokens:128})})});
    await response.text();
    const { rows } = await f.store.pool.query("select model_id, cost_mxn_micros from usage_logs where account_id=$1",[user.id]);
    const a=attempts.at(-1), r=requests.at(-1);
    const verified=r?.outcome==="ok" && a?.outcome==="ok" && a?.inspection==="valid";
    console.log(JSON.stringify({version:v2?"v2":"base",label,route,status:response.status,upstream:f.state.upstreamModels,rows,
      ...(v2?{attempts:attempts.length,request:r?.outcome,attempt:a?.outcome,inspection:a?.inspection,verified}: {})}));
  } finally { await f.close(); }
}
if(v2) {
  const {PostgresInferenceMetrics}=await import("../src/adapters/inference-metrics.ts");
  let unlock!:()=>void;
  const pause=new Promise<void>(resolve=>unlock=resolve);
  const sink=new PostgresInferenceMetrics({query:()=>pause} as any);
  sink.record({ordinal:1} as any);
  await Promise.resolve();
  unlock();
  await Promise.resolve();
  sink.record({ordinal:2} as any);
  await new Promise(resolve=>setImmediate(resolve));
  console.log(JSON.stringify({label:"shutdown_between_batches",...await sink.close()}));
}
