import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Store } from "../src/store.js";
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
      await expect(harness.behavior.callRpc("setExecution",{expectedRevision:initial.revision,selection:{...selection,model:"stale"}})).rejects.toThrow("Configuration changed");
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
