import express from "express";
import multer from "multer";
import { authenticate, checkIsOwner } from "../middlewares/verifyayth.middleware.js";
import { authenticateRegistrationSession } from "../middlewares/registrationSession.middleware.js";
import {
    createInvitation,
    listInvitations,
    getInvitationDetails,
    revokeInvitation,
    validateInvitationToken,
    startPublicSession,
    getPublicSession,
    getPublicStatusByMobile,
    sendPublicOtp,
    verifyPublicOtp,
    getPublicPartner,
    verifyPublicPan,
    initPublicAadhaarSDK,
    verifyPublicAadhaar,
    confirmPublicAadhaar,
    publicBusinessHandler,
    getBusinessVerificationState,
    updateRegistrationType,
    checkUdyamPan,
    sendUdyamOtp,
    verifyUdyam,
    submitUdyamDeclaration,
    checkGstPan,
    verifyGst,
    submitGstDeclaration,
    verifyPublicBank,
    confirmPublicPartnerDetails,
    uploadPublicDocuments,
    completePublicRegistration,
    generatePublicAgreement,
    downloadPublicAgreement,
    startPublicEsign,
    getPublicActiveEsign,
} from "../controller/channelPartnerInvitation.controller.js";

const router = express.Router();
const upload = multer({ dest: "temp_uploads/" });

// ============================================================================
// Public Endpoints (Token Validation & Session-Authenticated Onboarding)
// ============================================================================
router.get("/validate/:token", validateInvitationToken);
router.post("/public/session", startPublicSession);
router.get(
    "/public/session",
    authenticateRegistrationSession({ requireUncompleted: false }),
    getPublicSession
);
router.get(
    "/public/status",
    authenticateRegistrationSession({ requireUncompleted: true }),
    getPublicStatusByMobile
);
router.post(
    "/public/otp/send",
    authenticateRegistrationSession({ requireUncompleted: true }),
    sendPublicOtp
);
router.post(
    "/public/otp/verify",
    authenticateRegistrationSession({ requireUncompleted: true }),
    verifyPublicOtp
);

// Public KYC & Onboarding Routes (Scoped strictly to req.registrationSession.channelPartnerId)
router.get(
    "/public/partner",
    authenticateRegistrationSession({ requireUncompleted: false }),
    getPublicPartner
);
router.post(
    "/public/pan/verify",
    authenticateRegistrationSession({ requireUncompleted: true }),
    verifyPublicPan
);
router.get(
    "/public/aadhaar/init",
    authenticateRegistrationSession({ requireUncompleted: true }),
    initPublicAadhaarSDK
);
router.post(
    "/public/aadhaar/verify",
    authenticateRegistrationSession({ requireUncompleted: true }),
    verifyPublicAadhaar
);
router.post(
    "/public/aadhaar/confirm",
    authenticateRegistrationSession({ requireUncompleted: true }),
    confirmPublicAadhaar
);

// Business Verification Routes
router.get(
    "/public/business",
    authenticateRegistrationSession({ requireUncompleted: true }),
    publicBusinessHandler(getBusinessVerificationState)
);
router.post(
    "/public/business/registration-type",
    authenticateRegistrationSession({ requireUncompleted: true }),
    publicBusinessHandler(updateRegistrationType)
);
router.post(
    "/public/business/udyam/pan-check",
    authenticateRegistrationSession({ requireUncompleted: true }),
    publicBusinessHandler(checkUdyamPan)
);
router.post(
    "/public/business/udyam/send-otp",
    authenticateRegistrationSession({ requireUncompleted: true }),
    publicBusinessHandler(sendUdyamOtp)
);
router.post(
    "/public/business/udyam/verify",
    authenticateRegistrationSession({ requireUncompleted: true }),
    publicBusinessHandler(verifyUdyam)
);
router.post(
    "/public/business/udyam/declaration",
    authenticateRegistrationSession({ requireUncompleted: true }),
    publicBusinessHandler(submitUdyamDeclaration)
);
router.post(
    "/public/business/gst/pan-check",
    authenticateRegistrationSession({ requireUncompleted: true }),
    publicBusinessHandler(checkGstPan)
);
router.post(
    "/public/business/gst/verify",
    authenticateRegistrationSession({ requireUncompleted: true }),
    publicBusinessHandler(verifyGst)
);
router.post(
    "/public/business/gst/declaration",
    authenticateRegistrationSession({ requireUncompleted: true }),
    publicBusinessHandler(submitGstDeclaration)
);

// Bank & Documents
router.post(
    "/public/bank/verify",
    authenticateRegistrationSession({ requireUncompleted: true }),
    verifyPublicBank
);
router.post(
    "/public/bank/confirm-details",
    authenticateRegistrationSession({ requireUncompleted: true }),
    confirmPublicPartnerDetails
);
router.post(
    "/public/documents",
    authenticateRegistrationSession({ requireUncompleted: false }),
    upload.any(),
    uploadPublicDocuments
);
router.post(
    "/public/complete",
    authenticateRegistrationSession({ requireUncompleted: true }),
    completePublicRegistration
);
router.post(
    "/public/agreement/generate",
    authenticateRegistrationSession({ requireUncompleted: false }),
    generatePublicAgreement
);
router.get(
    "/public/agreement/download",
    authenticateRegistrationSession({ requireUncompleted: false }),
    downloadPublicAgreement
);
router.post(
    "/public/esign/start",
    authenticateRegistrationSession({ requireUncompleted: false }),
    startPublicEsign
);
router.get(
    "/public/esign/active",
    authenticateRegistrationSession({ requireUncompleted: false }),
    getPublicActiveEsign
);

// ============================================================================
// Super Admin Only Management Endpoints
// ============================================================================
router.post("/", authenticate, checkIsOwner, createInvitation);
router.get("/", authenticate, checkIsOwner, listInvitations);
router.get("/:id", authenticate, checkIsOwner, getInvitationDetails);
router.patch("/:id/revoke", authenticate, checkIsOwner, revokeInvitation);

export default router;
