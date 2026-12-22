const express = require('express');
const router = express.Router();
const Registration = require('../models/Registration');
const requireAdmin = require('../middlewares/requireAdmin');

// Participant records contain personal and payment information.
// These read endpoints are restricted to authenticated admin sessions.
router.get('/domain/:domain', requireAdmin, async (req, res) => {
    try {
        const { domain } = req.params;
        const registrations = await Registration.find({ sourceSite: domain }).sort({ registrationDate: -1 }).lean();
        res.status(200).json(registrations);
    } catch (error) {
        console.error("Error fetching registrations by domain:", error);
        res.status(500).json({ message: "Failed to fetch registrations" });
    }
});

router.get('/', requireAdmin, async (req, res) => {
    try {
        const registrations = await Registration.find().sort({ registrationDate: -1 }).lean();
        res.status(200).json(registrations);
    } catch (error) {
        console.error("Error fetching all registrations:", error);
        res.status(500).json({ message: "Failed to fetch registrations" });
    }
});

module.exports = router;
