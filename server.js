const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const http = require("http");
const { Server } = require("socket.io");
const mongoose = require("mongoose");
const multer = require("multer");
require("dotenv").config();
// Database configuration migrated to Mongoose models

// Routes
const sourceRoutes = require("./routes/sourceRoutes");
const emailRoutes = require("./routes/emailRoutes");
const abstractRoutes = require("./routes/abstractRoutes");
const contactRoutes = require("./routes/contactRoutes");
const brochureRoutes = require("./routes/brochureRoutes");
const visitorCountRoutes = require("./routes/visitorCountRoutes");
const Router = require("./routes/helixconferencecontactroute");
const emailRoutes1 = require("./routes/helixconferenceEmailrouter");
const router2 = require("./routes/helixsyngeryrouter");
const chatbotRoutes = require("./routes/chatbotRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const adminRoutes = require("./routes/adminRoutes");
const registrationRoutes = require("./routes/registrationRoutes");

const app = express();
app.set('trust proxy', 1); // Trust first proxy for accurate rate limiting IP detection

const PORT = process.env.PORT || 5000;

const server = http.createServer(app);


// =========================
// ALLOWED FRONTEND ORIGINS
// =========================

const allowedOrigins = [
  "http://localhost:3000",
  "http://localhost:5173",
  "http://127.0.0.1:3000",

  "https://helix-admin-dashboard-1.onrender.com",
  "https://helix-scientific-conferences.vercel.app",

  "https://helixconferences.com",
  "https://www.helixconferences.com",

  process.env.FRONTEND_URL,
].filter(Boolean);


// =========================
// SOCKET.IO CONFIG
// =========================

const io = new Server(server, {
  cors: {
    origin: function (origin, callback) {

      if (!origin) {
        return callback(null, true);
      }

      if (
        allowedOrigins.includes(origin) ||
        origin.endsWith(".vercel.app") ||
        origin.endsWith(".helixconferences.com") ||
        origin.endsWith(".onrender.com")
      ) {
        callback(null, true);
      } else {
        console.log("❌ Socket.IO CORS blocked:", origin);
        callback(new Error("Socket.IO CORS blocked"));
      }
    },
    methods: ["GET", "POST"],
    credentials: true,
  },
});

global.io = io;

console.log("✅ Socket.IO initialized");


// =========================
// EXPRESS CORS CONFIG
// =========================

const corsOptions = {
  origin: function (origin, callback) {

    // Allow Postman/mobile apps
    if (!origin) {
      return callback(null, true);
    }

    if (
      allowedOrigins.includes(origin) ||
      origin.endsWith(".vercel.app") ||
      origin.endsWith(".helixconferences.com") ||
      origin.endsWith(".onrender.com")
    ) {
      callback(null, true);
    } else {
      console.log("❌ CORS blocked:", origin);
      callback(new Error(`CORS blocked for ${origin}`));
    }
  },

  credentials: true,

  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],

  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "x-access-token",
  ],
};

app.use(cors(corsOptions));

app.options("*", cors(corsOptions));


// =========================
// BODY PARSERS
// =========================

// Razorpay webhook signature validation requires the exact raw request bytes.
// This route-specific parser must run before the global JSON parser.
app.use(
  "/api/payment/webhook",
  express.raw({ type: "application/json", limit: "1mb" })
);

// Stripe webhook
app.use(
  "/api/payment/stripe-webhook",
  express.raw({ type: "application/json" })
);

// Global parsers
app.use(express.json());

app.use(express.urlencoded({ extended: true }));

app.use(cookieParser());


// =========================
// MONGODB CONNECTION
// =========================

async function migrateRegistrationEmailIndexIfRequested() {
  if (process.env.MIGRATE_REGISTRATION_EMAIL_INDEX !== "true") {
    return;
  }

  const collection = mongoose.connection.db.collection("registrations");
  const isSingleFieldEmailIndex = (index) =>
    index.key &&
    Object.keys(index.key).length === 1 &&
    index.key.email === 1;

  let indexes = await collection.indexes();
  const uniqueEmailIndex = indexes.find(
    (index) => isSingleFieldEmailIndex(index) && index.unique === true
  );

  if (uniqueEmailIndex) {
    await collection.dropIndex(uniqueEmailIndex.name);
    console.log("Removed unique registration email index:", uniqueEmailIndex.name);
  } else {
    console.log("No single-field unique registration email index found.");
  }

  indexes = await collection.indexes();
  const hasNonUniqueEmailIndex = indexes.some(
    (index) => isSingleFieldEmailIndex(index) && index.unique !== true
  );

  if (!hasNonUniqueEmailIndex) {
    await collection.createIndex({ email: 1 }, { name: "email_1" });
    console.log("Created non-unique registration email index.");
  } else {
    console.log("Non-unique registration email index already exists.");
  }

  console.log("Registration email index migration completed.");
}

async function startServer() {
  await mongoose.connect(process.env.MONGO_URI);
  console.log("✅ MongoDB connected");

  // One-time database migration. Enable explicitly with
  // MIGRATE_REGISTRATION_EMAIL_INDEX=true in the Render environment.
  await migrateRegistrationEmailIndexIfRequested();

  server.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("❌ Database connection or startup migration failed:", err);
  process.exit(1);
});

// SQLite initialization has been removed. Visitor counting now relies solely on MongoDB.


// =========================
// ROUTES
// =========================

// Admin authentication routes
app.use("/api/admin", adminRoutes);

// Payment Routes
app.use("/api/payment", paymentRoutes);

// Registration Routes
app.use("/api/registrations", registrationRoutes);

// Existing Routes
app.use("/api/source", sourceRoutes);

app.use("/api", emailRoutes);

app.use("/", abstractRoutes);

app.use("/", contactRoutes);

app.use("/", brochureRoutes);

app.use("/api", visitorCountRoutes);

// Helix Conference Routes
app.use("/contact", Router);

app.use("/emails", emailRoutes1);

// Helix Synergy Routes
app.use("/contactform", router2);

// Chatbot Routes
app.use('/api/chatbot', chatbotRoutes);


// =========================
// MULTER ERROR HANDLER
// =========================

app.use((err, req, res, next) => {

  if (err instanceof multer.MulterError) {

    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        success: false,
        message: "File size exceeds 10MB limit",
      });
    }

    return res.status(400).json({
      success: false,
      message: err.message,
    });
  }

  if (err.message === "Only PDF files are allowed") {
    return res.status(400).json({
      success: false,
      message: err.message,
    });
  }

  console.error("❌ Server Error:", err);

  res.status(500).json({
    success: false,
    message: "Internal Server Error",
  });
});


// =========================
// TEST ROUTE
// =========================

app.get("/", (req, res) => {
  res.send("🚀 Helix Backend Running Successfully");
});


// =========================
// SOCKET CONNECTION
// =========================

io.on("connection", (socket) => {

  console.log("✅ Socket Connected:", socket.id);

  socket.on("disconnect", () => {
    console.log("❌ Socket Disconnected:", socket.id);
  });
});


// =========================
// START SERVER
// =========================

// Server starts after MongoDB connection and any explicitly enabled migration.


// =========================
// GRACEFUL SHUTDOWN
// =========================

process.on("SIGINT", async () => {

  console.log("SIGINT received");

  await mongoose.disconnect();

  server.close(() => {

    console.log("HTTP server closed");

    process.exit(0);
  });
});

process.on("SIGTERM", async () => {

  console.log("SIGTERM received");

  await mongoose.disconnect();

  server.close(() => {

    console.log("HTTP server closed");

    process.exit(0);
  });
});
