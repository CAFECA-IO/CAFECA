import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { sign } from "node:crypto";
import { folder, member, pair } from "@/test/migration";
import { p256 } from "@noble/curves/p256";
import type { Store } from "../store";
import { candidate, change, checkSlot, commit, controlFor, ensureVolume, frozen, readControl } from "./control";
import { initial, origin, pairFor, sha, ticket, type Report, type Summary } from "./model";
import { authenticate, bounded, envelope, peer, seal, signed, unseal } from "./transport";

const digest = sha("final");
const chain = {
  height: 109000,
  hash: "0x" + sha("block"),
  historyBase: 0,
  startBlock: 235,
  events: 2,
  digest: sha("events"),
  codes: 21,
  links: 26,
};
const report: Report = { kind: "final", digest, at: Date.now(), summary: { contracts: 21 } as Summary, chain };

test("限定 production 專案、環境、網域、角色、配對有效期，拒絕用 staging 接收", () => {
  const { targetEnv, source, target } = pair();
  assert.equal(initial(source).binding, initial(target).binding);
  for (const override of [
    { CALOUD_ENV: "verify" },
    { CALOUD_ENV: "staging" },
    { CAFECA_MIGRATION_PROJECT: ticket() },
    { PUBLIC_ORIGIN: "https://elsewhere.invalid" },
    { CALOUD_ORIGIN: "https://elsewhere.invalid" },
    { CAFECA_BORG_NODE: "0" },
  ])
    assert.throws(() => pairFor({ ...targetEnv, ...override }), /WRONG_ENVIRONMENT/);
  assert.throws(() => pairFor(targetEnv, source.expires), /PAIR_EXPIRED/);
  assert.throws(() => pairFor({ ...targetEnv, CAFECA_MIGRATION_PAIR: "" }), /PAIR_REQUIRED/);
  assert.throws(() => pairFor({ ...targetEnv, CAFECA_MIGRATION_ROLE: "source" }), /WRONG_ORIGIN/);
});

test("簽章區隔管理程序與對端，拒絕跨端、修改、過期及超出長度的請求", async () => {
  const { source, target, privateKey } = pair();
  const req = envelope(target, "receive", 3, "ok");
  const body = signed(source, req);
  assert.deepEqual(authenticate(target, body, false), req);
  assert.throws(() => authenticate(source, body, false), /UNAUTHENTICATED/);
  assert.throws(() => authenticate(target, body, true), /UNAUTHENTICATED/);
  assert.throws(() => authenticate(target, { ...body, data: body.data + " " }, false), /UNAUTHENTICATED/);
  const cmd = { ...body, auth: sign(null, Buffer.from(body.data), privateKey).toString("base64url") };
  assert.deepEqual(authenticate(target, cmd, true), req);
  assert.throws(() => authenticate(target, cmd, false), /UNAUTHENTICATED/);
  assert.throws(() => authenticate(target, cmd, true, req.at + 61_000), /INVALID_ENVELOPE/);
  await assert.rejects(bounded(new Response("x".repeat(1025)).body, 1024), /SIZE_LIMIT/);
  const result = await peer(target, "manifest", "test", 4, 128, async (url, init) => {
    assert.equal(url, origin + "/api/migration/peer");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.credentials, "omit");
    const body = JSON.parse(String(init?.body));
    assert.equal(authenticate(source, body, false).payload, "test");
    return new Response(await seal(source, "response/" + sha(body.data), Buffer.from("test reply")));
  });
  assert.equal(result, "test reply");
});

test("控制卷以 revision 排他，同請求冪等，變造控制卷或遺失控制卷時持續停寫", () => {
  const dir = folder();
  const { source } = pair();
  const c = change("freeze", "abc", 0);
  const s = commit(
    source,
    c,
    (v) => {
      v.phase = "FREEZING";
    },
    dir,
  );
  assert.equal(frozen(dir), true);
  assert.equal(commit(source, c, () => assert.fail(), dir).revision, s.revision);
  assert.throws(() => commit(source, change("freeze", "abc", 0), () => {}, dir), /STALE_REVISION/);
  assert.throws(() => commit(source, change("other", "abc", 0, c.request), () => {}, dir), /REQUEST_CONFLICT/);
  assert.throws(() => commit(pair().source, change("freeze", "abc", 1), () => {}, dir), /JOB_CONFLICT/);
  const file = join(dir.control, "current.json");
  const text = readFileSync(file, "utf8");
  writeFileSync(file, text.replace("FREEZING", "PREPARED"));
  assert.throws(() => readControl(dir), /INVALID_CONTROL/);
  assert.equal(frozen(dir), true);
  renameSync(file, file + ".lost");
  assert.equal(frozen(dir), true);
  assert.throws(() => commit(source, c, () => {}, dir), /WRONG_VOLUME/);
});

test("最終驗收回執只接受本次快照及完整鏈歷史，重複送達不改變版本", async () => {
  const { peerAction } = await import("./workflow");
  const dir = folder();
  const { source } = pair();
  const start = commit(
    source,
    change("export", "worker", 0),
    (s) => {
      s.phase = "TRANSFERRING";
      s.report = { ...report, chain: undefined };
    },
    dir,
  );
  const req = envelope(source, "receipt", start.revision, JSON.stringify(report));
  const send = (body: unknown) => peerAction(source, { ...req, payload: JSON.stringify(body) }, () => assert.fail(), dir);
  await assert.rejects(send({ ...report, chain: { ...chain, historyBase: 100800 } }), /RECEIPT_MISMATCH/);
  await assert.rejects(send({ ...report, digest: sha("wrong") }), /RECEIPT_MISMATCH/);
  assert.equal(await send(report), "ok");
  assert.equal(await send(report), "ok");
  assert.equal(readControl(dir)?.phase, "VERIFIED");
  assert.equal(readControl(dir)?.revision, 2);
  assert.ok(frozen(dir));
});

test("未撤除舊治理權不簽發新接管憑證，歷史已停寫的作業仍可取回原憑證且不再允許回切", async () => {
  const { operator } = await import("./operator");
  const { source, target } = pair();
  const dir = folder();
  const start = commit(
    source,
    change("receipt", "peer", 0),
    (s) => {
      s.epoch = 1;
      s.phase = "VERIFIED";
      s.report = report;
      s.sealedAt = Date.now();
    },
    dir,
  );
  const route = await seal(
    target,
    "route",
    Buffer.from(
      JSON.stringify({
        id: source.id,
        digest,
        at: Date.now(),
        adminProofAt: Date.now(),
        userProofAt: Date.now(),
      }),
    ),
  );
  const request = (action: string, revision: number, token = route) =>
    envelope(
      source,
      action,
      revision,
      JSON.stringify({ confirm: action, hostname: "cafeca.io", digest, originalRoute: true, route: token }),
    );
  const release = request("release", start.revision);
  await assert.rejects(
    operator(source, request("release", start.revision, "broken"), () => {}, dir),
    /INVALID_PACKAGE/,
  );
  await assert.rejects(operator(source, release, () => assert.fail(), dir), /GOVERNANCE_IMMUTABLE/);
  assert.equal(readControl(dir)?.phase, "VERIFIED");
  assert.equal(readControl(dir)?.release, undefined);
  // Info: (20261222 - Luphia) 模擬升級前已交出的既有憑證，禁止靠重試製造第二份或讓原站重新接管。
  const original = await seal(source, "release", Buffer.from(JSON.stringify({ id: source.id, digest, epoch: 2, at: Date.now() })));
  commit(source, change("release", "operator", start.revision), (s) => {
    s.epoch = 2;
    s.phase = "RELEASED";
    s.release = original;
  }, dir);
  const result = await operator(source, request("release", 2), () => assert.fail(), dir);
  assert.ok("grant" in result && result.grant === original);
  assert.equal(result.phase, "RELEASED");
  assert.equal(frozen(dir), true);
  assert.ok("grant" in result && result.grant);
  const grant = JSON.parse((await unseal(target, "release", result.grant)).toString());
  assert.equal(grant.epoch, 2);
  assert.equal(grant.digest, digest);
  const second = await operator(source, request("release", 2), () => assert.fail(), dir);
  assert.ok("grant" in second && second.grant === result.grant);
  await assert.rejects(
    operator(source, request("abort", 2), () => assert.fail(), dir),
    /WRONG_PHASE/,
  );
  assert.equal(readControl(dir)?.revision, 2);
  assert.equal(frozen(dir), true);
  const previous = folder();
  commit(
    source,
    change("receipt", "peer", 0),
    (s) => {
      s.phase = "VERIFIED";
      s.report = report;
    },
    previous,
  );
  await assert.rejects(
    operator(source, release, () => assert.fail(), previous),
    /SOURCE_NOT_FENCED/,
  );
  await operator(source, request("abort", 1), () => {}, previous);
  assert.equal(frozen(previous), false);
});

test("目標重啟只認同一份已驗收資料，無掛載、驗收記號變更或緊急停寫均不可寫", async () => {
  const { target } = pair();
  const dir = folder();
  const s = commit(
    target,
    change("receive", "peer", 0),
    (v) => {
      v.report = report;
      v.phase = "VERIFIED";
    },
    dir,
  );
  assert.ok(frozen(dir));
  assert.throws(() => ensureVolume(dir, s));
  const root = candidate(dir, s, "final");
  mkdirSync(root, { recursive: true });
  for (const name of [".snapshot", ".verified", "store.json", "contracts-borgchain.json"])
    writeFileSync(join(root, name), digest);
  assert.equal(ensureVolume(dir, s), root);
  const active = commit(
    target,
    change("open", "startup", 1),
    (v) => {
      v.phase = "ACTIVE";
      v.epoch = 2;
    },
    dir,
  );
  assert.ok(frozen(dir));
  process.env.CALOUD_ENV = "production";
  process.env.CAFECA_MIGRATION_MOUNT = s.id;
  try {
    assert.equal(frozen(dir), false);
    writeFileSync(join(root, ".verified"), sha("other"));
    assert.ok(frozen(dir));
    writeFileSync(join(root, ".verified"), digest);
    const { operator } = await import("./operator");
    await operator(
      target,
      envelope(target, "halt", active.revision, JSON.stringify({ confirm: "halt", hostname: "cafeca.io", digest })),
      () => {},
      dir,
    );
    assert.ok(frozen(dir));
  } finally {
    process.env.CALOUD_ENV = "";
    delete process.env.CAFECA_MIGRATION_MOUNT;
  }
});

test("只有可核對的來源中止證明能封存候選卷；新作業須使用全新識別碼", async () => {
  const { operator } = await import("./operator");
  const a = pair();
  const b = pair();
  const src = folder();
  const dst = folder();
  const oldRoot = candidate(dst, a.target, "rehearsal");
  mkdirSync(oldRoot, { recursive: true });
  writeFileSync(join(oldRoot, ".snapshot"), digest);
  for (const [p, dir] of [
    [a.target, dst],
    [a.source, src],
  ] as const)
    commit(
      p,
      change("receipt", "peer", 0),
      (v) => {
        v.phase = "PREPARED";
        v.report = { ...report, kind: "rehearsal" };
      },
      dir,
    );
  assert.throws(() => checkSlot(dst, b.target), /TARGET_NOT_EMPTY/);
  assert.throws(() => controlFor(b.target, dst), /JOB_CONFLICT/);
  const cancel = await operator(
    a.source,
    envelope(
      a.source,
      "abort",
      1,
      JSON.stringify({ confirm: "abort", hostname: "cafeca.io", digest, originalRoute: true }),
    ),
    () => {},
    src,
  );
  assert.ok("abort" in cancel && typeof cancel.abort === "string");
  const req = (abort: string) =>
    envelope(a.target, "retire", 1, JSON.stringify({ confirm: "retire", hostname: "cafeca.io", digest, abort }));
  await assert.rejects(
    operator(a.target, req("broken"), () => {}, dst),
    /INVALID_PACKAGE/,
  );
  await operator(a.target, req(cancel.abort), () => {}, dst);
  assert.equal(readControl(dst)?.phase, "ABORTED");
  checkSlot(dst, b.target);
  assert.equal(controlFor(b.target, dst).revision, 0);
  commit(
    b.target,
    change("receive", "peer", 0),
    (v) => {
      v.phase = "TRANSFERRING";
    },
    dst,
  );
  assert.throws(() => controlFor(a.target, dst), /JOB_CONFLICT/);
  assert.equal(readFileSync(join(oldRoot, ".snapshot"), "utf8"), digest);
  assert.ok(frozen(dst));
});

test("歷史檢查要求自有節點、同鏈同創世、完整歷史與確認高度，禁止缺頁或空回應", async () => {
  const { requireHistory, rpc } = await import("./history");
  const { BORG_NODE } = await import("../borg-node");
  const ok = {
    source: "project",
    status: "ready",
    peers: 1,
    chainId: 28222,
    genesisHash: BORG_NODE.genesis,
    height: 109000,
    finalized: 109000,
    historyBase: 0,
  } as const;
  assert.equal(requireHistory(ok, 235), 109000);
  assert.throws(() => requireHistory({ ...ok, historyBase: 100800 }, 235), /HISTORY_GAP/);
  assert.throws(() => requireHistory(ok, 100801), /HISTORY_GAP/);
  assert.throws(() => requireHistory({ source: "external", status: "unmanaged" }, 235), /NODE_NOT_READY/);
  for (const delta of [{ peers: 0 }, { genesisHash: "wrong" }, { chainId: 123 }, { finalized: 108998 }])
    assert.throws(() => requireHistory({ ...ok, ...delta }, 235), /NODE_NOT_READY/);
  for (const response of [[], [{ id: 1, result: null }], [{ id: 1, error: { code: -32001 } }], [{ id: 3, result: [] }]])
    await assert.rejects(
      rpc("https://example.invalid", async () => Response.json(response))([["eth_getLogs", []]]),
      /RPC_INCOMPLETE/,
    );
});

test("未配對時不開放移交端點，瀏覽器不能跨站或以 Cookie 存取站間控制", async () => {
  const { bodyOf } = await import("./http");
  const req = (headers: Record<string, string>) =>
    new Request(origin, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" });
  await assert.rejects(bodyOf(req({ origin: "https://other.invalid" }), true), /WRONG_ORIGIN/);
  await assert.rejects(bodyOf(req({ cookie: "session=synthetic" }), false), /UNAUTHENTICATED/);
  await assert.rejects(bodyOf(req({ origin }), false), /UNAUTHENTICATED/);
  assert.deepEqual(await bodyOf(req({ origin }), true), {});
  const { POST } = await import("@/app/api/migration/[kind]/route");
  for (const kind of ["control", "peer", "verify", "upload"]) {
    const res = await POST(req({}), { params: Promise.resolve({ kind }) });
    assert.equal(res.status, kind === "upload" ? 404 : 403);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.ok(!(await res.text()).includes("SESSION_SECRET"));
  }
});

test("既有 Passkey 必須綁定網域、操作、版本、原因與使用者驗證，已撤銷或停用者不通過", async () => {
  const { assertion, challenge, matchMember, matchStaff } = await import("./approval");
  const { source } = pair();
  const { key, staff, privateKey } = member();
  const context = { actor: staff.id, action: "freeze", detail: "test", revision: 3 };
  const proof = challenge(source, context);
  const auth = Buffer.concat([Buffer.from(sha("cafeca.io"), "hex"), Buffer.from([5, 0, 0, 0, 0])]);
  const client = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: proof.challenge, origin }));
  const digest = sha(Buffer.concat([auth, Buffer.from(sha(client), "hex")]));
  const signature = Buffer.from(p256.sign(digest, privateKey).toDERRawBytes()).toString("base64url");
  const credential = {
    signature,
    credentialId: key.credentialId,
    authenticatorData: auth.toString("base64url"),
    clientDataJSON: client.toString("base64url"),
  };
  const verified = assertion(source, context, proof, credential);
  assert.equal(matchStaff(staff, credential, verified), true);
  assert.equal(matchStaff({ ...staff, active: false }, credential, verified), false);
  for (const patch of [{ revision: 4 }, { actor: "other" }, { action: "retry" }, { detail: "changed" }])
    assert.throws(() => assertion(source, { ...context, ...patch }, proof, credential), /PROOF_EXPIRED/);
  assert.throws(() => assertion(source, context, proof, credential, proof.expires), /PROOF_EXPIRED/);
  auth[32] = 1;
  assert.throws(
    () => assertion(source, context, proof, { ...credential, authenticatorData: auth.toString("base64url") }),
    /INVALID_PASSKEY/,
  );
  const id = verified.keys.find((c) => c.qx === key.qx)!.keyId;
  const record = { ...key, rpIdHash: verified.rpIdHash, revokedAt: 0 };
  const group = { account: { [id]: record } };
  const { deploymentTag } = await import("@/lib/config");
  const store = {
    identityKeys: group,
    keyDirectory: structuredClone(group),
    keyDirectoryDeployment: deploymentTag(),
  } as unknown as Store;
  assert.equal(matchMember(store, credential, verified), true);
  assert.equal(matchMember(store, { ...credential, credentialId: "other-device" }, verified), false);
  assert.equal(matchMember({ ...store, identityKeys: {} }, credential, verified), true);
  record.revokedAt = 10;
  assert.equal(matchMember(store, credential, verified), false);
});
