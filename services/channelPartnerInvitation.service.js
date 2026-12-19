import crypto from "crypto";
import mongoose from "mongoose";
import ChannelPartner from "../models/ChannelPartner.model.js";
import ChannelPartnerInvitation from "../models/ChannelPartnerInvitation.model.js";
import ChannelPartnerRegistrationSession from "../models/ChannelPartnerRegistrationSession.model.js";
import Employee from "../models/Employee.model.js";
import Otp from "../models/Otp.model.js";
import channelPartnerService from "./channelPartner.service.js";
import otpService from "./otp.service.js";
import emailService from "./email.service.js";
import whatsappMessageService from "./whatsappMessage.service.js";
import { runWithOptionalTransaction } from "../utils/transaction.util.js";

const FEATURE_NAME = "channel_partner_registration";
const EXPIRATION_PRESET_DAYS = {
    "1_day": 1,
    "7_days": 7,
    "15_days": 15,
    "30_days": 30,
};
const MAX_REGISTRATION_LIMIT = 10000;
const SESSION_DURATION_HOURS = 24;

const createHttpError = (status, message, code = null, extra = {}) => {
    const error = new Error(message);
    error.status = status;
    if (code) error.code = code;
    Object.assign(error, extra);
    return error;
};

class ChannelPartnerInvitationService {
    generateRawToken() {
        return crypto.randomBytes(32).toString("hex");
    }

    hashToken(rawToken) {
        return crypto.createHash("sha256").update(String(rawToken)).digest("hex");
    }

    buildRegistrationUrl(rawToken, req = null) {
        const isLocalUrl = (u) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(String(u || ""));
        let baseUrl = null;

        if (req && typeof req.get === "function") {
            const originHeader = req.get("origin");
            if (originHeader && /^https?:\/\//i.test(originHeader)) {
                baseUrl = originHeader;
            } else {
                const refererHeader = req.get("referer");
                if (refererHeader) {
                    try {
                        baseUrl = new URL(refererHeader).origin;
                    } catch {
                        // Ignore malformed referer
                    }
                }
            }

            if (!baseUrl) {
                const forwardedHost = req.get("x-forwarded-host") || req.get("host");
                const forwardedProto = (req.get("x-forwarded-proto") || req.protocol || "http").split(",")[0].trim();
                const configuredBase = process.env.FRONTEND_URL
                    ? process.env.FRONTEND_URL.split(",")[0].trim()
                    : "";

                if (configuredBase && (!isLocalUrl(configuredBase) || !forwardedHost || isLocalUrl(`${forwardedProto}://${forwardedHost}`))) {
                    baseUrl = configuredBase;
                } else if (forwardedHost) {
                    baseUrl = `${forwardedProto}://${forwardedHost.split(",")[0].trim()}`;
                }
            }
        }

        if (!baseUrl) {
            const configuredFallback = process.env.FRONTEND_URL
                ? process.env.FRONTEND_URL.split(",")[0].trim()
                : "";
            baseUrl = configuredFallback || "http://localhost:5173";
        }

        return `${String(baseUrl).replace(/\/+$/, "")}/cp-register/${rawToken}`;
    }

    computeDisplayStatus(invitation, now = new Date()) {
        if (!invitation) return { statusKey: "invalid", statusLabel: "Invalid" };
        if (invitation.status === "revoked") {
            return { statusKey: "revoked", statusLabel: "Revoked" };
        }
        if ((invitation.registrationCount || 0) >= (invitation.maxRegistrations || 1)) {
            return { statusKey: "used", statusLabel: "Used / Limit Reached" };
        }
        if (invitation.expiresAt && now >= new Date(invitation.expiresAt)) {
            return { statusKey: "expired", statusLabel: "Expired" };
        }
        return { statusKey: "active", statusLabel: "Active" };
    }

    _resolveExpiresAt({ expirationOption, expiresAt }) {
        const allowedOptions = new Set([
            "1_day",
            "7_days",
            "15_days",
            "30_days",
            "no_expiry",
            "never",
            "unlimited",
            "custom",
        ]);
        if (expirationOption !== undefined && expirationOption !== null && expirationOption !== "" && !allowedOptions.has(expirationOption)) {
            throw createHttpError(400, "Invalid expiration option.", "INVALID_EXPIRATION");
        }
        if (expirationOption === "no_expiry" || expirationOption === "never" || expirationOption === "unlimited") {
            return null;
        }
        const now = new Date();
        if (expirationOption && EXPIRATION_PRESET_DAYS[expirationOption]) {
            const target = new Date(now);
            target.setDate(target.getDate() + EXPIRATION_PRESET_DAYS[expirationOption]);
            return target;
        }
        if (!expiresAt) {
            throw createHttpError(400, "Expiration option or custom expiration date is required.", "INVALID_EXPIRATION");
        }
        const parsed = new Date(expiresAt);
        if (Number.isNaN(parsed.getTime())) {
            throw createHttpError(400, "Invalid expiration date.", "INVALID_EXPIRATION");
        }
        if (parsed <= now) {
            throw createHttpError(400, "Expiration date must be in the future.", "INVALID_EXPIRATION");
        }
        return parsed;
    }

    _resolveMaxRegistrations(maxRegistrations) {
        if (maxRegistrations === undefined || maxRegistrations === null || maxRegistrations === "") {
            return 1;
        }
        const parsed = Number(maxRegistrations);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_REGISTRATION_LIMIT) {
            throw createHttpError(
                400,
                `Maximum registrations must be a whole number between 1 and ${MAX_REGISTRATION_LIMIT}.`,
                "INVALID_MAX_REGISTRATIONS"
            );
        }
        return parsed;
    }

    async createInvitation({ creatorId, groupId, expirationOption, expiresAt, maxRegistrations, req = null }) {
        const resolvedExpiresAt = this._resolveExpiresAt({ expirationOption, expiresAt });
        const resolvedMaxRegistrations = this._resolveMaxRegistrations(maxRegistrations);

        const rawToken = this.generateRawToken();
        const tokenHash = this.hashToken(rawToken);

        const invitation = await ChannelPartnerInvitation.create({
            tokenHash,
            feature: FEATURE_NAME,
            createdBy: creatorId,
            groupId,
            expiresAt: resolvedExpiresAt,
            maxRegistrations: resolvedMaxRegistrations,
            registrationCount: 0,
            status: "active",
        });

        const registrationUrl = this.buildRegistrationUrl(rawToken, req);
        const { statusKey, statusLabel } = this.computeDisplayStatus(invitation);

        return {
            _id: invitation._id,
            expiresAt: invitation.expiresAt,
            noExpiry: !invitation.expiresAt,
            maxRegistrations: invitation.maxRegistrations,
            registrationCount: invitation.registrationCount,
            remainingRegistrations: invitation.maxRegistrations - invitation.registrationCount,
            status: statusKey,
            statusLabel,
            createdAt: invitation.createdAt,
            registrationUrl,
        };
    }

    _validateInvitationDocument(invitation, now = new Date()) {
        if (!invitation) {
            throw createHttpError(404, "This invitation link is invalid.", "INVALID_TOKEN");
        }
        if (invitation.feature !== FEATURE_NAME) {
            throw createHttpError(400, "This invitation link is not valid for Channel Partner registration.", "INVALID_FEATURE");
        }
        if (invitation.status === "revoked") {
            throw createHttpError(410, "This invitation link has been revoked by the administrator.", "INVITATION_REVOKED");
        }
        if (invitation.expiresAt && now >= new Date(invitation.expiresAt)) {
            throw createHttpError(410, "This invitation link has expired.", "INVITATION_EXPIRED");
        }
        if (invitation.registrationCount >= invitation.maxRegistrations) {
            throw createHttpError(410, "This invitation link has reached its maximum registration limit.", "INVITATION_LIMIT_REACHED");
        }
        return invitation;
    }

    async validateInvitationToken(rawToken, { session = null } = {}) {
        if (!rawToken || typeof rawToken !== "string" || !/^[a-f0-9]{64}$/i.test(rawToken.trim())) {
            throw createHttpError(404, "This invitation link is invalid.", "INVALID_TOKEN");
        }
        const tokenHash = this.hashToken(rawToken.trim());
        const query = ChannelPartnerInvitation.findOne({ tokenHash }).select("-tokenHash");
        if (session) query.session(session);
        const invitation = await query;
        return this._validateInvitationDocument(invitation);
    }

    async validateInvitationById(invitationId, { session = null } = {}) {
        if (!mongoose.Types.ObjectId.isValid(invitationId)) {
            throw createHttpError(404, "Invitation not found.", "INVALID_TOKEN");
        }
        const query = ChannelPartnerInvitation.findById(invitationId).select("-tokenHash");
        if (session) query.session(session);
        const invitation = await query;
        return this._validateInvitationDocument(invitation);
    }

    async listInvitations({ groupId, page = 1, limit = 10, search = "", status = "all" }) {
        const parsedPage = Math.max(1, parseInt(page, 10) || 1);
        const parsedLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
        const skip = (parsedPage - 1) * parsedLimit;
        const now = new Date();

        const query = { groupId };
        const andConditions = [];

        if (status === "active") {
            query.status = "active";
            andConditions.push({ $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] });
            query.$expr = { $lt: ["$registrationCount", "$maxRegistrations"] };
        } else if (status === "used") {
            query.status = "active";
            query.$expr = { $gte: ["$registrationCount", "$maxRegistrations"] };
        } else if (status === "expired") {
            query.status = "active";
            query.expiresAt = { $ne: null, $lte: now };
            query.$expr = { $lt: ["$registrationCount", "$maxRegistrations"] };
        } else if (status === "revoked") {
            query.status = "revoked";
        }

        const trimmedSearch = String(search || "").trim();
        if (trimmedSearch) {
            const escaped = trimmedSearch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const searchRegex = new RegExp(escaped, "i");

            const matchingCreators = await Employee.find({
                groupId,
                $or: [{ name: searchRegex }, { email: searchRegex }],
            }).select("_id");
            const creatorIds = matchingCreators.map((e) => e._id);

            const orConditions = [
                { "registrations.applicationNumber": searchRegex },
                { "registrations.mobile": searchRegex },
                { "registrations.email": searchRegex },
            ];
            if (creatorIds.length > 0) {
                orConditions.push({ createdBy: { $in: creatorIds } });
            }
            if (mongoose.Types.ObjectId.isValid(trimmedSearch)) {
                orConditions.push({ _id: new mongoose.Types.ObjectId(trimmedSearch) });
            }
            andConditions.push({ $or: orConditions });
        }

        if (andConditions.length > 0) {
            query.$and = andConditions;
        }

        const [records, totalCount] = await Promise.all([
            ChannelPartnerInvitation.find(query)
                .select("-tokenHash")
                .populate("createdBy", "name email")
                .populate("revokedBy", "name email")
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(parsedLimit)
                .lean(),
            ChannelPartnerInvitation.countDocuments(query),
        ]);

        const invitations = records.map((inv) => {
            const { statusKey, statusLabel } = this.computeDisplayStatus(inv, now);
            return {
                _id: inv._id,
                createdAt: inv.createdAt,
                expiresAt: inv.expiresAt,
                noExpiry: !inv.expiresAt,
                maxRegistrations: inv.maxRegistrations,
                registrationCount: inv.registrationCount,
                remainingRegistrations: Math.max(0, inv.maxRegistrations - inv.registrationCount),
                createdBy: inv.createdBy,
                revokedAt: inv.revokedAt,
                revokedBy: inv.revokedBy,
                status: statusKey,
                statusLabel,
                rawStatus: inv.status,
            };
        });

        return {
            invitations,
            totalCount,
            currentPage: parsedPage,
            totalPages: Math.max(1, Math.ceil(totalCount / parsedLimit)),
        };
    }

    async getInvitationDetails({ id, groupId }) {
        if (!mongoose.Types.ObjectId.isValid(id)) {
            throw createHttpError(400, "Invalid invitation ID.", "INVALID_ID");
        }

        const inv = await ChannelPartnerInvitation.findOne({ _id: id, groupId })
            .select("-tokenHash")
            .populate("createdBy", "name email")
            .populate("revokedBy", "name email")
            .populate(
                "registrations.channelPartnerId",
                "applicationNumber applicationStatus code status mobile email panDetails.fullName aadhaarDetails.fullName businessDetails.udyam.enterpriseName businessDetails.gst.legalName createdAt registrationCompletedAt"
            )
            .lean();

        if (!inv) {
            throw createHttpError(404, "Invitation not found.", "NOT_FOUND");
        }

        const now = new Date();
        const { statusKey, statusLabel } = this.computeDisplayStatus(inv, now);

        const registrations = (inv.registrations || []).map((reg) => {
            const cp = reg.channelPartnerId;
            const partnerName =
                cp?.businessDetails?.udyam?.enterpriseName ||
                cp?.businessDetails?.gst?.legalName ||
                cp?.panDetails?.fullName ||
                cp?.aadhaarDetails?.fullName ||
                null;
            return {
                channelPartnerId: cp?._id || reg.channelPartnerId,
                applicationNumber: cp?.applicationNumber || reg.applicationNumber,
                code: cp?.code || null,
                partnerName,
                mobile: cp?.mobile || reg.mobile,
                email: cp?.email || reg.email,
                partnerStatus: cp?.status || null,
                applicationStatus: cp?.applicationStatus || null,
                registeredAt: reg.registeredAt,
            };
        });

        return {
            _id: inv._id,
            createdAt: inv.createdAt,
            updatedAt: inv.updatedAt,
            expiresAt: inv.expiresAt,
            noExpiry: !inv.expiresAt,
            maxRegistrations: inv.maxRegistrations,
            registrationCount: inv.registrationCount,
            remainingRegistrations: Math.max(0, inv.maxRegistrations - inv.registrationCount),
            createdBy: inv.createdBy,
            revokedAt: inv.revokedAt,
            revokedBy: inv.revokedBy,
            status: statusKey,
            statusLabel,
            rawStatus: inv.status,
            registrations,
        };
    }

    async revokeInvitation({ id, groupId, revokedById }) {
        if (!mongoose.Types.ObjectId.isValid(id)) {
            throw createHttpError(400, "Invalid invitation ID.", "INVALID_ID");
        }

        const inv = await ChannelPartnerInvitation.findOne({ _id: id, groupId });
        if (!inv) {
            throw createHttpError(404, "Invitation not found.", "NOT_FOUND");
        }
        if (inv.status === "revoked") {
            throw createHttpError(400, "Invitation is already revoked.", "ALREADY_REVOKED");
        }

        inv.status = "revoked";
        inv.revokedAt = new Date();
        inv.revokedBy = revokedById;
        await inv.save();

        await ChannelPartnerRegistrationSession.updateMany(
            { invitationId: inv._id, status: "IN_PROGRESS" },
            { $set: { status: "CANCELLED" } }
        );

        const { statusKey, statusLabel } = this.computeDisplayStatus(inv);
        return {
            _id: inv._id,
            status: statusKey,
            statusLabel,
            revokedAt: inv.revokedAt,
        };
    }

    async createRegistrationSession(rawToken) {
        const invitation = await this.validateInvitationToken(rawToken);
        const now = new Date();
        const sessionMaxExpiry = new Date(now.getTime() + SESSION_DURATION_HOURS * 60 * 60 * 1000);
        const expiresAt =
            invitation.expiresAt && new Date(invitation.expiresAt) < sessionMaxExpiry
                ? new Date(invitation.expiresAt)
                : sessionMaxExpiry;

        const rawSessionToken = this.generateRawToken();
        const sessionTokenHash = this.hashToken(rawSessionToken);

        await ChannelPartnerRegistrationSession.create({
            sessionTokenHash,
            invitationId: invitation._id,
            status: "IN_PROGRESS",
            currentStage: 1,
            expiresAt,
        });

        return {
            sessionToken: rawSessionToken,
            expiresAt,
            invitation: {
                expiresAt: invitation.expiresAt || null,
                noExpiry: !invitation.expiresAt,
                maxRegistrations: invitation.maxRegistrations,
                registrationCount: invitation.registrationCount,
                remainingRegistrations: Math.max(0, invitation.maxRegistrations - invitation.registrationCount),
            },
        };
    }

    async validateRegistrationSession(rawSessionToken, { requireUncompleted = true } = {}) {
        if (!rawSessionToken || typeof rawSessionToken !== "string") {
            throw createHttpError(401, "Registration session token is missing.", "SESSION_MISSING");
        }

        const sessionTokenHash = this.hashToken(rawSessionToken.trim());
        const session = await ChannelPartnerRegistrationSession.findOne({ sessionTokenHash });

        if (!session) {
            throw createHttpError(401, "Invalid registration session.", "SESSION_INVALID");
        }

        const now = new Date();
        if (now >= new Date(session.expiresAt) || session.status === "EXPIRED") {
            if (session.status === "IN_PROGRESS") {
                session.status = "EXPIRED";
                await session.save();
            }
            throw createHttpError(401, "Registration session has expired. Please reopen the invitation link.", "SESSION_EXPIRED");
        }

        if (requireUncompleted && session.status === "COMPLETED") {
            throw createHttpError(409, "Registration has already been completed for this session.", "SESSION_ALREADY_COMPLETED");
        }

        // Revalidate invitation unless session is already completed (completed view can still continue post-submission stages 7-9)
        let invitation;
        if (session.status === "COMPLETED") {
            invitation = await ChannelPartnerInvitation.findById(session.invitationId).select("-tokenHash");
            if (!invitation) {
                throw createHttpError(404, "Invitation not found.", "INVALID_TOKEN");
            }
            if (invitation.status === "revoked") {
                throw createHttpError(410, "This invitation link has been revoked by the administrator.", "INVITATION_REVOKED");
            }
        } else {
            try {
                invitation = await this.validateInvitationById(session.invitationId);
            } catch (err) {
                if (
                    ["INVITATION_REVOKED", "INVITATION_EXPIRED", "INVITATION_LIMIT_REACHED"].includes(err?.code) &&
                    session.status === "IN_PROGRESS"
                ) {
                    session.status = "CANCELLED";
                    await session.save().catch(() => {});
                    if (session.channelPartnerId) {
                        await ChannelPartner.deleteOne({
                            _id: session.channelPartnerId,
                            registrationSource: "INVITATION_LINK",
                            registrationCompletedAt: null,
                            $or: [{ code: { $exists: false } }, { code: null }],
                        }).catch(() => {});
                    }
                }
                throw err;
            }
        }

        if (session.status === "CANCELLED") {
            throw createHttpError(403, "This registration session is no longer active.", "SESSION_CANCELLED");
        }

        return { session, invitation };
    }

    sanitizePartnerForPublic(cp) {
        if (!cp) return null;
        const plain = typeof cp.toObject === "function" ? cp.toObject() : { ...cp };
        return {
            _id: plain._id,
            applicationNumber: plain.applicationNumber,
            applicationStatus: plain.applicationStatus,
            mobile: plain.mobile,
            email: plain.email,
            mobileVerified: plain.mobileVerified,
            emailVerified: plain.emailVerified,
            pan: plain.pan,
            panVerified: plain.panVerified,
            panDetails: plain.panDetails,
            authPan: plain.authPan,
            authPanVerified: plain.authPanVerified,
            authPanDetails: plain.authPanDetails,
            aadhaar: plain.aadhaar,
            aadhaarVerified: plain.aadhaarVerified,
            aadhaarConfirmed: plain.aadhaarConfirmed,
            aadhaarDetails: plain.aadhaarDetails,
            businessDetails: plain.businessDetails,
            bankDetails: plain.bankDetails,
            documents: plain.documents,
            agreement: plain.agreement
                ? {
                      generated: plain.agreement.generated,
                      generatedAt: plain.agreement.generatedAt,
                      fileName: plain.agreement.fileName,
                  }
                : undefined,
            code: plain.code || null,
            currentStage: plain.currentStage,
            completedStages: plain.completedStages,
            status: plain.status,
            registrationCompletedAt: plain.registrationCompletedAt,
        };
    }

    async getPublicSessionState(session, invitation = null) {
        let cp = null;
        if (session.channelPartnerId) {
            cp = await ChannelPartner.findById(session.channelPartnerId);
        }

        const resolvedInvitation =
            invitation || (await ChannelPartnerInvitation.findById(session.invitationId).select("-tokenHash"));

        let mobileOtpExpiresAt = null;
        let emailOtpExpiresAt = null;
        let mobileResendAvailableAt = null;
        let emailResendAvailableAt = null;
        let isMobileOtpSent = false;
        let isEmailOtpSent = false;
        const now = new Date();

        if (!session.mobileVerified) {
            const activeMobileOtp = await Otp.findOne({
                registrationSessionId: session._id,
                channel: "mobile",
                expiresAt: { $gt: now },
            }).sort({ createdAt: -1 });
            if (activeMobileOtp) {
                mobileOtpExpiresAt = activeMobileOtp.expiresAt;
                mobileResendAvailableAt = activeMobileOtp.resendAvailableAt;
                isMobileOtpSent = true;
            }
        }

        if (session.mobileVerified && !session.emailVerified && session.email) {
            const activeEmailOtp = await Otp.findOne({
                registrationSessionId: session._id,
                channel: "email",
                expiresAt: { $gt: now },
            }).sort({ createdAt: -1 });
            if (activeEmailOtp) {
                emailOtpExpiresAt = activeEmailOtp.expiresAt;
                emailResendAvailableAt = activeEmailOtp.resendAvailableAt;
                isEmailOtpSent = true;
            }
        }

        const sanitizedCp = this.sanitizePartnerForPublic(cp);

        return {
            sessionStatus: session.status,
            sessionExpiresAt: session.expiresAt,
            completedAt: session.completedAt,
            channelPartnerId: cp ? cp._id.toString() : null,
            applicationNumber: cp?.applicationNumber || null,
            currentStage: cp?.currentStage || session.currentStage || 1,
            completedStages: cp?.completedStages || [],
            mobileVerified: session.mobileVerified,
            emailVerified: session.emailVerified,
            mobile: cp?.mobile || session.mobile || "",
            email: cp?.email || session.email || "",
            mobileOtpExpiresAt,
            emailOtpExpiresAt,
            mobileResendAvailableAt,
            emailResendAvailableAt,
            isMobileOtpSent,
            isEmailOtpSent,
            invitation: resolvedInvitation
                ? {
                      expiresAt: resolvedInvitation.expiresAt || null,
                      noExpiry: !resolvedInvitation.expiresAt,
                      maxRegistrations: resolvedInvitation.maxRegistrations,
                      registrationCount: resolvedInvitation.registrationCount,
                      remainingRegistrations: Math.max(
                          0,
                          (resolvedInvitation.maxRegistrations || 1) - (resolvedInvitation.registrationCount || 0)
                      ),
                  }
                : null,
            partner: sanitizedCp,
        };
    }

    async _attachSessionToPartner(session, existingCp) {
        session.channelPartnerId = existingCp._id;
        session.mobile = existingCp.mobile;
        session.mobileVerified = Boolean(existingCp.mobileVerified);
        if (existingCp.email) session.email = existingCp.email;
        session.emailVerified = Boolean(existingCp.emailVerified);
        session.currentStage = existingCp.currentStage || session.currentStage || 1;
        if (existingCp.registrationCompletedAt) {
            session.status = "COMPLETED";
            session.completedAt = existingCp.registrationCompletedAt;
        }
        await session.save();
        return {
            existingChannelPartner: true,
            mobileVerified: Boolean(existingCp.mobileVerified),
            emailVerified: Boolean(existingCp.emailVerified),
            currentStage: existingCp.currentStage || 1,
            completedStages: existingCp.completedStages || [],
            channelPartnerId: existingCp._id.toString(),
            mobile: existingCp.mobile,
            email: existingCp.email || "",
            message: "Mobile number recognized. Resuming Channel Partner onboarding...",
        };
    }

    async _cleanupOrphanedDraftPartnerIfDead(existingCp) {
        if (
            !existingCp ||
            existingCp.registrationSource !== "INVITATION_LINK" ||
            existingCp.registrationCompletedAt ||
            existingCp.code ||
            !existingCp.invitationId
        ) {
            return false;
        }

        const prevInv = await ChannelPartnerInvitation.findById(existingCp.invitationId).select("-tokenHash");
        let isDead = false;
        try {
            this._validateInvitationDocument(prevInv);
        } catch {
            isDead = true;
        }

        if (!isDead) {
            return false;
        }

        await ChannelPartnerRegistrationSession.updateMany(
            { channelPartnerId: existingCp._id, status: "IN_PROGRESS" },
            { $set: { status: "CANCELLED" } }
        ).catch(() => {});

        const delResult = await ChannelPartner.deleteOne({
            _id: existingCp._id,
            registrationSource: "INVITATION_LINK",
            registrationCompletedAt: null,
            $or: [{ code: { $exists: false } }, { code: null }],
        });
        return delResult.deletedCount > 0;
    }

    async getPublicStatusByMobile({ session, mobile }) {
        await this.validateInvitationById(session.invitationId);
        const target = String(mobile || "").replace(/[^0-9]/g, "");
        if (!/^[0-9]{10}$/.test(target)) {
            throw createHttpError(400, "Please enter a valid 10-digit mobile number.");
        }

        const existingCp = await ChannelPartner.findOne({ mobile: target });
        if (existingCp) {
            if (String(existingCp.invitationId || "") === String(session.invitationId)) {
                if (existingCp.mobileVerified) {
                    return await this._attachSessionToPartner(session, existingCp);
                }
                throw createHttpError(404, "Channel Partner verification not completed yet.");
            }
            const cleaned = await this._cleanupOrphanedDraftPartnerIfDead(existingCp);
            if (!cleaned) {
                throw createHttpError(409, "This mobile number is already registered with another Channel Partner.");
            }
        }

        const priorSession = await ChannelPartnerRegistrationSession.findOne({
            invitationId: session.invitationId,
            mobile: target,
            mobileVerified: true,
            _id: { $ne: session._id },
            status: "IN_PROGRESS",
        }).sort({ updatedAt: -1 });

        if (priorSession) {
            session.mobile = target;
            session.mobileVerified = true;
            session.currentStage = Math.max(session.currentStage || 1, 2);
            await session.save();
            return {
                existingChannelPartner: true,
                mobileVerified: true,
                emailVerified: false,
                currentStage: session.currentStage,
                completedStages: [1],
                channelPartnerId: null,
                mobile: target,
                email: priorSession.email || "",
                message: "Mobile number recognized. Resuming Channel Partner onboarding...",
            };
        }

        throw createHttpError(404, "Channel Partner not found.");
    }

    async sendPublicOtp({ session, channel, purpose, mobile, email }) {
        await this.validateInvitationById(session.invitationId);

        if (!channel || !purpose) {
            throw createHttpError(400, "Channel and purpose are required.");
        }

        let target;
        if (channel === "mobile") {
            if (purpose !== "channel_partner_mobile") {
                throw createHttpError(400, "Invalid OTP purpose for mobile verification.");
            }
            target = String(mobile || "").replace(/[^0-9]/g, "");
            if (!/^[0-9]{10}$/.test(target)) {
                throw createHttpError(400, "Please enter a valid 10-digit mobile number.");
            }
            if (session.mobileVerified) {
                if (session.channelPartnerId) {
                    const currentCp = await ChannelPartner.findById(session.channelPartnerId);
                    if (currentCp) {
                        return await this._attachSessionToPartner(session, currentCp);
                    }
                }
                throw createHttpError(400, "Mobile number is already verified for this registration session.");
            }

            const existingCp = await ChannelPartner.findOne({ mobile: target });
            if (existingCp) {
                if (String(existingCp.invitationId || "") === String(session.invitationId)) {
                    if (existingCp.mobileVerified) {
                        return await this._attachSessionToPartner(session, existingCp);
                    }
                } else {
                    const cleaned = await this._cleanupOrphanedDraftPartnerIfDead(existingCp);
                    if (!cleaned) {
                        throw createHttpError(
                            409,
                            "This mobile number is already registered with another Channel Partner."
                        );
                    }
                }
            }

            const priorSession = await ChannelPartnerRegistrationSession.findOne({
                invitationId: session.invitationId,
                mobile: target,
                mobileVerified: true,
                _id: { $ne: session._id },
                status: "IN_PROGRESS",
            }).sort({ updatedAt: -1 });

            if (priorSession) {
                session.mobile = target;
                session.mobileVerified = true;
                session.currentStage = Math.max(session.currentStage || 1, 2);
                await session.save();
                return {
                    existingChannelPartner: true,
                    mobileVerified: true,
                    emailVerified: false,
                    currentStage: session.currentStage,
                    completedStages: [1],
                    channelPartnerId: null,
                    mobile: target,
                    email: priorSession.email || "",
                    message: "Mobile number recognized. Resuming Channel Partner onboarding...",
                };
            }

            session.mobile = target;
            await session.save();
        } else if (channel === "email") {
            if (purpose !== "channel_partner_email") {
                throw createHttpError(400, "Invalid OTP purpose for email verification.");
            }
            if (!session.mobileVerified || !session.mobile) {
                throw createHttpError(400, "Mobile number must be verified first.");
            }
            target = String(email || "").trim().toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
                throw createHttpError(400, "Please enter a valid email address.");
            }
            if (session.emailVerified) {
                throw createHttpError(400, "Email is already verified for this registration session.");
            }

            const existingCp = await ChannelPartner.findOne({ email: target });
            if (existingCp) {
                const sameInvitation = String(existingCp.invitationId || "") === String(session.invitationId);
                const samePartner = !session.channelPartnerId || String(existingCp._id) === String(session.channelPartnerId);
                if (sameInvitation && samePartner && existingCp.emailVerified) {
                    return await this._attachSessionToPartner(session, existingCp);
                }
                const cleaned = await this._cleanupOrphanedDraftPartnerIfDead(existingCp);
                if (!cleaned) {
                    throw createHttpError(
                        409,
                        "This email address is already associated with another Channel Partner."
                    );
                }
            }

            session.email = target;
            await session.save();
        } else {
            throw createHttpError(400, "Invalid OTP channel.");
        }

        const existingOtp = await Otp.findOne({
            registrationSessionId: session._id,
            channel,
            purpose,
            target,
            expiresAt: { $gt: new Date() },
        }).sort({ createdAt: -1 });

        if (existingOtp && new Date() < existingOtp.resendAvailableAt) {
            const diff = Math.ceil((existingOtp.resendAvailableAt - new Date()) / 1000);
            throw createHttpError(
                429,
                `Please wait ${diff} seconds before requesting another OTP.`,
                "OTP_RESEND_COOLDOWN",
                { resendAvailableAt: existingOtp.resendAvailableAt }
            );
        }

        const validityMinutes = 10;
        const cooldownMinutes = 1;
        const otp = await otpService.createOtp(
            { registrationSessionId: session._id },
            channel,
            purpose,
            target,
            validityMinutes,
            cooldownMinutes
        );

        const createdOtpRecord = await Otp.findOne({
            registrationSessionId: session._id,
            channel,
            purpose,
            target,
            otpHash: otpService.hashOtp(otp),
        }).sort({ createdAt: -1 });

        if (channel === "email") {
            const sent = await emailService.sendEmailOtp(target, otp, validityMinutes);
            if (!sent) {
                await otpService.invalidatePreviousOtps({ registrationSessionId: session._id }, channel, purpose);
                throw createHttpError(503, "Failed to send verification email. Please try again.");
            }
        } else {
            const sent = await whatsappMessageService.sendOtp(target, otp);
            if (!sent) {
                await otpService.invalidatePreviousOtps({ registrationSessionId: session._id }, channel, purpose);
                throw createHttpError(503, "Failed to send WhatsApp OTP. Please try again.");
            }
        }

        return {
            otpExpiresAt: createdOtpRecord.expiresAt,
            resendAvailableAt: createdOtpRecord.resendAvailableAt,
            currentStage: session.currentStage,
            channelPartnerId: session.channelPartnerId ? session.channelPartnerId.toString() : null,
        };
    }

    async verifyPublicOtp({ session, channel, purpose, mobile, email, otp }) {
        const invitation = await this.validateInvitationById(session.invitationId);

        if (!channel || !purpose || !otp) {
            throw createHttpError(400, "Channel, purpose, and OTP are required.");
        }

        let target;
        if (channel === "mobile") {
            if (purpose !== "channel_partner_mobile") {
                throw createHttpError(400, "Invalid OTP purpose for mobile verification.");
            }
            target = String(mobile || "").replace(/[^0-9]/g, "");
            if (!target || target !== session.mobile) {
                throw createHttpError(400, "Mobile number does not match the active verification session.");
            }
            if (session.mobileVerified) {
                return {
                    mobileVerified: true,
                    emailVerified: session.emailVerified,
                    currentStage: session.currentStage,
                    channelPartnerId: session.channelPartnerId ? session.channelPartnerId.toString() : null,
                    message: "Mobile number is already verified.",
                };
            }
        } else if (channel === "email") {
            if (purpose !== "channel_partner_email") {
                throw createHttpError(400, "Invalid OTP purpose for email verification.");
            }
            if (!session.mobileVerified || !session.mobile) {
                throw createHttpError(400, "Mobile number must be verified first.");
            }
            target = String(email || "").trim().toLowerCase();
            if (!target || target !== session.email) {
                throw createHttpError(400, "Email address does not match the active verification session.");
            }
            if (session.emailVerified && session.channelPartnerId) {
                return {
                    mobileVerified: true,
                    emailVerified: true,
                    currentStage: session.currentStage,
                    channelPartnerId: session.channelPartnerId.toString(),
                    message: "Email is already verified.",
                };
            }
        } else {
            throw createHttpError(400, "Invalid OTP channel.");
        }

        const verificationResult = await otpService.verifyOtp(
            { registrationSessionId: session._id },
            channel,
            purpose,
            target,
            String(otp).trim()
        );

        if (!verificationResult.success) {
            throw createHttpError(400, verificationResult.message, "INVALID_OTP");
        }

        if (channel === "mobile") {
            const existingMobile = await ChannelPartner.findOne({ mobile: target });
            if (existingMobile) {
                throw createHttpError(409, "This mobile number is already registered with another Channel Partner.");
            }
            session.mobileVerified = true;
            if (session.currentStage < 2) session.currentStage = 2;
            await session.save();

            return {
                mobileVerified: true,
                emailVerified: session.emailVerified,
                currentStage: session.currentStage,
                completedStages: [1],
                channelPartnerId: null,
                message: "Mobile number verified successfully.",
            };
        }

        // Email verified -> create the ChannelPartner record via shared creation service
        const { result: createdCp } = await runWithOptionalTransaction(async (dbSession) => {
            await this.validateInvitationById(session.invitationId, { session: dbSession });

            const dupMobileQuery = ChannelPartner.findOne({ mobile: session.mobile });
            if (dbSession) dupMobileQuery.session(dbSession);
            const dupMobile = await dupMobileQuery;
            if (dupMobile) {
                throw createHttpError(409, "This mobile number is already registered with another Channel Partner.");
            }

            const dupEmailQuery = ChannelPartner.findOne({ email: target });
            if (dbSession) dupEmailQuery.session(dbSession);
            const dupEmail = await dupEmailQuery;
            if (dupEmail) {
                throw createHttpError(409, "This email address is already associated with another Channel Partner.");
            }

            const cp = await channelPartnerService.createVerifiedChannelPartner({
                mobile: session.mobile,
                email: target,
                invitationId: invitation._id,
                invitedBy: invitation.createdBy,
                registrationSource: "INVITATION_LINK",
                session: dbSession,
            });

            session.emailVerified = true;
            session.channelPartnerId = cp._id;
            session.currentStage = 3;
            await session.save(dbSession ? { session: dbSession } : undefined);

            return cp;
        });

        return {
            mobileVerified: true,
            emailVerified: true,
            currentStage: createdCp.currentStage,
            completedStages: createdCp.completedStages,
            channelPartnerId: createdCp._id.toString(),
            applicationNumber: createdCp.applicationNumber,
            message: "Email verified successfully.",
        };
    }

    async completeInvitationRegistration({ sessionId, requireDocumentsSubmitted = true }) {
        let failureReasonCode = null;
        let failedCpId = null;

        try {
            const { result } = await runWithOptionalTransaction(async (dbSession) => {
                const now = new Date();

                const sessQuery = ChannelPartnerRegistrationSession.findById(sessionId);
                if (dbSession) sessQuery.session(dbSession);
                const liveSession = await sessQuery;

                if (!liveSession) {
                    throw createHttpError(401, "Invalid registration session.", "SESSION_INVALID");
                }
                if (liveSession.status === "COMPLETED") {
                    throw createHttpError(409, "Registration has already been submitted for this session.", "DUPLICATE_SUBMISSION");
                }
                if (liveSession.status === "CANCELLED" || liveSession.status === "EXPIRED" || now >= new Date(liveSession.expiresAt)) {
                    throw createHttpError(401, "Registration session has expired.", "SESSION_EXPIRED");
                }
                if (!liveSession.mobileVerified || !liveSession.emailVerified || !liveSession.channelPartnerId) {
                    throw createHttpError(400, "Mobile and email verification must be completed first.", "VERIFICATION_INCOMPLETE");
                }

                const cpQuery = ChannelPartner.findById(liveSession.channelPartnerId);
                if (dbSession) cpQuery.session(dbSession);
                const cp = await cpQuery;

                if (!cp) {
                    throw createHttpError(404, "Channel Partner record not found.", "CP_NOT_FOUND");
                }
                if (cp.registrationCompletedAt) {
                    throw createHttpError(409, "Channel Partner registration has already been finalized.", "DUPLICATE_SUBMISSION");
                }
                if (requireDocumentsSubmitted && !["SUBMITTED", "APPROVED"].includes(cp.documents?.status)) {
                    throw createHttpError(400, "Required documents must be submitted before completing registration.", "DOCUMENTS_NOT_SUBMITTED");
                }

                failedCpId = cp._id;

                // Atomic conditional update ensures concurrent requests cannot exceed maxRegistrations
                const updatedInvitation = await ChannelPartnerInvitation.findOneAndUpdate(
                    {
                        _id: liveSession.invitationId,
                        feature: FEATURE_NAME,
                        status: "active",
                        $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
                        $expr: { $lt: ["$registrationCount", "$maxRegistrations"] },
                        "registrations.channelPartnerId": { $ne: cp._id },
                    },
                    {
                        $inc: { registrationCount: 1 },
                        $push: {
                            registrations: {
                                channelPartnerId: cp._id,
                                registeredAt: now,
                                applicationNumber: cp.applicationNumber,
                                mobile: cp.mobile,
                                email: cp.email,
                            },
                        },
                    },
                    {
                        new: true,
                        ...(dbSession ? { session: dbSession } : {}),
                    }
                );

                if (!updatedInvitation) {
                    const currentInvQuery = ChannelPartnerInvitation.findById(liveSession.invitationId).select("-tokenHash");
                    if (dbSession) currentInvQuery.session(dbSession);
                    const currentInv = await currentInvQuery;

                    if (!currentInv) {
                        failureReasonCode = "INVALID_TOKEN";
                        throw createHttpError(404, "Invitation no longer exists.", "INVALID_TOKEN");
                    }
                    if (currentInv.status === "revoked") {
                        failureReasonCode = "INVITATION_REVOKED";
                        throw createHttpError(410, "This invitation link has been revoked.", "INVITATION_REVOKED");
                    }
                    if (currentInv.expiresAt && now >= new Date(currentInv.expiresAt)) {
                        failureReasonCode = "INVITATION_EXPIRED";
                        throw createHttpError(410, "This invitation link has expired.", "INVITATION_EXPIRED");
                    }
                    if ((currentInv.registrations || []).some((r) => String(r.channelPartnerId) === String(cp._id))) {
                        failureReasonCode = "DUPLICATE_SUBMISSION";
                        throw createHttpError(409, "Channel Partner is already registered under this invitation.", "DUPLICATE_SUBMISSION");
                    }
                    failureReasonCode = "INVITATION_LIMIT_REACHED";
                    throw createHttpError(410, "This invitation link has reached its maximum registration limit.", "INVITATION_LIMIT_REACHED");
                }

                // If running without replica-set transactions, compensate if subsequent saves fail
                try {
                    cp.registrationCompletedAt = now;
                    cp.invitationId = updatedInvitation._id;
                    await cp.save(dbSession ? { session: dbSession } : undefined);

                    liveSession.status = "COMPLETED";
                    liveSession.completedAt = now;
                    await liveSession.save(dbSession ? { session: dbSession } : undefined);
                } catch (saveErr) {
                    if (!dbSession) {
                        await ChannelPartnerInvitation.updateOne(
                            { _id: updatedInvitation._id, "registrations.channelPartnerId": cp._id },
                            {
                                $inc: { registrationCount: -1 },
                                $pull: { registrations: { channelPartnerId: cp._id } },
                            }
                        );
                    }
                    throw saveErr;
                }

                return {
                    channelPartner: this.sanitizePartnerForPublic(cp),
                    applicationNumber: cp.applicationNumber,
                    registrationCompletedAt: cp.registrationCompletedAt,
                    invitationStatus: this.computeDisplayStatus(updatedInvitation, now),
                };
            });

            return result;
        } catch (error) {
            // If invitation was permanently exhausted/revoked/expired, clean up uncompleted draft CP
            // so the user's mobile/email are not trapped on a permanently unusable link.
            if (
                ["INVITATION_LIMIT_REACHED", "INVITATION_REVOKED", "INVITATION_EXPIRED"].includes(failureReasonCode) &&
                failedCpId
            ) {
                await ChannelPartnerRegistrationSession.updateOne(
                    { _id: sessionId, status: "IN_PROGRESS" },
                    { $set: { status: "CANCELLED" } }
                ).catch(() => {});
                await ChannelPartner.deleteOne({
                    _id: failedCpId,
                    registrationSource: "INVITATION_LINK",
                    registrationCompletedAt: null,
                    $or: [{ code: { $exists: false } }, { code: null }],
                }).catch(() => {});
            }
            throw error;
        }
    }
}

export default new ChannelPartnerInvitationService();
