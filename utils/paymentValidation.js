const crypto = require("crypto");

/**
 * Verify the Razorpay checkout signature without contacting Razorpay.
 * Returns false for malformed input, absent secrets, or mismatched signatures.
 */
function verifyRazorpaySignature(orderId, paymentId, signature, secret) {
  if (
    typeof orderId !== "string" || !orderId ||
    typeof paymentId !== "string" || !paymentId ||
    typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature) ||
    typeof secret !== "string" || !secret
  ) {
    return false;
  }

  const expected = crypto.createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest();
  const received = Buffer.from(signature, "hex");

  return received.length === expected.length &&
    crypto.timingSafeEqual(expected, received);
}

module.exports = { verifyRazorpaySignature };
