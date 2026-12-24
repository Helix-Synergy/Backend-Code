const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { verifyRazorpaySignature } = require("../utils/paymentValidation");

const secret = "isolated-test-secret";
const orderId = "order_test_123";
const paymentId = "pay_test_456";

function signatureFor(order, payment) {
  return crypto.createHmac("sha256", secret)
    .update(`${order}|${payment}`)
    .digest("hex");
}

test("accepts a valid Razorpay checkout signature", () => {
  assert.equal(
    verifyRazorpaySignature(orderId, paymentId, signatureFor(orderId, paymentId), secret),
    true
  );
});

test("rejects a signature for a different order or payment", () => {
  assert.equal(
    verifyRazorpaySignature(orderId, paymentId, signatureFor("order_other", paymentId), secret),
    false
  );
  assert.equal(
    verifyRazorpaySignature(orderId, paymentId, signatureFor(orderId, "pay_other"), secret),
    false
  );
});

test("rejects malformed signatures and missing secrets safely", () => {
  assert.equal(verifyRazorpaySignature(orderId, paymentId, "not-a-signature", secret), false);
  assert.equal(verifyRazorpaySignature(orderId, paymentId, "a".repeat(64), "",), false);
  assert.equal(verifyRazorpaySignature("", paymentId, signatureFor(orderId, paymentId), secret), false);
});
