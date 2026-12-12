import express from "express";
import cors from "cors";
import "dotenv/config";
import { connectDB } from "./utils/db.js";
import errorHandler from "./middlewares/error.handler.js";
import authRoutes from "./routes/auth.route.js";
import employeeRoutes from "./routes/employee.route.js";
import userRoutes from "./routes/user.route.js";
import advisorRoutes from "./routes/advisor.route.js";
import departmentRoutes from "./routes/department.route.js";
import cityRoutes from "./routes/city.route.js";
import bankRoutes from "./routes/bank.route.js";
import bankerRoutes from "./routes/banker.route.js";
import processedByRoutes from "./routes/processedBy.route.js";
import payoutRoutes from "./routes/payout.route.js";
import sliderRoutes from "./routes/slider.route.js";
import leadRoutes from "./routes/lead.route.js";
import advisorPayoutRoutes from "./routes/advisorPayout.route.js";
import invoicesRoutes from "./routes/invoices.route.js";
import receivableRoutes from "./routes/receivable.route.js";
import payablesRoutes from "./routes/payables.route.js";
import reportsRoutes from "./routes/reports.route.js";
import locationRoutes from "./routes/location.route.js";
import serviceProviderRoutes from "./routes/serviceProvider.route.js";
import productRoutes from "./routes/product.route.js";
import accountLeadRoutes from "./routes/accountLead.routes.js";
import leadStagesRoutes from "./routes/leadStages.routes.js";
import trancheRoutes from "./routes/tranche.route.js";
import otpRoutes from "./routes/otp.route.js";
import channelPartnerRoutes from "./routes/channelPartner.route.js";
import channelPartnerCodeRoutes from "./routes/channelPartnerCode.route.js";
import channelPartnerInvitationRoutes from "./routes/channelPartnerInvitation.route.js";
import esignRoutes from "./routes/esign.routes.js";
import udyamRoutes from "./routes/udyam.route.js";
import cibilReportRoutes from "./routes/cibilReport.route.js";
import accountInvoiceRoutes from "./routes/accountInvoice.routes.js";
import reportedBundleRoutes from "./routes/reportedBundle.routes.js";

const app = express();
const port = process.env.PORT || 4000;
const DATABASE_URL = process.env.DATABASE_URL || "";

if (process.env.NODE_ENV !== "test") {
  connectDB(DATABASE_URL);
}

const allowedOrigins = [
  "http://localhost:5173",
  ...(process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(",").map((u) => u.trim()) : []),
];

app.use(express.json());
app.use(cors((req, callback) => {
  const origin = req.header("Origin");
  if (!origin || allowedOrigins.includes(origin)) {
    return callback(null, { origin: true, credentials: true });
  }
  try {
    const originHost = new URL(origin).hostname;
    const reqHost = (req.get("x-forwarded-host") || req.get("host") || "").split(":")[0];
    if (originHost && reqHost && originHost === reqHost) {
      return callback(null, { origin: true, credentials: true });
    }
  } catch {
    // Ignore malformed origin
  }
  return callback(null, { origin: false, credentials: true });
}));
app.use('/uploads', express.static('uploads'));

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/employees', employeeRoutes);
app.use('/api/v1/users', userRoutes);
app.use('/api/v1/advisors', advisorRoutes);
app.use('/api/v1/departments', departmentRoutes);
app.use('/api/v1/cities', cityRoutes);
app.use('/api/v1/banks', bankRoutes);
app.use('/api/v1/bankers', bankerRoutes);
app.use('/api/v1/processedBy', processedByRoutes);
app.use('/api/v1/payouts', payoutRoutes);
app.use('/api/v1/sliders', sliderRoutes);
app.use('/api/v1/leads', leadRoutes);
app.use('/api/v1/advisorPayouts', advisorPayoutRoutes);
app.use('/api/v1/invoices', invoicesRoutes);
app.use('/api/v1/receivables', receivableRoutes);
app.use('/api/v1/payables', payablesRoutes);
app.use('/api/v1/reports', reportsRoutes);
// app.use('/api/v1/license', licenseRoutes);
app.use('/api/v1/locations', locationRoutes);
app.use('/api/v1/service-providers', serviceProviderRoutes);
app.use('/api/v1/products', productRoutes);
app.use('/api/v1/account-leads', accountLeadRoutes);
app.use('/api/v1/lead-stages', leadStagesRoutes);
app.use('/api/v1/tranches', trancheRoutes);
app.use('/api/v1/otp', otpRoutes);
app.use('/api/v1/channel-partners', channelPartnerRoutes);
app.use('/api/v1/channel-partner-codes', channelPartnerCodeRoutes);
app.use('/api/v1/channel-partner-invitations', channelPartnerInvitationRoutes);
app.use('/api/v1/esign', esignRoutes);
app.use('/api/v1/udyam', udyamRoutes);
app.use('/api/v1/cibil-reports', cibilReportRoutes);
app.use('/api/v1/account-invoices', accountInvoiceRoutes);
app.use('/api/v1/reported-bundles', reportedBundleRoutes);

app.get("/", (req, res) => {
  res.send("Hello World!");
});

app.use(errorHandler);

if (process.env.NODE_ENV !== "test") {
  app.listen(port, () => {
    console.log(`Server is running on port ${port}`);
  });
}

export default app;


