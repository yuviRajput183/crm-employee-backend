import mongoose from "mongoose";

const channelPartnerRegistrationSessionSchema = new mongoose.Schema(
    {
        sessionTokenHash: {
            type: String,
            required: true,
            unique: true,
            index: true,
        },
        invitationId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "ChannelPartnerInvitation",
            required: true,
            index: true,
        },
        channelPartnerId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "ChannelPartner",
            default: null,
        },
        mobile: {
            type: String,
            default: null,
        },
        email: {
            type: String,
            default: null,
        },
        mobileVerified: {
            type: Boolean,
            default: false,
        },
        emailVerified: {
            type: Boolean,
            default: false,
        },
        currentStage: {
            type: Number,
            default: 1,
        },
        status: {
            type: String,
            enum: ["IN_PROGRESS", "COMPLETED", "EXPIRED", "CANCELLED"],
            default: "IN_PROGRESS",
            index: true,
        },
        completedAt: {
            type: Date,
            default: null,
        },
        expiresAt: {
            type: Date,
            required: true,
        },
    },
    {
        timestamps: true,
    }
);

// TTL index cleans up expired temporary sessions; expiry is still enforced explicitly in validation.
channelPartnerRegistrationSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
channelPartnerRegistrationSessionSchema.index({ invitationId: 1, status: 1 });

export default mongoose.models.ChannelPartnerRegistrationSession ||
    mongoose.model("ChannelPartnerRegistrationSession", channelPartnerRegistrationSessionSchema);
