const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const modelFiles = [
  "../models/Registration",
  "../models/VisitorCount",
  "../models/BrochureDownload",
  "../models/abstractmodel",
  "../models/chatbotFaqModel",
  "../models/chatbotLogModel",
  "../models/chatbotUserModel",
  "../models/contactmodel",
  "../models/helixconferenceEmailmodel",
  "../models/helixconferencescontactmodel",
  "../models/helixsyngerymodel",
];

test("all application Mongoose models load and compile without a database connection", () => {
  const models = modelFiles.map((file) => require(file));

  assert.equal(models.length, modelFiles.length);
  for (const Model of models) {
    assert.equal(typeof Model, "function");
    assert.ok(Model.schema instanceof mongoose.Schema);
    assert.equal(typeof Model.modelName, "string");
    assert.ok(Model.modelName.length > 0);
  }
});

test("application schemas expose validation and index metadata APIs", () => {
  for (const file of modelFiles) {
    const Model = require(file);
    assert.equal(typeof Model.schema.validate, "function");
    assert.equal(typeof Model.schema.indexes, "function");
    assert.ok(Array.isArray(Model.schema.indexes()));
  }
});
