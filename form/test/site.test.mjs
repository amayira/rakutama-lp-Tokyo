// 配置先の切り分け(SITE)の確認。kintoneもメールも呼ばない。 実行: node --test form/test/
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const HQ = "https://form.rakutama-soroban.com";
const TOKYO = "https://rakutama-tokyo.com";

// kintoneへの通信は全部ここで止め、呼ばれた回数だけ数える
let calls = 0;
globalThis.fetch = async () => (calls++, Response.json({ records: [] }));

async function call(env, path, { origin, method = "GET", body } = {}) {
  calls = 0;
  const res = await worker.fetch(new Request(`https://x.test${path}`, {
    method,
    headers: origin ? { Origin: origin } : {},
    body: body && JSON.stringify(body),
  }), env);
  return { status: res.status, calls, cors: res.headers.get("Access-Control-Allow-Origin") };
}

test("SITE未設定は今までどおり（東京も本部も受ける）", async () => {
  for (const origin of [HQ, TOKYO, undefined]) {
    assert.equal((await call({}, "/api/all-classrooms", { origin })).status, 200);
  }
});

test("本部: 本部のフォームは受ける", async () => {
  const r = await call({ SITE: "honbu" }, "/api/all-classrooms", { origin: HQ });
  assert.equal(r.status, 200);
  assert.equal(r.cors, HQ);
  assert.ok(r.calls > 0);
});

test("本部: 東京・Originなしは受けず、kintoneにも触れない", async () => {
  for (const origin of [TOKYO, undefined, "https://fc.rakutama-soroban.com"]) {
    const r = await call({ SITE: "honbu" }, "/api/taiken", { origin, method: "POST", body: {} });
    assert.equal(r.status, 403);
    assert.equal(r.calls, 0);
  }
});

test("本部: 講師ポータルとFCリードは無い", async () => {
  for (const path of ["/api/staff/seito", "/api/staff/auth", "/api/fc-lead"]) {
    assert.equal((await call({ SITE: "honbu" }, path, { origin: HQ })).status, 404);
  }
});

test("本部: 加盟店の生徒管理は残る（登録コードなしは401）", async () => {
  assert.equal((await call({ SITE: "honbu" }, "/api/owner/students", { origin: HQ })).status, 401);
});

test("東京(移管後): 本部からの送信と加盟店管理は受けない", async () => {
  assert.equal((await call({ SITE: "tokyo" }, "/api/all-classrooms", { origin: HQ })).status, 403);
  assert.equal((await call({ SITE: "tokyo" }, "/api/owner/students", { origin: TOKYO })).status, 404);
  assert.equal((await call({ SITE: "tokyo" }, "/api/all-classrooms", { origin: TOKYO })).status, 200);
  assert.equal((await call({ SITE: "tokyo" }, "/api/all-classrooms")).status, 200);
});

test("SITEの打ち間違いは全部止める", async () => {
  assert.equal((await call({ SITE: "honub" }, "/api/all-classrooms", { origin: HQ })).status, 503);
});
