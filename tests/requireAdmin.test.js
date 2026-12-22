const test = require("node:test");
const assert = require("node:assert/strict");
const { signToken } = require("../utils/jwt");
const requireAdmin = require("../middlewares/requireAdmin");

function invoke(token) {
  const req = { headers: token ? { authorization: `Bearer ${token}` } : {} };
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  let nextCalled = false;
  requireAdmin(req, res, () => { nextCalled = true; });
  return { req, res, nextCalled };
}

test("rejects requests without an admin token", () => {
  const result = invoke(null);
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 401);
});

test("rejects a valid source token that does not have the admin role", () => {
  const token = signToken({ sourceId: "conference-source" }, "1h");
  const result = invoke(token);
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 401);
});

test("accepts a valid admin token and attaches admin context", () => {
  const token = signToken({ role: "admin" }, "1h");
  const result = invoke(token);
  assert.equal(result.nextCalled, true);
  assert.deepEqual(result.req.admin, { role: "admin" });
});

test("rejects malformed tokens", () => {
  const result = invoke("not-a-valid-jwt");
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 401);
});
