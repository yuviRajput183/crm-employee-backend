import mongoose from "mongoose";

const registrationRecordSchema = new mongoose.Schema(
    {
        channelPartnerId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "ChannelPartner",
            required: true,
        },
        registeredAt: {
            type: Date,
            default: Date.now,
            required: true,
        },
        applicationNumber: {
            type: String,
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
    },
    { _id: false }
);

const channelPartnerInvitationSchema = new mongoose.Schema(
    {
        tokenHash: {
            type: String,
            required: true,
            unique: true,
            index: true,
        },
        feature: {
            type: String,
            enum: ["channel_partner_registration"],
            default: "channel_partner_registration",
            required: true,
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Employee",
            required: true,
        },
        groupId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Employee",
            required: true,
            index: true,
        },
        expiresAt: {
            type: Date,
            default: null,
            index: true,
        },
        maxRegistrations: {
            type: Number,
            required: true,
            default: 1,
            min: 1,
        },
        registrationCount: {
            type: Number,
            required: true,
            default: 0,
            min: 0,
        },
        status: {
            type: String,
            enum: ["active", "revoked"],
            default: "active",
            index: true,
        },
        revokedAt: {
            type: Date,
            default: null,
        },
        revokedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Employee",
            default: null,
        },
        registrations: {
            type: [registrationRecordSchema],
            default: [],
        },
    },
    {
        timestamps: true,
    }
);

channelPartnerInvitationSchema.index({ groupId: 1, createdAt: -1 });
channelPartnerInvitationSchema.index({ groupId: 1, status: 1, expiresAt: 1 });
channelPartnerInvitationSchema.index({ "registrations.channelPartnerId": 1 });

export default mongoose.models.ChannelPartnerInvitation ||
    mongoose.model("ChannelPartnerInvitation", channelPartnerInvitationSchema);
