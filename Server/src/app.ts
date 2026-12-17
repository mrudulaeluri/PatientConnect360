import { assertConfig } from "./config";
assertConfig(); // throws before any route is built if JWT_SECRET is missing or too short

//imports libraries for building server 
import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import authRoutes from "./auth";
import passwordResetRoutes from "./passwordReset";
import adminRoutes from "./routes/admin";
import { messagesRouter, adminMessagesRouter } from "./routes/messages";
import visitRoutes from "./routes/visits";
import medicationRoutes from "./routes/medications";
import vitalRoutes from "./routes/vitals";
import availabilityRoutes from "./routes/availability";
import caregiverInvitationRoutes from "./routes/caregiverInvitations";
import caregiverLinkRoutes from "./routes/caregiverLinks";
import caregiverOverviewRoutes from "./routes/caregiverOverview";
import caregiverProgressRoutes from "./routes/caregiverProgress";
import caregiverAlertsRoutes from "./routes/caregiverAlerts";
import caregiverAccessRoutes from "./routes/caregiverAccess";
import caregiverSafetyRoutes from "./routes/caregiverSafety";
import caregiverPatientsRoutes from "./routes/caregiverPatients";
import familyFeedbackRoutes from "./routes/familyFeedback";
import carePlanRoutes from "./routes/carePlans";
import patientDocumentRoutes from "./routes/patientDocuments";
import patientPrivacyRoutes from "./routes/patientPrivacy";
import hepRoutes from "./routes/hep";
import recordsOverviewRoutes from "./routes/recordsOverview";
import visitPrepTaskRoutes from "./routes/visitPrepTasks";
import onboardingInvitationRoutes from "./routes/onboardingInvitations";

// Feature 2 imports
import notificationRoutes from "./routes/notifications";
import scheduleRouter from "./routes/schedule";


// Import our Prisma database client
import { prisma } from "./db";


export const app = express(); //Creates an Express "application" this is our server.
app.disable("x-powered-by");

// Behind managed proxies (Render/Railway/etc.) so secure cookies can work correctly.
app.set("trust proxy", 1);


class CorsRejectedError extends Error {
  constructor(origin: string) {
    super(`CORS blocked for origin: ${origin}`);
  }
}

function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

const localDevOrigins =
  process.env.NODE_ENV === "production" ? [] : ["http://localhost:5173", "http://localhost:5174"];
const allowedOrigins = [
  ...localDevOrigins,
  ...parseAllowedOrigins(process.env.CORS_ORIGINS),
];

app.use(
  cors({
    origin: (origin, callback) => {
      // allow non-browser requests (curl/postman) with no origin
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new CorsRejectedError(origin));
    },
    credentials: true,
  })
); // allows requests from the web app and sends cookies
app.use(cookieParser()); // before route handlers so req.cookies is always available
app.use(express.json({ limit: "1mb" })); // JSON bodies; uploads use multer with their own limits



//lets us know that the server is live
//When someone visits "http://localhost:4000/health", the server replies with { ok: true, time: "..." }
app.get("/health", (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// This sends a simple SQL query "SELECT NOW()" to Postgres
// If it succeeds, we know the server and DB are connected correctly.
app.get("/db/ping", async (_req, res) => {
  try {
    // Send a raw query to PostgreSQL to get the current timestamp
    const now = await prisma.$queryRaw`SELECT NOW() as now`;
    res.json({ db: "ok", now });
  } catch (error) {
    console.error("Database connection failed:", error);
    res.status(500).json({ db: "error", message: "Cannot reach database" });
  }
});

app.use("/api/visits", visitPrepTaskRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/password-reset", passwordResetRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/messages", adminMessagesRouter);
app.use("/api/simple-messages", messagesRouter);
app.use("/api/visits", visitRoutes);
app.use("/api/medications", medicationRoutes);
app.use("/api/vitals", vitalRoutes);
app.use("/api/availability", availabilityRoutes);
app.use("/api/caregiver-invitations", caregiverInvitationRoutes);
app.use("/api/caregiver-links", caregiverLinkRoutes);
app.use("/api/caregiver/overview", caregiverOverviewRoutes);
app.use("/api/caregiver/progress", caregiverProgressRoutes);
app.use("/api/caregiver/alerts", caregiverAlertsRoutes);
app.use("/api/caregiver/access", caregiverAccessRoutes);
app.use("/api/caregiver/safety", caregiverSafetyRoutes);
app.use("/api/caregiver/patients", caregiverPatientsRoutes);

// Feature 3 routes
app.use("/api/family-feedback", familyFeedbackRoutes);

// Feature 1 — health records / care plans / patient documents
app.use("/api/care-plans", carePlanRoutes);
app.use("/api/patient-documents", patientDocumentRoutes);
app.use("/api/patients", patientPrivacyRoutes);

// Feature 2 routes
app.use("/api/notifications", notificationRoutes);
app.use("/api/schedule", scheduleRouter);
app.use("/api/hep", hepRoutes);
app.use("/api/records", recordsOverviewRoutes);
app.use("/api/onboarding-invitations", onboardingInvitationRoutes);

// Unknown API routes
app.use("/api", (_req: Request, res: Response) => {
  res.status(404).json({ error: "Not found" });
});

// Last-resort error handler: log the details server-side, never send stack
// traces or database error text to the client.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof CorsRejectedError) {
    return res.status(403).json({ error: "Origin not allowed" });
  }
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ error: "Request body too large" });
  }
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Malformed JSON body" });
  }
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Server error" });
});
