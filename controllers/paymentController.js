const nodemailer = require("nodemailer");
const Registration = require("../models/Registration");
const pricing = require('../models/Pricing');
const Razorpay = require('razorpay');
const crypto = require('crypto');
const { verifyRazorpaySignature } = require('../utils/paymentValidation');
const { hasRequiredParticipantInfo } = require('../utils/participantValidation');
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

// Prices used by the public Helix Conferences Buy-a-Ticket page.
// This server-side catalogue is intentionally scoped to the direct-registration
// flow so other conference/vertical integrations retain their existing pricing.
const DIRECT_REGISTRATION_PRICES = Object.freeze({
    "e- poster": 199,
    "Poster Presentation": 399,
    "Video Presentation": 499,
    "Oral Presentation": 899,
    "Delegate": 349,
    "Suit - A": 1199,
    "Suit - B": 1399,
    "Accompanying Person": 349,
    "Extra N- Stay": 249,
    "Article Publication": 1299,
    "Exhibitor": 3999,
    "Virtual Presentation": 449,
});

/**
 * initiatePayment:
 * Creates a Razorpay order and returns its details to the frontend.
 */
const initiatePayment = async (req, res) => {
    // Log only non-sensitive metadata. Never write participant PII to service logs.
    const requestBody = req.body || {};
    const safeOrderDetails = Array.isArray(requestBody.orderDetails) ? requestBody.orderDetails : [];
    console.info("Backend: initiatePayment request received", {
        orderItemCount: safeOrderDetails.length,
        hasParticipantInfo: Boolean(requestBody.participantInfo),
        hasTotalAmount: Number.isFinite(Number(requestBody.totalAmount)),
        origin: req.get("origin") || "unknown"
    });

    try {
        const sourceData = req.sourceTokenPayload || {};
        const { orderDetails, participantInfo, conferenceId, conferenceName, totalAmount } = req.body;

        if (!orderDetails || !Array.isArray(orderDetails) || orderDetails.length === 0) {
            return res.status(400).json({ message: "Invalid order details" });
        }

        // Determine sourceSite from payload or use a default if bypass/direct
        const sourceSiteId = sourceData.sourceId || conferenceId || 'unknown_source';
        let validatedOrderDetails = orderDetails;
        let payableTotal = Number(totalAmount);

        // The direct ticket page is public. Never trust its browser-supplied prices
        // or total: validate every line against this server-owned catalogue.
        if (sourceData.sourceId === "DIRECT_REGISTRATION_SOURCE_ID") {
            if (!participantInfo || typeof participantInfo.fullName !== "string" ||
                !participantInfo.fullName.trim() || typeof participantInfo.email !== "string" ||
                !participantInfo.email.trim()) {
                return res.status(400).json({ message: "Valid participant name and email are required." });
            }

            let calculatedTotal = 0;
            validatedOrderDetails = [];
            for (const item of orderDetails) {
                const name = typeof item?.name === "string" ? item.name.trim() : "";
                const expectedPrice = DIRECT_REGISTRATION_PRICES[name];
                const quantity = Number(item?.quantity);
                const submittedPrice = Number(item?.price);

                if (expectedPrice === undefined || !Number.isSafeInteger(quantity) || quantity < 1 ||
                    !Number.isFinite(submittedPrice) || Math.round(submittedPrice * 100) !== expectedPrice * 100) {
                    return res.status(400).json({ message: "Invalid ticket selection or price. Please refresh the page and try again." });
                }

                calculatedTotal += expectedPrice * quantity;
                validatedOrderDetails.push({
                    name,
                    description: typeof item.description === "string" ? item.description.slice(0, 300) : "",
                    price: expectedPrice,
                    quantity
                });
            }

            if (!Number.isSafeInteger(calculatedTotal) || calculatedTotal <= 0 ||
                !Number.isFinite(payableTotal) || Math.round(payableTotal * 100) !== calculatedTotal * 100) {
                return res.status(400).json({ message: "Ticket total does not match the current price list. Please refresh the page and try again." });
            }
            payableTotal = calculatedTotal;
        }

        if (!Number.isFinite(payableTotal) || payableTotal <= 0) {
            return res.status(400).json({ message: "Invalid payment amount." });
        }

        // All registration integrations require a participant name and email.
        // Validate before dereferencing participantInfo or writing a pending record.
        if (!hasRequiredParticipantInfo(participantInfo)) {
            return res.status(400).json({ message: "Valid participant name and email are required." });
        }

        // Calculate total amount in smallest currency unit (cents for USD).
        const amount = Math.round(payableTotal * 100);
        const currency = "USD"; // USD transactions do not support UPI/QR in Razorpay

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
            plan: validatedOrderDetails.map(item => item.name).join(' + '),
            orderDetails: validatedOrderDetails,
            type: sourceData.sourceId === "DIRECT_REGISTRATION_SOURCE_ID" ? "conference" : "hybrid",
            category: "academic", // Defaulting as placeholder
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
            amountTotal: payableTotal, // Save the server-validated amount for receipt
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
    // Confirm the payment belongs to this exact Razorpay order and is captured
    // before changing a registration to paid.
    const paymentDetails = await razorpay.payments.fetch(razorpay_payment_id);

    if (paymentDetails.order_id !== razorpay_order_id) {
        throw new Error("Razorpay payment does not belong to the supplied order.");
    }

    if (paymentDetails.status !== "captured") {
        throw new Error("Razorpay payment is not captured; registration remains pending.");
    }

    const pendingRegistration = await Registration.findOne({
        _id: registrationId,
        status: "pending_payment",
        "paymentDetails.razorpayOrderId": razorpay_order_id
    });

    if (!pendingRegistration) {
        return null;
    }

    const expectedAmount = Math.round(Number(pendingRegistration.paymentDetails?.amountTotal) * 100);
    const expectedCurrency = pendingRegistration.paymentDetails?.currency;

    if (!Number.isFinite(expectedAmount) || paymentDetails.amount !== expectedAmount) {
        throw new Error("Razorpay payment amount does not match the registration amount.");
    }

    if (paymentDetails.currency !== expectedCurrency) {
        throw new Error("Razorpay payment currency does not match the registration currency.");
    }

    const paymentMethod = paymentDetails.method || "Unknown";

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
        {
            _id: registrationId,
            status: 'pending_payment',
            "paymentDetails.razorpayOrderId": razorpay_order_id
        },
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

        if (
            typeof razorpay_payment_id !== "string" ||
            typeof razorpay_order_id !== "string" ||
            typeof razorpay_signature !== "string" ||
            typeof registrationId !== "string" ||
            !/^[a-f0-9]{64}$/i.test(razorpay_signature)
        ) {
            return res.status(400).json({ message: "Invalid payment verification details." });
        }

        if (!verifyRazorpaySignature(
            razorpay_order_id,
            razorpay_payment_id,
            razorpay_signature,
            process.env.RAZORPAY_KEY_SECRET
        )) {
            console.error("❌ Invalid Razorpay payment signature");
            return res.status(400).json({ message: "Invalid payment signature" });
        }

        // A valid payment signature must also belong to the registration
        // and order created for this checkout session.
        const matchingRegistration = await Registration.findOne({
            _id: registrationId,
            "paymentDetails.razorpayOrderId": razorpay_order_id
        });

        if (!matchingRegistration) {
            return res.status(400).json({ message: "Payment order does not match this registration." });
        }

        if (matchingRegistration.status === "paid") {
            return res.status(200).json({ success: true, message: "Payment already processed." });
        }

        const registration = await fulfillPayment(
            registrationId,
            razorpay_order_id,
            razorpay_payment_id,
            razorpay_signature
        );

        if (!registration) {
            // A webhook may have completed the registration between the lookup and update.
            const latestRegistration = await Registration.findById(registrationId);
            if (
                latestRegistration?.status === "paid" &&
                latestRegistration.paymentDetails?.razorpayOrderId === razorpay_order_id
            ) {
                return res.status(200).json({ success: true, message: "Payment already processed." });
            }

            return res.status(409).json({ message: "Registration is not awaiting this payment." });
        }

        return res.status(200).json({ success: true, message: "Payment verified successfully" });
    } catch (error) {
        console.error("❌ Error verifying payment:", error.message);
        return res.status(500).json({ message: "Payment verification failed", error: error.message });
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

        const rawBody = req.body;
        const signature = req.get("x-razorpay-signature");

        if (!Buffer.isBuffer(rawBody)) {
            console.error("❌ Razorpay webhook raw body was not preserved.");
            return res.status(400).send("Raw webhook body required.");
        }

        if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) {
            console.error("❌ Missing or malformed Razorpay webhook signature.");
            return res.status(400).send("Invalid signature.");
        }

        // Razorpay signs the exact raw HTTP body bytes. Do not JSON.parse
        // or JSON.stringify before validating the signature.
        const expectedSignature = crypto.createHmac("sha256", webhookSecret)
            .update(rawBody)
            .digest();

        const receivedSignature = Buffer.from(signature, "hex");
        if (
            receivedSignature.length !== expectedSignature.length ||
            !crypto.timingSafeEqual(expectedSignature, receivedSignature)
        ) {
            console.error("❌ Invalid Razorpay webhook signature.");
            return res.status(400).send("Invalid signature.");
        }

        let event;
        try {
            event = JSON.parse(rawBody.toString("utf8"));
        } catch {
            return res.status(400).send("Invalid webhook JSON.");
        }

        const eventId = req.get("x-razorpay-event-id") || "unknown";
        if (event.event === "payment.captured" || event.event === "order.paid") {
            const paymentEntity = event.payload?.payment?.entity;

            if (
                !paymentEntity ||
                typeof paymentEntity.id !== "string" ||
                typeof paymentEntity.order_id !== "string" ||
                paymentEntity.status !== "captured"
            ) {
                console.error("❌ Captured-payment webhook payload is incomplete.", { eventId, event: event.event });
                return res.status(400).send("Invalid captured-payment payload.");
            }

            const registrationDoc = await Registration.findOne({
                "paymentDetails.razorpayOrderId": paymentEntity.order_id
            });

            if (!registrationDoc) {
                // The same Razorpay account may serve other integrations.
                console.warn("Webhook acknowledged; no Helix registration matches order.", { eventId });
                return res.status(200).send("Webhook received.");
            }

            if (registrationDoc.status === "pending_payment") {
                console.log("Webhook: processing captured payment.", { eventId, event: event.event });
                await fulfillPayment(
                    registrationDoc._id,
                    paymentEntity.order_id,
                    paymentEntity.id,
                    "webhook_signature_verified"
                );
            } else {
                console.log("Webhook: registration already processed.", { eventId, status: registrationDoc.status });
            }
        }

        // The fulfillment update is conditional on pending_payment, so repeated
        // deliveries cannot fulfill the same registration more than once.
        return res.status(200).send("Webhook received.");
    } catch (error) {
        console.error("❌ Error processing Razorpay webhook:", error.message);
        return res.status(500).send("Webhook processing failed.");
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
