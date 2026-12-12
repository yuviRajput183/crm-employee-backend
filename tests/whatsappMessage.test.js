import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import whatsappMessageService from "../services/whatsappMessage.service.js";

describe("WhatsAppMessageService Date Formatting (DD/MM/YYYY)", () => {
    const originalSendWhatsAppMessage = whatsappMessageService.sendWhatsAppMessage;

    afterEach(() => {
        whatsappMessageService.sendWhatsAppMessage = originalSendWhatsAppMessage;
    });

    it("formats ISO dates, Date objects, and slash dates to DD/MM/YYYY", () => {
        assert.equal(whatsappMessageService.formatDateDDMMYYYY("2026-12-08"), "08/12/2026");
        assert.equal(whatsappMessageService.formatDateDDMMYYYY("2026-12-08T00:00:00.000Z"), "08/12/2026");
        assert.equal(whatsappMessageService.formatDateDDMMYYYY(new Date(2026, 11, 8)), "08/12/2026");
        assert.equal(whatsappMessageService.formatDateDDMMYYYY("08/12/2026"), "08/12/2026");
        assert.equal(whatsappMessageService.formatDateDDMMYYYY("8/12/2026"), "08/12/2026");
        assert.equal(whatsappMessageService.formatDateDDMMYYYY(null), null);
        assert.equal(whatsappMessageService.formatDateDDMMYYYY(undefined), undefined);
        assert.equal(whatsappMessageService.formatDateDDMMYYYY(""), "");
    });

    it("sends DD/MM/YYYY txnDate in sendPayoutReleaseUlsplMessage", async () => {
        const calls = [];
        whatsappMessageService.sendWhatsAppMessage = async (mobile, templateName, params) => {
            calls.push({ mobile, templateName, params });
            return { success: true };
        };

        await whatsappMessageService.sendPayoutReleaseUlsplMessage(["9876543210"], {
            name: "Sachin Takkar",
            caseName: "Pardeep Sharma",
            disbursalAmount: 2400000,
            grossPayout: 30600,
            tdsAmount: 612,
            netAmount: 29988,
            utrNo: "IN42634254006127",
            txnDate: "2026-12-08",
        });

        assert.equal(calls.length, 1);
        assert.equal(calls[0].templateName, "payout_release_ulspl");
        assert.equal(calls[0].params[7], "08/12/2026");
    });

    it("sends DD/MM/YYYY txnDate in sendGstPaymentMessage and sendPayoutReleasedMessage", async () => {
        const calls = [];
        whatsappMessageService.sendWhatsAppMessage = async (mobile, templateName, params) => {
            calls.push({ mobile, templateName, params });
            return { success: true };
        };

        await whatsappMessageService.sendGstPaymentMessage("9876543210", {
            name: "Sachin Takkar",
            month: "December",
            amount: 5000,
            utrNo: "UTR123",
            txnDate: new Date(2026, 11, 8),
        });

        await whatsappMessageService.sendPayoutReleasedMessage("9876543210", {
            name: "Sachin Takkar",
            caseName: "Pardeep Sharma",
            amount: 29988,
            payoutPercent: 1.5,
            txnDate: "2026-12-08",
        });

        assert.equal(calls.length, 2);
        assert.equal(calls[0].templateName, "gst_payment");
        assert.equal(calls[0].params[4], "08/12/2026");
        assert.equal(calls[1].templateName, "payout_released");
        assert.equal(calls[1].params[4], "08/12/2026");
    });
});
