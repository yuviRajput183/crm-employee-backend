import channelPartnerInvitationService from "../services/channelPartnerInvitation.service.js";
import channelPartnerService from "../services/channelPartner.service.js";
import esignService from "../services/esign.service.js";
import ChannelPartner from "../models/ChannelPartner.model.js";
import EsignRequest from "../models/EsignRequest.model.js";
import {
    getBusinessVerificationState,
    updateRegistrationType,
    checkUdyamPan,
    sendUdyamOtp,
    verifyUdyam,
    submitUdyamDeclaration,
    checkGstPan,
    verifyGst,
    submitGstDeclaration,
} from "./channelPartnerBusiness.controller.js";
import Employee from "../models/Employee.model.js";
import ErrorResponse from "../lib/error.res.js";
import SuccessResponse from "../lib/success.res.js";

const sendServiceError = (res, next, error) => {
    const status = error.status || error.statusCode;
    if (status) {
        return res.status(status).json({
            success: false,
            code: error.code || undefined,
            resendAvailableAt: error.resendAvailableAt || undefined,
            message: error.message,
        });
    }
    return next(ErrorResponse.internalServer("An unexpected error occurred. Please try again."));
};

// ============================================================================
// Super Admin Management Controllers
// ============================================================================

export const createInvitation = async (req, res, next) => {
    try {
        const employee = await Employee.findById(req.user.referenceId);
        if (!employee) {
            return next(ErrorResponse.notFound("Employee profile not found."));
        }

        const { expirationOption, expiresAt, maxRegistrations } = req.body;
        const data = await channelPartnerInvitationService.createInvitation({
            creatorId: employee._id,
            groupId: employee.groupId,
            expirationOption,
            expiresAt,
            maxRegistrations,
            req,
        });

        return SuccessResponse.created(res, "Invitation link generated successfully", data);
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const listInvitations = async (req, res, next) => {
    try {
        const employee = await Employee.findById(req.user.referenceId);
        if (!employee) {
            return next(ErrorResponse.notFound("Employee profile not found."));
        }

        const { page = 1, limit = 10, search = "", status = "all" } = req.query;
        const data = await channelPartnerInvitationService.listInvitations({
            groupId: employee.groupId,
            page,
            limit,
            search,
            status,
        });

        return SuccessResponse.ok(res, "Invitation links fetched successfully", data);
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const getInvitationDetails = async (req, res, next) => {
    try {
        const employee = await Employee.findById(req.user.referenceId);
        if (!employee) {
            return next(ErrorResponse.notFound("Employee profile not found."));
        }

        const data = await channelPartnerInvitationService.getInvitationDetails({
            id: req.params.id,
            groupId: employee.groupId,
        });

        return SuccessResponse.ok(res, "Invitation details fetched successfully", data);
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const revokeInvitation = async (req, res, next) => {
    try {
        const employee = await Employee.findById(req.user.referenceId);
        if (!employee) {
            return next(ErrorResponse.notFound("Employee profile not found."));
        }

        const data = await channelPartnerInvitationService.revokeInvitation({
            id: req.params.id,
            groupId: employee.groupId,
            revokedById: employee._id,
        });

        return SuccessResponse.ok(res, "Invitation link revoked successfully", data);
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

// ============================================================================
// Public Validation & Registration Session Controllers
// ============================================================================

export const validateInvitationToken = async (req, res, next) => {
    try {
        const { token } = req.params;
        const invitation = await channelPartnerInvitationService.validateInvitationToken(token);
        const { statusKey, statusLabel } = channelPartnerInvitationService.computeDisplayStatus(invitation);

        return SuccessResponse.ok(res, "Invitation link is valid", {
            valid: true,
            expiresAt: invitation.expiresAt || null,
            noExpiry: !invitation.expiresAt,
            maxRegistrations: invitation.maxRegistrations,
            registrationCount: invitation.registrationCount,
            remainingRegistrations: Math.max(0, invitation.maxRegistrations - invitation.registrationCount),
            status: statusKey,
            statusLabel,
        });
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const startPublicSession = async (req, res, next) => {
    try {
        const { token } = req.body;
        if (!token) {
            return next(ErrorResponse.badRequest("Invitation token is required."));
        }
        const data = await channelPartnerInvitationService.createRegistrationSession(token);
        return SuccessResponse.created(res, "Registration session initialized", data);
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const getPublicSession = async (req, res, next) => {
    try {
        const state = await channelPartnerInvitationService.getPublicSessionState(
            req.registrationSession,
            req.invitation
        );
        return SuccessResponse.ok(res, "Registration session fetched", state);
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const getPublicStatusByMobile = async (req, res, next) => {
    try {
        const data = await channelPartnerInvitationService.getPublicStatusByMobile({
            session: req.registrationSession,
            mobile: req.query.mobile,
        });
        return res.status(200).json({
            success: true,
            ...data,
        });
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const sendPublicOtp = async (req, res, next) => {
    try {
        const { channel, purpose, mobile, email } = req.body;
        const data = await channelPartnerInvitationService.sendPublicOtp({
            session: req.registrationSession,
            channel,
            purpose,
            mobile,
            email,
        });
        return res.status(200).json({
            success: true,
            message: "OTP sent successfully",
            ...data,
        });
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const verifyPublicOtp = async (req, res, next) => {
    try {
        const { channel, purpose, mobile, email, otp } = req.body;
        const data = await channelPartnerInvitationService.verifyPublicOtp({
            session: req.registrationSession,
            channel,
            purpose,
            mobile,
            email,
            otp,
        });
        return res.status(200).json({
            success: true,
            ...data,
        });
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

// ============================================================================
// Public Onboarding Delegation Controllers (Reuse Existing CP Services)
// ============================================================================

const bindSessionPartnerId = (req, res) => {
    const partnerId = req.registrationSession?.channelPartnerId;
    if (!partnerId) {
        res.status(400).json({
            success: false,
            code: "VERIFICATION_INCOMPLETE",
            message: "Please complete mobile and email verification first.",
        });
        return false;
    }
    req.params.channelPartnerId = partnerId.toString();
    return true;
};

export const getPublicPartner = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        const data = await channelPartnerService.getChannelPartner(req, res, next);
        if (data?.data) {
            return res.status(200).json({
                success: true,
                data: channelPartnerInvitationService.sanitizePartnerForPublic(data.data),
            });
        }
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const verifyPublicPan = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        const data = await channelPartnerService.verifyPan(req, res, next);
        if (data) {
            return res.status(200).json({
                success: true,
                data: data.data,
                onboarding: data.onboarding,
                message: data.message,
            });
        }
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const initPublicAadhaarSDK = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        const data = await channelPartnerService.initializeAadhaarSDK(req, res, next);
        if (data) {
            return res.status(200).json({
                success: true,
                data: data.data,
            });
        }
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const verifyPublicAadhaar = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        const data = await channelPartnerService.verifyAadhaar(req, res, next);
        if (data) {
            return res.status(200).json({
                success: true,
                data: data.data,
                onboarding: data.onboarding,
                message: data.message,
            });
        }
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const confirmPublicAadhaar = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        const data = await channelPartnerService.confirmAadhaar(req, res, next);
        if (data) {
            return res.status(200).json({
                success: true,
                message: data.message,
                onboarding: data.onboarding,
            });
        }
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const publicBusinessHandler = (businessFn) => async (req, res, next) => {
    if (!bindSessionPartnerId(req, res)) return;
    return businessFn(req, res, next);
};

export const verifyPublicBank = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        const data = await channelPartnerService.verifyBank(req, res, next);
        if (data) {
            return res.status(200).json({
                success: true,
                data: {
                    ...data.data,
                    bankDetails: data.data.bankDetails,
                },
                message: data.message,
                onboarding: data.onboarding,
            });
        }
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const confirmPublicPartnerDetails = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        const data = await channelPartnerService.confirmPartnerDetails(req, res, next);
        if (data) {
            return res.status(200).json({
                success: true,
                message: data.message,
                onboarding: data.onboarding,
            });
        }
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const uploadPublicDocuments = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;

        const isAlreadyCompleted = req.registrationSession.status === "COMPLETED";
        if (isAlreadyCompleted) {
            const existingCp = await ChannelPartner.findById(req.registrationSession.channelPartnerId);
            if (!existingCp || existingCp.documents?.status !== "REJECTED") {
                return res.status(409).json({
                    success: false,
                    code: "DUPLICATE_SUBMISSION",
                    message: "Documents have already been submitted.",
                });
            }
        }

        const data = await channelPartnerService.uploadDocuments(req, res, next);
        if (!data) return;

        const isFinalSubmit = req.body.isFinalSubmit === "true" || req.body.isFinalSubmit === true;
        if (isFinalSubmit && !isAlreadyCompleted) {
            const completion = await channelPartnerInvitationService.completeInvitationRegistration({
                sessionId: req.registrationSession._id,
                requireDocumentsSubmitted: true,
            });
            return res.status(200).json({
                success: true,
                message: "Channel Partner registration submitted successfully.",
                onboarding: data.onboarding,
                registrationCompleted: true,
                data: completion,
            });
        }

        return res.status(200).json({
            success: true,
            message: data.message,
            onboarding: data.onboarding,
            registrationCompleted: isAlreadyCompleted && isFinalSubmit,
        });
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const generatePublicAgreement = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        const cp = await ChannelPartner.findById(req.registrationSession.channelPartnerId);
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }
        if (cp.documents?.status !== "APPROVED") {
            return next(ErrorResponse.forbidden("Documents must be approved before generating the agreement."));
        }
        const data = await channelPartnerService.generateAgreement(req, res, next);
        if (data) {
            return res.status(200).json({
                success: true,
                message: data.message,
                onboarding: data.onboarding,
                data: {
                    fileName: data.data?.fileName,
                    generatedAt: data.data?.generatedAt,
                },
            });
        }
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const downloadPublicAgreement = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        await channelPartnerService.downloadAgreement(req, res, next);
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const startPublicEsign = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        const channelPartnerId = req.params.channelPartnerId;
        const cp = await ChannelPartner.findById(channelPartnerId);
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }
        if (cp.documents?.status !== "APPROVED") {
            return next(ErrorResponse.forbidden("Documents must be approved before starting eSign."));
        }

        const forceNew = req.body.forceNew === "true" || req.body.forceNew === true;
        const redirectUrl = req.body.redirectUrl;

        const esignRequest = await esignService.startChannelPartnerAgreementEsign({
            channelPartnerId,
            userId: req.invitation?.createdBy || channelPartnerId,
            forceNew,
            redirectUrl,
        });

        return res.status(200).json({
            success: true,
            message: "Aadhaar eSign request created successfully",
            data: {
                esignId: esignRequest._id,
                signingUrl: esignRequest.signingUrl,
                status: esignRequest.status,
            },
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            message: error.message || "Unable to start Aadhaar eSign. Please try again.",
        });
    }
};

export const getPublicActiveEsign = async (req, res, next) => {
    try {
        if (!bindSessionPartnerId(req, res)) return;
        const channelPartnerId = req.params.channelPartnerId;

        const activeEsign = await EsignRequest.findOne({
            channelPartnerId,
            documentType: "CHANNEL_PARTNER_AGREEMENT",
        }).sort({ createdAt: -1 });

        let userEsign = activeEsign;
        if (activeEsign && !["SIGNED", "FAILED", "CANCELLED"].includes(activeEsign.status)) {
            await esignService.getEsignStatus(activeEsign._id);
            userEsign = await EsignRequest.findById(activeEsign._id);
        }

        const adminEsign = await EsignRequest.findOne({
            channelPartnerId,
            documentType: "ADMIN_CHANNEL_PARTNER_AGREEMENT",
        }).sort({ createdAt: -1 });

        let adminSigned = adminEsign?.status === "SIGNED";
        if (adminEsign && !["SIGNED", "FAILED", "CANCELLED"].includes(adminEsign.status)) {
            await esignService.getEsignStatus(adminEsign._id);
            const refreshedAdmin = await EsignRequest.findById(adminEsign._id);
            adminSigned = refreshedAdmin?.status === "SIGNED";
        }

        const cp = await ChannelPartner.findById(channelPartnerId).select("documents.adminSignedAgreementUrl");
        if (cp?.documents?.adminSignedAgreementUrl) {
            adminSigned = true;
        }

        return res.status(200).json({
            success: true,
            data: {
                userEsign: userEsign
                    ? {
                          _id: userEsign._id,
                          status: userEsign.status,
                          signingUrl: userEsign.signingUrl,
                          signedAt: userEsign.signedAt,
                      }
                    : null,
                adminSigned,
            },
        });
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export const completePublicRegistration = async (req, res, next) => {
    try {
        const requireDocs = req.body?.requireDocumentsSubmitted !== false;
        const completion = await channelPartnerInvitationService.completeInvitationRegistration({
            sessionId: req.registrationSession._id,
            requireDocumentsSubmitted: requireDocs,
        });

        return SuccessResponse.ok(res, "Channel Partner registration completed successfully.", completion);
    } catch (error) {
        return sendServiceError(res, next, error);
    }
};

export {
    getBusinessVerificationState,
    updateRegistrationType,
    checkUdyamPan,
    sendUdyamOtp,
    verifyUdyam,
    submitUdyamDeclaration,
    checkGstPan,
    verifyGst,
    submitGstDeclaration,
};
