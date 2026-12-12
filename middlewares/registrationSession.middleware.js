import channelPartnerInvitationService from "../services/channelPartnerInvitation.service.js";
import ErrorResponse from "../lib/error.res.js";

/**
 * Authenticates a public Channel Partner self-registration request via `x-registration-session`
 * (or Bearer token), validates the registration session, and revalidates the underlying invitation.
 */
export const authenticateRegistrationSession = (options = { requireUncompleted: true }) => {
    return async (req, res, next) => {
        try {
            const headerToken =
                req.headers["x-registration-session"] ||
                (req.headers.authorization?.startsWith("Bearer ")
                    ? req.headers.authorization.split(" ")[1]
                    : null);

            if (!headerToken) {
                return next(ErrorResponse.unauthorized("Registration session token is required."));
            }

            const { session, invitation } = await channelPartnerInvitationService.validateRegistrationSession(
                headerToken,
                options
            );

            req.registrationSession = session;
            req.invitation = invitation;
            next();
        } catch (error) {
            return res.status(error.status || 401).json({
                success: false,
                code: error.code || "SESSION_ERROR",
                message: error.message || "Invalid or expired registration session.",
            });
        }
    };
};
