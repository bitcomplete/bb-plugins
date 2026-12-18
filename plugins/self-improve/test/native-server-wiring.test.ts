import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MIGRATIONS, Store } from "../src/store.js";
import { dataDirectory } from "../src/exports.js";
import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost, makeMessageDispatchHookContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.js";
import { defaultConfig } from "../src/config.js";
import type { DashboardData } from "../src/ui/types.js";

describe("BB-native server wiring", () => {
  it("keeps startup and owner ledgers available before execution is configured", async () => {
    const {bb,harness}=createFakePluginHost({pluginId:"self-improve"});
    try {
      await plugin(bb);
      const data=await harness.behavior.callRpc("dashboard",{}) as DashboardData;
      // Setup steps belong to Get started, not to the issues list.
      expect(data.health.issues).toEqual([]); expect(data.setup).toMatchObject({worker:false,model:false});
      expect(data.usage.total).toMatchObject({agentSessions:0,chats:0,tokens:0,costs:[]});
      expect(harness.inspection.registrations.services.map(service=>service.name).sort()).toEqual(["builder","inventor","miner","problem-ranker","scout","solution-ranker"]);
      const result=await harness.behavior.callRpc("createObjective",{requestId:"owner-objective",kind:"problem",title:"Keep useful history",description:"Retries should preserve the original request",priority:"normal"});
      expect(result).toHaveProperty("id");
      expect((await harness.behavior.runCli(["doctor"])).exitCode).toBe(0);
    } finally { await harness.lifecycle.dispose(); }
  });

  it("names the broken setting and lets the CLI repair it", async () => {
    const {bb,harness}=createFakePluginHost({pluginId:"self-improve",settings:{config:JSON.stringify({...defaultConfig(),concurrency:0})}});
    try {
      await plugin(bb);
      const data=await harness.behavior.callRpc("dashboard",{}) as DashboardData;
      expect(data.health.issues[0]).toMatch(/^Invalid configuration at concurrency/);
      const repaired=await harness.behavior.runCli(["config","--set","concurrency=2"]);
      expect(repaired.exitCode).toBe(0); expect(JSON.parse(repaired.stdout!).concurrency).toBe(2);
      expect((await harness.behavior.callRpc("dashboard",{}) as DashboardData).health.issues).toEqual([]);
      expect(JSON.parse((await harness.behavior.runCli(["config","--set","autoApply=false"])).stdout!).autoApply).toBe(false);
    } finally { await harness.lifecycle.dispose(); }
  });

  it("lists improvements from the CLI and refuses to change one that doesn't exist", async () => {
    const {bb,harness}=createFakePluginHost({pluginId:"self-improve"});
    try {
      await plugin(bb);
      expect(JSON.parse((await harness.behavior.runCli(["improvements"])).stdout!)).toEqual({autoApply:true,applied:[]});
      expect((await harness.behavior.runCli(["improvements","--disable","missing"])).exitCode).not.toBe(0);
    } finally { await harness.lifecycle.dispose(); }
  });

  it("forks a built-in plugin in a coding thread that reports back, and leaves publishing to the owner", async () => {
    const config={...defaultConfig(),providerId:"codex",model:"m",projectId:"project",environmentId:"environment"};
    const threads=new Map<string,ReturnType<typeof makeThreadResponse>>();
    let dispatch: ReturnType<typeof createFakePluginHost>["harness"]["inspection"]["registrations"]["hooks"]["message.dispatch"];
    const decisions:string[]=[];
    const spawn=vi.fn(async(input:any)=>{
      const thread=makeThreadResponse({id:"fork-thread",originPluginId:"self-improve",projectId:input.projectId,environmentId:input.environment.environmentId,providerId:input.providerId});
      threads.set(thread.id,thread);
      const decision=await dispatch!(makeMessageDispatchHookContext({thread,originPluginId:"self-improve",initiator:"agent",senderThreadId:null,input:{text:input.prompt,blocks:[{type:"text",text:input.prompt,mentions:[]}]},requestedExecution:{providerId:input.providerId,model:input.model,permissionMode:input.permissionMode,reasoningLevel:null,serviceTier:null}}));
      decisions.push(decision.action);return thread;
    });
    const send=vi.fn(async()=>({delivery:"sent",ok:true}));
    const {bb,harness}=createFakePluginHost({pluginId:"self-improve",settings:{config:JSON.stringify(config)},sdk:{
      threads:{spawn,send,get:async({threadId}:{threadId:string})=>threads.get(threadId)!,list:async()=>[],getPluginMetadata:async()=>({selfImproveForkId:new Store(bb.storage.database()).list<{id:string}>("plugin-forks")[0]?.id})},
      plugins:{list:async()=>[{id:"bb--drafts",source:"builtin:drafts",resolvedSource:{kind:"builtin"}}]},
      system:{version:async()=>({currentVersion:"0.50.1",currentCommit:"abc1234"})},
    } as any});
    try {
      await plugin(bb);dispatch=harness.inspection.registrations.hooks["message.dispatch"];
      const store=new Store(bb.storage.database());
      store.put("problems","p-drafts",{id:"p-drafts",aliases:[],category:"drafts",status:"open",causes:[{id:"c",text:"Drafts plugin drops text on reload"}],symptoms:[{id:"s",causeId:"c",text:"Draft lost"}],solutionIds:[],createdAtMs:1,location:{kind:"plugin",name:"bb--drafts"}});
      const report=await harness.behavior.callRpc("problemReport",{problemId:"p-drafts"}) as {builtin:unknown};
      expect(report.builtin).toEqual({id:"bb--drafts",name:"drafts"});
      const started=await harness.behavior.callRpc("forkPlugin",{problemId:"p-drafts"}) as {threadId:string};
      expect(started.threadId).toBe("fork-thread"); expect(decisions).toEqual(["proceed"]);
      expect(spawn.mock.calls[0]![0].prompt).toContain("abc1234");
      await expect(harness.behavior.callRpc("chooseForkOutcome",{forkId:(await harness.behavior.callRpc("dashboard",{}) as DashboardData).forks![0]!.id,choice:"keep"})).rejects.toThrow(/checks pass/);
      await harness.behavior.callAgentTool("self_improve_fork_report",{outcome:"passed",summary:"Kept drafts on reload",checks:"npm test ok",forkPath:"/w/forks/drafts"},{threadId:"fork-thread"});
      const fork=(await harness.behavior.callRpc("dashboard",{}) as DashboardData).forks![0]!;
      expect(fork).toMatchObject({state:"passed",absolutePath:"/w/forks/drafts",builtinChanged:false});
      await harness.behavior.callRpc("chooseForkOutcome",{forkId:fork.id,choice:"upstream-pr"});
      expect(send).toHaveBeenCalledTimes(1); expect(JSON.stringify(send.mock.calls[0])).toContain("Do not push");
    } finally { await harness.lifecycle.dispose(); }
  });

  it("reads and saves settings section by section, keeping secrets out of the response", async () => {
    const {bb,harness}=createFakePluginHost({pluginId:"self-improve"});
    try {
      await plugin(bb);
      let view=await harness.behavior.callRpc("getSettings",{}) as any;
      expect(view).toMatchObject({scheduled:false,dairTokenSet:false,testCases:{cases:[],error:null}}); expect(view.config.concurrency).toBe(3);
      view=await harness.behavior.callRpc("saveSettings",{expectedRevision:view.revision,patch:{concurrency:5,redactedNames:["Acme"]}});
      expect(view.config).toMatchObject({concurrency:5,redactedNames:["Acme"]});
      await expect(harness.behavior.callRpc("saveSettings",{expectedRevision:"stale",patch:{concurrency:2}})).rejects.toThrow(/changed somewhere else/);
      await expect(harness.behavior.callRpc("saveSettings",{expectedRevision:view.revision,patch:{concurrency:0}})).rejects.toThrow(/at concurrency/);
      view=await harness.behavior.callRpc("setScheduled",{enabled:true}); expect(view.scheduled).toBe(true);
      view=await harness.behavior.callRpc("saveTestCases",{cases:[{input:"Retry it",expected:"Retried",group:"Retries"},{input:"Run store tests",expected:"npx vitest run test/store.test.ts"}]});
      expect(view.testCases.cases).toEqual([{input:"Retry it",expected:"Retried",group:"retries"},{input:"Run store tests",expected:"npx vitest run test/store.test.ts",group:"case-2"}]);
      await expect(harness.behavior.callRpc("saveTestCases",{cases:[{input:"a",expected:"x"},{input:" A ",expected:"y"}]})).rejects.toThrow(/same input/);
      view=await harness.behavior.callRpc("setDairToken",{token:"secret-token"});
      expect(view.dairTokenSet).toBe(true); expect(JSON.stringify(view)).not.toContain("secret-token");
    } finally { await harness.lifecycle.dispose(); }
  });

  it("picks up its settings again after BB removes and reinstalls it, since the database survives", async () => {
    const config={...defaultConfig(),concurrency:6,redactedNames:["Acme"]};
    const first=createFakePluginHost({pluginId:"self-improve",settings:{config:JSON.stringify(config),enabled:true,evaluationSuite:'{"id":"x"}'}});
    let copy:unknown;
    try { await plugin(first.bb); copy=new Store(first.bb.storage.database()).get("settings-copy","latest"); } finally { await first.harness.lifecycle.dispose(); }
    expect(copy).toMatchObject({enabled:true,evaluationSuite:'{"id":"x"}'});
    // A reinstall: same database, settings back at their defaults.
    const second=createFakePluginHost({pluginId:"self-improve"});
    try {
      const db=second.bb.storage.database(); second.bb.storage.migrate(db,MIGRATIONS); new Store(db).put("settings-copy","latest",copy);
      await plugin(second.bb);
      expect(JSON.parse((await second.harness.behavior.runCli(["config"])).stdout!)).toMatchObject({concurrency:6,redactedNames:["Acme"]});
      expect((await second.harness.behavior.callRpc("dashboard",{}) as DashboardData).health.enabled).toBe(true);
    } finally { await second.harness.lifecycle.dispose(); }
  });

  it("doesn't bring back old settings you reset on purpose", async () => {
    const {bb,harness}=createFakePluginHost({pluginId:"self-improve",settings:{config:JSON.stringify({...defaultConfig(),concurrency:6})}});
    try {
      await plugin(bb);
      await harness.behavior.runCli(["config","--value",JSON.stringify(defaultConfig())]);
      expect(new Store(bb.storage.database()).get<{config:string}>("settings-copy","latest")!.config).toContain('"concurrency": 3');
    } finally { await harness.lifecycle.dispose(); }
  });

  it("saves a coherent host picker selection without replacing unrelated configuration",async()=>{
    const config={...defaultConfig(),providerId:"codex",model:"original",projectId:"project",environmentId:"environment",concurrency:7};
    const {bb,harness}=createFakePluginHost({pluginId:"self-improve",settings:{config:JSON.stringify(config)}});
    try {
      await plugin(bb);
      const initial=await harness.behavior.callRpc("getExecution",{}) as {revision:string};
      const selection={providerId:"claude-code",model:"chosen-model",permissionMode:"auto",reasoningLevel:"high",projectId:"project",environmentId:"environment"};
      const saved=await harness.behavior.callRpc("setExecution",{expectedRevision:initial.revision,selection});
      expect(saved).toMatchObject({selection:{providerId:"claude-code",model:"chosen-model",reasoningLevel:"high"},permissionMode:"auto"});
      const publicConfig=JSON.parse((await harness.behavior.runCli(["config"])).stdout!);expect(publicConfig.concurrency).toBe(7);
      await expect(harness.behavior.callRpc("setExecution",{expectedRevision:initial.revision,selection:{...selection,model:"stale"}})).rejects.toThrow("changed somewhere else");
      expect((await harness.behavior.callRpc("getExecution",{}))).toMatchObject({selection:{model:"chosen-model"}});
    } finally {await harness.lifecycle.dispose();}
  });

  it.each(["codex","claude-code"])("opens scoped native chat and accounts its admission through %s", async providerId => {
    const config={...defaultConfig(),providerId,model:"owner-selected",projectId:"project",environmentId:"environment"};
    const threads=new Map<string,ReturnType<typeof makeThreadResponse>>(),metadata=new Map<string,Record<string,unknown>>();
    const events:any[]=[];
    let dispatch: ReturnType<typeof createFakePluginHost>["harness"]["inspection"]["registrations"]["hooks"]["message.dispatch"];
    const spawn=vi.fn(async(input:any)=>{
      const thread=makeThreadResponse({id:`native-${threads.size+1}`,originPluginId:"self-improve",projectId:input.projectId,environmentId:input.environment.environmentId,providerId:input.providerId});
      threads.set(thread.id,thread);metadata.set(thread.id,input.pluginMetadata);
      const decision=await dispatch!(makeMessageDispatchHookContext({thread,originPluginId:"self-improve",initiator:"agent",senderThreadId:null,input:{text:input.prompt,blocks:[{type:"text",text:input.prompt,mentions:[]}]},requestedExecution:{providerId:input.providerId,model:input.model,permissionMode:input.permissionMode,reasoningLevel:input.reasoningLevel??null,serviceTier:input.serviceTier??null}}));
      expect(decision.action).toBe("proceed");return thread;
    });
    const {bb,harness}=createFakePluginHost({pluginId:"self-improve",settings:{config:JSON.stringify(config)},sdk:{threads:{spawn,get:async({threadId})=>threads.get(threadId)!,getPluginMetadata:async({threadId})=>metadata.get(threadId)??{},list:async()=>[],events:{list:async({types,afterSeq,limit})=>events.filter(row=>types?.includes(row.type)&&row.seq>Number(afterSeq??-1)).slice(0,Number(limit??100))}}}});
    try {
      await plugin(bb);dispatch=harness.inspection.registrations.hooks["message.dispatch"];
      const created=await harness.behavior.callRpc("createObjective",{requestId:"owner-objective",kind:"problem",title:"Retry behavior",description:"Inspect retry history",priority:"normal"}) as {id:string};
      const chat=await harness.behavior.callRpc("startChat",{kind:"problem",id:created.id,projectId:"project"}) as {threadId:string};
      expect(spawn).toHaveBeenCalledTimes(1);expect(spawn.mock.calls[0]![0]).toMatchObject({providerId,model:"owner-selected",permissionMode:"accept-edits",environment:{type:"reuse",environmentId:"environment"}});
      await harness.behavior.callAgentTool("self_improve_edit",{kind:"problem",id:created.id,expectedVersion:1,label:"retries",reason:"Clarify the problem category"},{threadId:chat.threadId});
      const data=await harness.behavior.callRpc("dashboard",{}) as DashboardData;
      expect(data.problems[0]!.category).toBe("retries");
      expect(data.usage.total).toMatchObject({chats:1,costs:[],unreported:1});
      const costs=JSON.parse((await harness.behavior.runCli(["costs"])).stdout!);
      expect(costs.total).toMatchObject({chats:1});
      await harness.behavior.runSchedule("native-execution-reconciliation");
      const signals=harness.inspection.realtimeSignals.length;
      events.push({id:"late-cost",seq:1,type:"thread/contextWindowUsage/updated",threadId:chat.threadId,createdAt:Date.now(),scope:{kind:"thread"},data:{providerThreadId:"provider-session",contextWindowUsage:{cost:{amount:2,currency:"USD"}}}});
      await harness.behavior.runSchedule("native-execution-reconciliation");
      expect(harness.inspection.realtimeSignals.length).toBeGreaterThan(signals);
      const refreshed=await harness.behavior.callRpc("dashboard",{}) as DashboardData;
      expect(refreshed.usage.total.costs).toEqual([{currency:"USD",micros:2_000_000}]);
      const directory=dataDirectory(new Store(bb.storage.database()));
      await vi.waitFor(async()=>expect(JSON.parse(await readFile(join(directory,"usage.json"),"utf8")).costs).toEqual([{currency:"USD",micros:2_000_000}]));
    } finally { await harness.lifecycle.dispose(); }
  });
});
