const test = require("node:test");
const assert = require("node:assert/strict");
const { hasRequiredParticipantInfo } = require("../utils/participantValidation");

test("accepts participant information with a name and email", () => {
  assert.equal(hasRequiredParticipantInfo({ fullName: "Ada Lovelace", email: "ada@example.com" }), true);
});

test("rejects missing participant information", () => {
  assert.equal(hasRequiredParticipantInfo(undefined), false);
  assert.equal(hasRequiredParticipantInfo(null), false);
});

test("rejects blank or non-string names and emails", () => {
  assert.equal(hasRequiredParticipantInfo({ fullName: " ", email: "ada@example.com" }), false);
  assert.equal(hasRequiredParticipantInfo({ fullName: "Ada", email: " " }), false);
  assert.equal(hasRequiredParticipantInfo({ fullName: 42, email: "ada@example.com" }), false);
  assert.equal(hasRequiredParticipantInfo({ fullName: "Ada", email: null }), false);
});
