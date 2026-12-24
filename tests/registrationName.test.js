const test = require("node:test");
const assert = require("node:assert/strict");
const Registration = require("../models/Registration");

test("accepts a participant with a single name", async () => {
  const registration = new Registration({
    firstName: "Madonna",
    lastName: "",
    email: "participant@example.com",
    plan: "Delegate",
    type: "conference",
    category: "academic",
    sourceSite: "DIRECT_REGISTRATION_SOURCE_ID",
  });

  await assert.doesNotReject(() => registration.validate());
});

test("continues to validate required registration fields", async () => {
  const registration = new Registration({
    firstName: "Asha",
    lastName: "Rao",
    email: "participant@example.com",
    plan: "Delegate",
    type: "conference",
    category: "academic",
    sourceSite: "DIRECT_REGISTRATION_SOURCE_ID",
  });

  await assert.doesNotReject(() => registration.validate());
});
