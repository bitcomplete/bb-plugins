import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { MIGRATIONS, Store } from "../src/store.js";

const dbs: Database.Database[] = [];
afterEach(() => { for (const db of dbs.splice(0)) db.close(); });

it("retires work queued for stages this version no longer has", () => {
  const db = new Database(":memory:"); dbs.push(db); MIGRATIONS.forEach(sql => db.exec(sql)); const s = new Store(db);
  s.enqueue("verifier" as never, "day:1", {}, 1); s.enqueue("builder", "reval", { kind: "revalidation" }, 1); s.enqueue("builder", "day:1", {}, 1);
  expect(s.retireUnknownJobs(["miner", "builder"])).toBe(2);
  expect(s.pending().map(j => j.job_key)).toEqual(["day:1"]);
});
