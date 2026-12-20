const nodemailer = require("nodemailer");
const Registration = require("../models/Registration");
const pricing = require('../models/Pricing');
const Razorpay = require('razorpay');
const crypto = require('crypto');
const { generateReceipt } = require('../utils/pdfGenerator');

// --- Initialize Nodemailer Transporter ONCE ---
const transporter = nodemailer.createTransport({
    host: 'smtp.resend.com',
    port: 465,
    secure: true,
    auth: {
        user: 'resend',
        pass: process.env.RESEND_API_KEY,
    },
});

const razorpay = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET,
});

/**
 * initiatePayment:
 * Creates a Razorpay order and returns its details to the frontend.
 */
const initiatePayment = async (req, res) => {
    // Do not log participant PII or payment details.

    try {
        const sourceData = req.sourceTokenPayload || {};
        const { orderDetails, participantInfo, conferenceId, conferenceName } = req.body;
        const conferenceType = req.body.conferenceType || "hybrid";
        const category = req.body.category || "academic";

        if (!participantInfo || typeof participantInfo !== "object" ||
            !participantInfo.fullName || !participantInfo.email ||
            !Array.isArray(orderDetails) || orderDetails.length === 0) {
            return res.status(400).json({ message: "Participant details and valid order details are required." });
        }
        if (!["hybrid", "webinar"].includes(conferenceType) || !["academic", "business"].includes(category)) {
            return res.status(400).json({ message: "Invalid conference type or registration category." });
        }

        // Derive prices on the server; never trust a client-supplied total or item price.
        const normalizedItems = orderDetails.map((item) => {
            const name = typeof item?.name === "string" ? item.name : "";
            const quantity = Number(item?.quantity ?? 1);
            const unitPrice = pricing[conferenceType]?.[category]?.[name];
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20 || !Number.isFinite(unitPrice)) {
                throw new Error("Invalid or unavailable order item.");
            }
            return { name, quantity, price: unitPrice };
        });
        const totalAmount = normalizedItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
        const amount = Math.round(totalAmount * 100);
        const currency = "USD";
        if (!Number.isSafeInteger(amount) || amount <= 0) {
            return res.status(400).json({ message: "Invalid payment amount." });
        }

        const sourceSiteId = sourceData.sourceId || conferenceId || 'unknown_source';

        // Create initial registration record
        const newRegistration = new Registration({
            firstName: participantInfo.fullName.split(' ')[0] || '',
            lastName: participantInfo.fullName.split(' ').slice(1).join(' ') || '',
            email: participantInfo.email,
            mobileNumber: participantInfo.mobileNum,
            address: participantInfo.billingAddress,
            city: participantInfo.city,
            country: participantInfo.country,
            university: participantInfo.university,
            affiliation: participantInfo.affiliation,
            plan: normalizedItems.map(item => item.name).join(' + '),
            orderDetails: normalizedItems,
            type: conferenceType,
            category: category,
            sourceSite: sourceSiteId,
            conferenceName: conferenceName,
            conferenceDate: req.body.conferenceDate,
            status: "pending_payment",
            registrationDate: new Date(),
        });

        await newRegistration.save();

        const options = {
            amount: amount,
            currency: currency,
            receipt: newRegistration._id.toString(),
            payment_capture: 1 // Auto capture
        };

        const order = await razorpay.orders.create(options);

        // Save razorpay order ID and amount to registration for receipt generation later
        newRegistration.paymentDetails = { 
            razorpayOrderId: order.id,
            amountTotal: totalAmount,
            amountPaise: amount,
            currency: currency
        };
        await newRegistration.save();

        res.status(200).json({ 
            orderId: order.id, 
            amount: amount, 
            currency: currency,
            registrationId: newRegistration._id 
        });

    } catch (error) {
        console.error("❌ Razorpay payment initiation failed:", error);
        res.status(500).json({ message: "Failed to initiate payment", error: error.message });
    }
};

/**
 * fulfillPayment:
 * Core fulfillment logic (updates DB, generates invoice, sends emails/PDF, emits socket).
 * Returns the updated registration doc or null if already processed.
 */
const fulfillPayment = async (registrationId, razorpay_order_id, razorpay_payment_id, razorpay_signature) => {
    let paymentMethod = 'Unknown';
    try {
        const paymentDetails = await razorpay.payments.fetch(razorpay_payment_id);
        paymentMethod = paymentDetails.method; // "upi", "card", "netbanking", etc.
    } catch (err) {
        console.error("❌ Failed to fetch payment method from Razorpay:", err);
    }

    const currentYear = new Date().getFullYear();
    const currentMonth = (new Date().getMonth() + 1).toString().padStart(2, '0');
    const invoicePrefix = `HEX-${currentYear}-${currentMonth}-`;

    // Find highest invoice number for this month
    const lastReg = await Registration.findOne({ invoiceNumber: new RegExp(`^${invoicePrefix}`) })
        .sort({ invoiceNumber: -1 })
        .exec();

    let nextSlno = 1;
    if (lastReg && lastReg.invoiceNumber) {
        const lastSlno = parseInt(lastReg.invoiceNumber.split('-').pop(), 10);
        if (!isNaN(lastSlno)) {
            nextSlno = lastSlno + 1;
        }
    }
    const invoiceNumber = `${invoicePrefix}${nextSlno.toString().padStart(3, '0')}`;

    const registration = await Registration.findOneAndUpdate(
        { _id: registrationId, status: 'pending_payment' },
        {
            $set: {
                status: "paid",
                invoiceNumber: invoiceNumber,
                "paymentDetails.paymentGateway": "Razorpay",
                "paymentDetails.method": paymentMethod,
                "paymentDetails.razorpayOrderId": razorpay_order_id,
                "paymentDetails.razorpayPaymentId": razorpay_payment_id,
                "paymentDetails.razorpaySignature": razorpay_signature,
                paymentDate: new Date(),
            },
        },
        { new: true }
    );

    if (!registration) {
        return null; // Already processed or not found
    }

    // --- Send Post-Payment Email to Admin ---
    try {
        await transporter.sendMail({
            from: `"Helix Conferences" <${process.env.ADMIN_EMAIL}>`,
            to: process.env.ADMIN_EMAIL,
            subject: `🚀 Razorpay Payment Confirmed: ${registration.firstName} ${registration.lastName}`,
            html: `
                <h2>Razorpay Payment Confirmed! New Registration Completed!</h2>
                <p><strong>Name:</strong> ${registration.firstName} ${registration.lastName}</p>
                <p><strong>Email:</strong> ${registration.email}</p>
                <p><strong>Registration ID:</strong> ${registration._id}</p>
                <p><strong>Razorpay Payment ID:</strong> ${razorpay_payment_id}</p>
            `,
        });
        console.log(`Post-payment confirmation email sent to admin for ${registration.email} via Razorpay.`);
    } catch (emailError) {
        console.error("❌ Error sending post-payment confirmation email to admin:", emailError);
    }

    // --- Generate PDF Receipt and Email to Participant ---
    try {
        const pdfBuffer = await generateReceipt(registration);
        
        await transporter.sendMail({
            from: `"Helix Conferences" <${process.env.ADMIN_EMAIL}>`,
            to: registration.email,
            subject: `Payment Receipt - Helix Conferences`,
            html: `
                <h2>Thank you for your registration!</h2>
                <p>Dear ${registration.firstName},</p>
                <p>Your payment for <strong>${registration.plan}</strong> has been successfully processed.</p>
                <p>Please find attached your payment receipt.</p>
                <br>
                <p>Best Regards,</p>
                <p>Helix Conferences Team</p>
            `,
            attachments: [
                {
                    filename: `Receipt_${registration._id}.pdf`,
                    content: pdfBuffer,
                    contentType: 'application/pdf'
                }
            ]
        });
        console.log(`Receipt email sent to participant ${registration.email}.`);
    } catch (emailError) {
        console.error("❌ Error sending receipt email to participant:", emailError);
    }

    // --- Emit WebSocket Broadcast for Real-time Updates ---
    if (global.io) {
        global.io.emit('new_registration', {
            message: 'A new conference registration has been completed!',
            name: `${registration.firstName} ${registration.lastName}`,
            email: registration.email,
            plan: registration.plan,
            sourceSite: registration.sourceSite,
            timestamp: new Date().toISOString(),
        });
        console.log(`✅ Emitted Socket.IO event 'new_registration' for ${registration.email} (Razorpay)`);
    }

    return registration;
};

/**
 * verifyPayment:
 * Verifies the Razorpay signature sent by the frontend after successful checkout.
 */
const verifyPayment = async (req, res) => {
    try {
        const { razorpay_payment_id, razorpay_order_id, razorpay_signature, registrationId } = req.body || {};
        if (!registrationId || !razorpay_payment_id || !razorpay_order_id ||
            typeof razorpay_signature !== "string" || !process.env.RAZORPAY_KEY_SECRET) {
            return res.status(400).json({ message: "Required payment verification details are missing." });
        }

        const generatedSignature = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
            .update(razorpay_order_id + "|" + razorpay_payment_id)
            .digest();
        const suppliedSignature = Buffer.from(razorpay_signature, "hex");
        if (suppliedSignature.length !== generatedSignature.length ||
            !crypto.timingSafeEqual(generatedSignature, suppliedSignature)) {
            return res.status(400).json({ message: "Invalid payment signature" });
        }

        const registrationRecord = await Registration.findOne({
            _id: registrationId,
            "paymentDetails.razorpayOrderId": razorpay_order_id
        });
        if (!registrationRecord) {
            return res.status(400).json({ message: "Payment order does not match this registration." });
        }

        const verifiedPayment = await razorpay.payments.fetch(razorpay_payment_id);
        if (verifiedPayment.order_id !== razorpay_order_id ||
            verifiedPayment.status !== "captured" ||
            verifiedPayment.amount !== registrationRecord.paymentDetails.amountPaise ||
            verifiedPayment.currency !== registrationRecord.paymentDetails.currency) {
            return res.status(400).json({ message: "Payment is not captured or does not match the registration amount." });
        }

        // Razorpay's webhook may complete the registration before the browser calls /verify.
        // Treat that exact payment as a successful idempotent retry, not as a failed checkout.
        if (registrationRecord.status === "paid") {
            if (registrationRecord.paymentDetails.razorpayPaymentId === razorpay_payment_id) {
                return res.status(200).json({ success: true, message: "Payment already processed." });
            }
            return res.status(409).json({ message: "This registration has already been completed with another payment." });
        }
        if (registrationRecord.status !== "pending_payment") {
            return res.status(400).json({ message: "Registration is not awaiting payment." });
        }

        const registration = await fulfillPayment(registrationId, razorpay_order_id, razorpay_payment_id, razorpay_signature);
        if (!registration) {
            return res.status(200).json({ success: true, message: "Payment already processed." });
        }

        res.status(200).json({ success: true, message: "Payment verified successfully" });
    } catch (error) {
        console.error("❌ Error verifying payment:", error);
        res.status(500).json({ message: "Payment verification failed", error: error.message });
    }
};

/**
 * razorpayWebhook:
 * Listens for background events from Razorpay (e.g. payment.captured) to ensure fulfillment
 * happens even if the user drops off the frontend.
 */
const razorpayWebhook = async (req, res) => {
    try {
        const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
        if (!webhookSecret) {
            console.error("❌ RAZORPAY_WEBHOOK_SECRET not set in environment.");
            return res.status(500).send("Webhook secret not configured.");
        }

        const signature = req.headers["x-razorpay-signature"];
        if (!Buffer.isBuffer(req.body) || typeof signature !== "string") {
            return res.status(400).send("Raw webhook body and signature are required.");
        }

        const expectedSignature = crypto.createHmac("sha256", webhookSecret)
            .update(req.body)
            .digest();
        const suppliedSignature = Buffer.from(signature, "hex");
        if (suppliedSignature.length !== expectedSignature.length ||
            !crypto.timingSafeEqual(expectedSignature, suppliedSignature)) {
            return res.status(400).send("Invalid signature");
        }

        let event;
        try {
            event = JSON.parse(req.body.toString("utf8"));
        } catch {
            return res.status(400).send("Invalid webhook JSON");
        }

        if (event.event === 'payment.captured' || event.event === 'order.paid') {
            const paymentEntity = event?.payload?.payment?.entity;
            if (!paymentEntity?.order_id || !paymentEntity?.id) {
                return res.status(400).send("Webhook payment details are missing.");
            }
            const razorpay_order_id = paymentEntity.order_id;
            const razorpay_payment_id = paymentEntity.id;

            const registrationDoc = await Registration.findOne({ "paymentDetails.razorpayOrderId": razorpay_order_id });

            if (registrationDoc && registrationDoc.status === 'pending_payment') {
                // Validate the provider-side payment against the exact order created for this registration.
                const verifiedPayment = await razorpay.payments.fetch(razorpay_payment_id);
                if (verifiedPayment.order_id !== razorpay_order_id ||
                    verifiedPayment.status !== "captured" ||
                    verifiedPayment.amount !== registrationDoc.paymentDetails.amountPaise ||
                    verifiedPayment.currency !== registrationDoc.paymentDetails.currency) {
                    return res.status(400).send("Payment does not match the registration order.");
                }

                await fulfillPayment(registrationDoc._id, razorpay_order_id, razorpay_payment_id, "webhook_signature_verified");
            } else if (registrationDoc) {
                // Duplicate delivery after successful processing is safe and idempotent.
                console.log("Webhook received for an already processed registration.");
            }
        }

        res.status(200).send("Webhook received");
    } catch (error) {
        console.error("❌ Error processing webhook:", error);
        res.status(500).send("Webhook processing failed");
    }
};

/**
 * downloadReceipt:
 * Generates and streams the PDF receipt on demand for a given registration.
 */
const downloadReceipt = async (req, res) => {
    try {
        const { registrationId } = req.params;
        const registration = await Registration.findById(registrationId);
        
        if (!registration) {
            return res.status(404).json({ message: "Registration not found" });
        }
        
        if (registration.status !== 'paid') {
            return res.status(400).json({ message: "Cannot generate receipt for unpaid registration" });
        }

        const pdfBuffer = await generateReceipt(registration);
        
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename=Receipt_${registrationId}.pdf`);
        res.setHeader('Content-Length', pdfBuffer.length);
        
        res.status(200).end(pdfBuffer);
    } catch (error) {
        console.error("❌ Error downloading receipt:", error);
        res.status(500).json({ message: "Failed to download receipt", error: error.message });
    }
};

module.exports = {
    initiatePayment,
    verifyPayment,
    razorpayWebhook,
    downloadReceipt
};
