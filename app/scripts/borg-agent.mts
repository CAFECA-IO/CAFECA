import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { getAddress, type Hex } from "viem";
import { agentSite, PilotAgent } from "./borg-agent-client";
import { agentKey } from "./borg-agent-vault";

async function hidden(prompt: string) {
  if (!process.stdin.isTTY) throw Error("BORG_TERMINAL_REQUIRED");
  const sink = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const rl = createInterface({ input: process.stdin, output: sink, terminal: true, historySize: 0 });
  const stop = new AbortController();
  rl.once("SIGINT", () => stop.abort());
  process.stderr.write(prompt + " ");
  try { return await rl.question("", { signal: stop.signal }); }
  finally { rl.close(); process.stderr.write("\n"); }
}

async function run() {
  const [command, origin, genesis, arg, tx, ...extra] = process.argv.slice(2);
  if (!["key","pair","register","status","receipt","inbox","reply","alert"].includes(command) ||
      !genesis || extra.length || (tx && command !== "receipt") ||
      (["pair", "register", "receipt", "reply"].includes(command) && !arg) ||
      (["key", "status", "alert"].includes(command) && arg)) throw Error("BORG_USAGE");
  const site = agentSite(origin, genesis);
  const account = await agentKey(site, async fresh => {
    const value = await hidden(fresh ? "新代理密語（至少 16 個字元）" : "本機代理密語");
    if (fresh && value !== await hidden("再次輸入代理密語")) throw Error("BORG_PASSPHRASE_MISMATCH");
    return value;
  }, command === "key" || command === "pair");
  const agent = new PilotAgent(site, account);
  const record = (hash: Hex) => process.stderr.write("已簽署登記，請保留查核用交易雜湊 " + hash + "\n");
  switch (command) {
    case "key": return { address: agent.address };
    case "status": return agent.status();
    case "receipt": return agent.receipt(tx as Hex, getAddress(arg));
    case "inbox": return agent.inbox(Number(arg ?? "0"));
    case "reply": return agent.reply(await hidden("回覆內容"), arg);
    case "alert": return agent.reply(await hidden("通知內容"));
    case "register": return agent.register(getAddress(arg), JSON.parse(await hidden("請貼上完整登記資料")), record);
    case "pair": {
      const owner = getAddress(arg);
      process.stderr.write("請在網站「加入請求」核對代理 " + agent.address + "\n主人 " + owner + "\n");
      const pair = await agent.open(owner);
      return agent.register(owner, await agent.wait(pair, owner), record);
    }
  }
}

try { console.log(JSON.stringify(await run())); }
catch (error) {
  const code = error instanceof Error && /^BORG_[A-Z_]+$/.test(error.message) ? error.message : "BORG_AGENT_UNAVAILABLE";
  console.error(code, code === "BORG_USAGE" ?
    "用法見 docs/borg-operations.md，密語與登記資料請只在隱藏欄輸入。" :
    "已停止。若已印出交易雜湊，請先用 receipt 查詢，切勿重送。");
  process.exitCode = 1;
}
