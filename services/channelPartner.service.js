import ErrorResponse from "../lib/error.res.js";
import ChannelPartner from "../models/ChannelPartner.model.js";
import Counter from "../models/Counter.model.js";
import surepassService from "./surepass.service.js";
import fs from "fs";
import path from "path";
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

class ChannelPartnerService {
    async generateApplicationNumber(session = null) {
        const currentYear = new Date().getFullYear();
        const counterName = `CP_APP_${currentYear}`;
        const counter = await Counter.findOneAndUpdate(
            { name: counterName },
            { $inc: { seq: 1 } },
            { new: true, upsert: true, ...(session ? { session } : {}) }
        );
        return `LSPA-${currentYear}-${String(counter.seq).padStart(6, '0')}`;
    }

    async createVerifiedChannelPartner({
        mobile,
        email,
        invitationId = null,
        invitedBy = null,
        registrationSource = "MANUAL",
        session = null,
    }) {
        const applicationNumber = await this.generateApplicationNumber(session);
        const doc = new ChannelPartner({
            mobile,
            email,
            mobileVerified: true,
            emailVerified: true,
            applicationNumber,
            applicationStatus: "IN_PROGRESS",
            currentStage: 3,
            completedStages: [1, 2],
            status: "pending",
            registrationSource,
            invitationId,
            invitedBy,
        });
        await doc.save(session ? { session } : undefined);
        return doc;
    }
    async getAllChannelPartners(req, res, next) {
        const cps = await ChannelPartner.find().sort({ createdAt: -1 });
        return { data: cps };
    }

    async getChannelPartner(req, res, next) {
        const { channelPartnerId } = req.params;
        const cp = await ChannelPartner.findById(channelPartnerId).populate('generatedBy', 'name').populate('approvedBy', 'name');
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }
        return { data: cp };
    }

    async verifyPan(req, res, next) {
        const { channelPartnerId } = req.params;
        let { pan, name, dob, isAuthPan } = req.body;

        if (!pan || typeof pan !== 'string') {
            return next(ErrorResponse.badRequest("Please enter a valid PAN number."));
        }

        // Clean spaces and normalize
        pan = pan.replace(/\s+/g, '').toUpperCase();
        name = typeof name === 'string' ? name.trim() : '';
        dob = typeof dob === 'string' ? dob.trim() : '';
        
        const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
        if (!panRegex.test(pan)) {
            return next(ErrorResponse.badRequest("Please enter a valid PAN number."));
        }

        const cp = await ChannelPartner.findById(channelPartnerId);
        
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }

        // Stage validation
        if (!cp.mobileVerified || !cp.emailVerified) {
            return next(ErrorResponse.forbidden("Mobile and Email verification must be completed before PAN verification."));
        }

        // Idempotency: If already verified with the same PAN
        if (isAuthPan) {
            if (cp.authPanVerified && cp.authPan === pan) {
                return {
                    data: {
                        panVerified: cp.authPanVerified,
                        ...cp.authPanDetails
                    },
                    onboarding: {
                        currentStage: cp.currentStage,
                        completedStages: cp.completedStages
                    },
                    message: "Signatory PAN is already verified."
                };
            }
        } else {
            if (cp.panVerified && cp.pan === pan) {
                return {
                    data: {
                        panVerified: cp.panVerified,
                        ...cp.panDetails
                    },
                    onboarding: {
                        currentStage: cp.currentStage,
                        completedStages: cp.completedStages
                    },
                    message: "PAN is already verified."
                };
            }
        }

        // Check if PAN is already used by another CP's primary PAN
        // We only check main PAN for duplicates, as an authorized signatory can be associated with multiple Channel Partners.
        if (!isAuthPan) {
            const existingPanUser = await ChannelPartner.findOne({ 
                pan: pan,
                _id: { $ne: cp._id } 
            });
            if (existingPanUser) {
                return next(ErrorResponse.conflict("This PAN is already associated with another Channel Partner."));
            }
        }

        // Validate required name and DOB for pan-adv-v3 verification
        if (!name) {
            return next(ErrorResponse.badRequest("Please enter the name as on PAN."));
        }
        if (!dob) {
            return next(ErrorResponse.badRequest(isAuthPan ? "Please enter the date of birth as on PAN." : "Please enter the date of birth / incorporation as on PAN."));
        }
        const dobRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dobRegex.test(dob) || isNaN(new Date(dob).valueOf())) {
            return next(ErrorResponse.badRequest("Please enter a valid date in YYYY-MM-DD format."));
        }

        // Call Surepass pan-adv-v3 API
        let surepassResponse;
        try {
            surepassResponse = await surepassService.verifyPanAdvV3(pan, name, dob);
        } catch (error) {
            console.error("External PAN API error:", error);
            return next(ErrorResponse.internalServer("PAN verification service is temporarily unavailable. Please try again later."));
        }

        if (!surepassResponse || !surepassResponse.data) {
            return next(ErrorResponse.internalServer("Invalid response from PAN verification service."));
        }

        const panData = surepassResponse.data;

        // Derive category from 4th character of PAN (pan-adv-v3 does not return category)
        const PAN_CATEGORY_MAP = {
            P: "PERSON",
            C: "COMPANY",
            H: "HUF",
            F: "FIRM",
            A: "AOP",
            T: "TRUST",
            B: "BOI",
            L: "LOCAL AUTHORITY",
            J: "ARTIFICIAL JURIDICAL PERSON",
            G: "GOVERNMENT"
        };
        const category = PAN_CATEGORY_MAP[pan[3]] || "";
        const isPerson = category === "PERSON";

        // Validate pan-adv-v3 status fields
        const panStatus = (panData.pan_status || "").trim();
        if (panStatus.toUpperCase() !== "EXISTING AND VALID") {
            return next(ErrorResponse.badRequest(`PAN is not valid. Status: ${panStatus || "UNKNOWN"}.`));
        }

        const nameStatus = (panData.name_status || "").trim();
        if (name && nameStatus.toUpperCase() !== "MATCHING") {
            return next(ErrorResponse.badRequest("The entered name does not match PAN records. Please check and try again."));
        }

        const dobStatus = (panData.dob_status || "").trim();
        if (dob && dobStatus.toUpperCase() !== "MATCHING") {
            return next(ErrorResponse.badRequest("The entered date of birth does not match PAN records. Please check and try again."));
        }

        // Aadhaar linkage logic from aadhaar_seeding_status
        const aadhaarSeedingStatus = (panData.aadhaar_seeding_status || "").trim();
        const aadhaarLinked = aadhaarSeedingStatus.toUpperCase() === "OPERATIVE PAN";
        
        if (isPerson && !aadhaarLinked) {
            return next(ErrorResponse.badRequest("As per Income Tax Act, 2025 linkage of Aadhaar and PAN is mandatory for all financial transactions, we request you to link your Aadhaar and PAN first and than proceed for the onboarding process. Sorry for the inconvenience caused."));
        }

        // Normalize Date of Birth (pan-adv-v3 returns YYYY-MM-DD; handle DD/MM/YYYY fallback)
        let parsedDob = null;
        if (panData.dob) {
            const parts = panData.dob.split('/');
            if (parts.length === 3) {
                parsedDob = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`);
            } else {
                parsedDob = new Date(panData.dob);
            }
        }

        // Split name into first, middle, last parts
        const fullName = (panData.name || name || "").trim();
        const nameParts = fullName ? fullName.split(/\s+/) : [];
        const firstName = nameParts[0] || "";
        const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : "";
        const middleName = nameParts.length > 2 ? nameParts.slice(1, -1).join(" ") : "";

        const panDetails = {
            firstName,
            middleName,
            lastName,
            fullName,
            gender: '',
            dateOfBirth: parsedDob && !isNaN(parsedDob.valueOf()) ? parsedDob : null,
            category,
            aadhaarLinked,
            maskedAadhaar: '',
            panStatus,
            nameStatus,
            dobStatus,
            aadhaarSeedingStatus,
            clientId: panData.client_id || ''
        };

        // Update CP
        if (isAuthPan) {
            cp.authPan = pan;
            cp.authPanVerified = true;
            cp.authPanVerifiedAt = new Date();
            cp.authPanDetails = panDetails;
        } else {
            cp.pan = pan;
            cp.panVerified = true;
            cp.panVerifiedAt = new Date();
            cp.panVerificationStatus = "SUCCESS";
            cp.panDetails = panDetails;
            
            // Only progress stage if verifying primary PAN? Or both? 
            // We can just keep the stage progression here. 
            // If primary PAN is verified and it's a person, we move to Aadhaar. 
            // If it's a company, they still need auth PAN. But stage 3 is Aadhaar. So let's keep it simple.
        }

        if (cp.currentStage === 3) {
            cp.currentStage = 4;
        }
        if (!cp.completedStages.includes(3)) {
            cp.completedStages.push(3);
        }

        await cp.save();

        return {
            data: {
                success: true,
                panVerified: true,
                ...panDetails
            },
            onboarding: {
                currentStage: cp.currentStage,
                completedStages: cp.completedStages
            },
            message: "PAN verified successfully."
        };
    }

    async initializeAadhaarSDK(req, res, next) {
        const { channelPartnerId } = req.params;

        const cp = await ChannelPartner.findById(channelPartnerId);
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }

        if (!cp.mobileVerified || !cp.emailVerified || !cp.panVerified) {
            return next(ErrorResponse.forbidden("Mobile, Email, and PAN verification must be completed before Aadhaar verification."));
        }

        const sdkResponse = await surepassService.initializeDigilocker();

        if (sdkResponse && sdkResponse.success) {
            return {
                data: {
                    token: sdkResponse.data.token,
                    clientId: sdkResponse.data.client_id
                }
            };
        } else {
            return next(ErrorResponse.internalServer("Failed to initialize Digiboost SDK."));
        }
    }

    async verifyAadhaar(req, res, next) {
        const { channelPartnerId } = req.params;
        const { clientId } = req.body;

        if (!clientId || typeof clientId !== 'string') {
            return next(ErrorResponse.badRequest("Client ID is missing."));
        }

        const cp = await ChannelPartner.findById(channelPartnerId);
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }

        // Stage validation
        if (!cp.mobileVerified || !cp.emailVerified || !cp.panVerified) {
            return next(ErrorResponse.forbidden("Mobile, Email, and PAN verification must be completed before Aadhaar verification."));
        }

        // Fetch Aadhaar data using client_id
        let providerResponse;
        try {
            providerResponse = await surepassService.downloadAadhaarXml(clientId);
        } catch (error) {
            console.error("External Aadhaar API error:", error);
            return next(ErrorResponse.internalServer("Aadhaar verification service is temporarily unavailable. Please try again later."));
        }

        if (!providerResponse || !providerResponse.data || !providerResponse.data.aadhaar_xml_data) {
            return next(ErrorResponse.internalServer("Invalid response from Aadhaar verification service."));
        }

        const aadhaarXml = providerResponse.data.aadhaar_xml_data;
        let constructedAddress = aadhaarXml.full_address || '';
        if (aadhaarXml.address) {
            const addr = aadhaarXml.address;
            const parts = [
                addr.house, addr.street, addr.landmark, addr.loc, 
                addr.po, addr.subdist, addr.dist, addr.vtc, 
                addr.state, addr.country, aadhaarXml.zip || addr.zip
            ].filter(p => p && String(p).trim() !== '');
            constructedAddress = parts.join(', ');
        }

        const aadhaarDetails = {
            fullName: aadhaarXml.full_name || '',
            photo: aadhaarXml.profile_image ? `data:image/jpeg;base64,${aadhaarXml.profile_image}` : '',
            careOf: aadhaarXml.care_of || null,
            fatherName: aadhaarXml.father_name || null,
            dateOfBirth: aadhaarXml.dob ? new Date(aadhaarXml.dob) : null,
            gender: aadhaarXml.gender || '',
            fullAddress: constructedAddress
        };

        cp.aadhaar = aadhaarXml.masked_aadhaar ? aadhaarXml.masked_aadhaar.replace(/[^0-9X]/g, '') : '';
        cp.aadhaarVerified = true;
        cp.aadhaarVerifiedAt = new Date();
        cp.aadhaarVerificationStatus = "SUCCESS";
        cp.aadhaarDetails = aadhaarDetails;
        cp.aadhaarConfirmed = false; // Reset confirmation

        await cp.save();

        return {
            data: {
                aadhaarVerified: cp.aadhaarVerified,
                aadhaarConfirmed: cp.aadhaarConfirmed,
                aadhaar: cp.aadhaar,
                ...cp.aadhaarDetails
            },
            onboarding: {
                currentStage: cp.currentStage,
                completedStages: cp.completedStages
            },
            message: "Aadhaar verified successfully. Please confirm details."
        };
    }

    async confirmAadhaar(req, res, next) {
        const { channelPartnerId } = req.params;
        const { confirmed, careOf, fatherName, motherName, isMarried, spouseName } = req.body;

        if (confirmed !== true) {
            return next(ErrorResponse.badRequest("Please confirm that the displayed details are correct before continuing."));
        }

        const cp = await ChannelPartner.findById(channelPartnerId);
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }

        if (!cp.aadhaarVerified) {
            return next(ErrorResponse.badRequest("Aadhaar must be verified before confirmation."));
        }

        let updatedCareOf = cp.aadhaarDetails.careOf;
        let updatedFatherName = cp.aadhaarDetails.fatherName;
        let updatedMotherName = cp.aadhaarDetails.motherName;
        let updatedSpouseName = cp.aadhaarDetails.spouseName;
        let updatedIsMarried = cp.aadhaarDetails.isMarried;

        // Removed mandatory careOf check because it is strictly fetched from Aadhaar API
        // if (!updatedCareOf) {
        //     updatedCareOf = careOf ? careOf.trim() : null;
        // }

        if (!updatedFatherName) {
            if (!fatherName || !fatherName.trim() || fatherName.trim() === '-' || fatherName.trim().toLowerCase() === 'null') {
                return next(ErrorResponse.badRequest("Please enter Father's Name."));
            }
            updatedFatherName = fatherName.trim();
        }

        if (!updatedMotherName) {
            if (!motherName || !motherName.trim() || motherName.trim() === '-' || motherName.trim().toLowerCase() === 'null') {
                return next(ErrorResponse.badRequest("Please enter Mother's Name."));
            }
            updatedMotherName = motherName.trim();
        }

        if (updatedIsMarried === undefined || updatedIsMarried === null) {
            if (isMarried !== true && isMarried !== false && isMarried !== "yes" && isMarried !== "no") {
                return next(ErrorResponse.badRequest("Please specify if you are married."));
            }
            updatedIsMarried = isMarried === true || isMarried === "yes";
        }

        if (updatedIsMarried) {
            if (!updatedSpouseName) {
                if (!spouseName || !spouseName.trim() || spouseName.trim() === '-' || spouseName.trim().toLowerCase() === 'null') {
                    return next(ErrorResponse.badRequest("Spouse Name is required when married."));
                }
                updatedSpouseName = spouseName.trim();
            }
        } else {
            updatedSpouseName = null;
        }

        // Update details
        cp.aadhaarDetails.careOf = updatedCareOf;
        cp.aadhaarDetails.fatherName = updatedFatherName;
        cp.aadhaarDetails.motherName = updatedMotherName;
        cp.aadhaarDetails.isMarried = updatedIsMarried;
        if (updatedSpouseName) {
            cp.aadhaarDetails.spouseName = updatedSpouseName;
        } else {
            cp.aadhaarDetails.spouseName = null;
        }
        
        cp.aadhaarConfirmed = true;
        cp.aadhaarConfirmedAt = new Date();

        if (cp.currentStage === 4) {
            cp.currentStage = 5;
        }
        if (!cp.completedStages.includes(4)) {
            cp.completedStages.push(4);
        }

        // Mongoose mixed type requires markModified
        cp.markModified('aadhaarDetails');
        await cp.save();

        return {
            onboarding: {
                currentStage: cp.currentStage,
                completedStages: cp.completedStages
            },
            message: "Aadhaar details confirmed successfully."
        };
    }
    async verifyBank(req, res, next) {
        const { channelPartnerId } = req.params;
        let { accountNumber, ifsc } = req.body;

        accountNumber = typeof accountNumber === "string" || typeof accountNumber === "number"
            ? String(accountNumber).trim()
            : "";
        ifsc = typeof ifsc === "string" ? ifsc.trim().toUpperCase() : "";

        if (!accountNumber || !ifsc) {
            return next(ErrorResponse.badRequest("Account Number and IFSC Code are required."));
        }

        const cp = await ChannelPartner.findById(channelPartnerId);
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }

        // Call Surepass API
        let surepassResponse;
        try {
            surepassResponse = await surepassService.verifyBankAccount(accountNumber, ifsc);
        } catch (error) {
            console.error("External Bank API error:", error);
            return next(ErrorResponse.internalServer("Bank verification service is temporarily unavailable. Please try again later."));
        }

        if (
            !surepassResponse ||
            surepassResponse.success !== true ||
            !surepassResponse.data
        ) {
            return next(ErrorResponse.badRequest(
                surepassResponse?.message || "Bank account verification failed. Please check the details."
            ));
        }

        const bankData = surepassResponse.data;

        if (
            String(bankData.status || "").toLowerCase() !== "success" ||
            bankData.account_exists !== true
        ) {
            return next(ErrorResponse.badRequest(
                bankData.remarks || surepassResponse.message || "Bank account verification failed. Please check the details."
            ));
        }

        const ifscDetails = bankData.ifsc_details || {};

        // Save verified bank details from Surepass response
        cp.bankDetails = {
            clientId: bankData.client_id || "",
            accountNumber,
            ifsc: ifscDetails.ifsc || ifsc,
            accountExists: bankData.account_exists,
            upiId: bankData.upi_id ?? null,
            fullName: bankData.full_name || "",
            impsRefNo: bankData.imps_ref_no || "",
            remarks: bankData.remarks || "",
            status: bankData.status,
            bankName: ifscDetails.bank_name || ifscDetails.bank || "",
            bank: ifscDetails.bank || ifscDetails.bank_name || "",
            bankCode: ifscDetails.bank_code || "",
            branch: ifscDetails.branch || "",
            centre: ifscDetails.centre || "",
            district: ifscDetails.district || "",
            city: ifscDetails.city || "",
            state: ifscDetails.state || "",
            iso3166: ifscDetails.iso3166 || "",
            swift: ifscDetails.swift ?? null,
            micr: ifscDetails.micr || "",
            contact: ifscDetails.contact || "",
            address: ifscDetails.address || "",
            imps: ifscDetails.imps ?? null,
            rtgs: ifscDetails.rtgs ?? null,
            neft: ifscDetails.neft ?? null,
            upi: ifscDetails.upi ?? null,
            micrCheck: ifscDetails.micr_check ?? null,
            verifiedAt: new Date()
        };

        if (cp.currentStage === 6) {
            cp.currentStage = 7;
        }
        if (!cp.completedStages.includes(6)) {
            cp.completedStages.push(6);
        }

        // Mongoose mixed type requires markModified
        cp.markModified('bankDetails');
        await cp.save();

        return {
            data: {
                bankDetails: cp.bankDetails,
                businessDetails: cp.businessDetails,
                panDetails: cp.panDetails,
                aadhaarDetails: cp.aadhaarDetails,
                mobile: cp.mobile,
                email: cp.email,
                authPanDetails: cp.authPanDetails
            },
            onboarding: {
                currentStage: cp.currentStage,
                completedStages: cp.completedStages
            },
            message: "Bank account verified successfully."
        };
    }

    async confirmPartnerDetails(req, res, next) {
        const { channelPartnerId } = req.params;
        const { declarationAccepted, addressSource, addressDetails } = req.body;

        if (!declarationAccepted) {
            return next(ErrorResponse.badRequest("Declaration must be accepted."));
        }

        const cp = await ChannelPartner.findById(channelPartnerId);
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }

        if (!cp.bankDetails) {
            cp.bankDetails = {};
        }

        cp.bankDetails.detailsConfirmed = true;
        cp.bankDetails.detailsConfirmedAt = new Date();
        cp.bankDetails.addressSource = addressSource;
        cp.bankDetails.addressDetails = addressDetails;

        cp.markModified('bankDetails');
        await cp.save();

        return {
            onboarding: {
                currentStage: cp.currentStage,
                completedStages: cp.completedStages
            },
            message: "Partner details confirmed successfully."
        };
    }
    async uploadDocuments(req, res, next) {
        const { channelPartnerId } = req.params;
        const cp = await ChannelPartner.findById(channelPartnerId);
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }

        const cpName = cp.aadhaarDetails?.fullName || cp.panDetails?.fullName || 'Unknown';
        const safeName = cpName.replace(/[^a-z0-9]/gi, '_').toLowerCase();
        
        // We'll use cp._id as UniqueId
        const dirName = `${cp._id}_${safeName}`;
        const targetDir = path.join(process.cwd(), 'uploads', 'ChannelPartnerDocuments', dirName);

        if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
        }

        const files = req.files || [];
        const uploadedFilePaths = {};

        files.forEach(file => {
            const ext = path.extname(file.originalname) || '.pdf';
            const targetFileName = `${file.fieldname}${ext}`;
            const targetPath = path.join(targetDir, targetFileName);
            
            fs.renameSync(file.path, targetPath);
            
            // Generate public URL
            uploadedFilePaths[file.fieldname] = `/uploads/ChannelPartnerDocuments/${dirName}/${targetFileName}`;
        });

        // Determine required docs based on CP state
        const requiredDocs = ['pan', 'bankProof'];
        if (cp.authPanVerified) {
            requiredDocs.push('authSignPan', 'authSignAadhaar', 'authSignLetter');
        }
        const isPerson = cp.businessDetails?.registrationType === 'Individual' || cp.businessDetails?.registrationType === 'Sole Proprietorship' || cp.businessDetails?.registrationType === 'Individual/Sole Prop' || cp.businessDetails?.registrationType === 'HUF';
        if (isPerson) requiredDocs.push('aadhaar');
        if (cp.businessDetails?.udyam?.declarationType === 'REGISTERED') requiredDocs.push('udyamCert');
        if (cp.businessDetails?.gst?.declarationType === 'REGISTERED') {
            requiredDocs.push('gstCert', 'eInvoiceDeclaration');
        }
        if (cp.businessDetails?.registrationType === 'Company') requiredDocs.push('coi', 'moa', 'aoa');
        if (cp.businessDetails?.registrationType === 'Firm/LLP' || cp.businessDetails?.registrationType === 'Partnership/LLP') requiredDocs.push('partnershipDeed');

        // Merge with existing docStates if they exist (in case of re-upload after rejection)
        const docStates = cp.documents?.docStates ? { ...cp.documents.docStates } : {};
        
        // Also ensure Udyam Certificate URL is populated if it was retrieved in Business Verification
        if (cp.businessDetails?.udyam?.certificateDocument?.url && (!docStates['udyamCert'] || !docStates['udyamCert'].url)) {
            docStates['udyamCert'] = {
                ...(docStates['udyamCert'] || {}),
                status: 'UPLOADED',
                remark: '',
                url: cp.businessDetails.udyam.certificateDocument.url
            };
        }
        
        const isFinalSubmit = req.body.isFinalSubmit === 'true';

        // Update URL for just the uploaded files
        Object.keys(uploadedFilePaths).forEach(docKey => {
            if (!docStates[docKey]) docStates[docKey] = { remark: '' };
            docStates[docKey].url = uploadedFilePaths[docKey];
            if (docStates[docKey].status !== 'APPROVED') {
                docStates[docKey].status = isFinalSubmit ? 'SUBMITTED' : 'UPLOADED';
            }
        });

        if (isFinalSubmit) {
            requiredDocs.forEach(doc => {
                if (!docStates[doc] || docStates[doc].status !== 'APPROVED') {
                    docStates[doc] = { 
                        status: 'SUBMITTED', 
                        remark: '',
                        url: docStates[doc]?.url || ''
                    };
                }
            });

            cp.documents = {
                status: "SUBMITTED",
                submittedAt: new Date(),
                docStates: docStates
            };

            if (cp.currentStage === 7) {
                cp.currentStage = 8;
            }
            if (!cp.completedStages.includes(7)) {
                cp.completedStages.push(7);
            }

            cp.isApproved = false;
            cp.status = "pending";
        } else {
            if (!cp.documents) cp.documents = {};
            cp.documents.docStates = docStates;
            cp.documents.status = cp.documents.status || 'DRAFT';
        }

        cp.markModified('documents');
        await cp.save();

        return {
            onboarding: {
                currentStage: cp.currentStage,
                completedStages: cp.completedStages
            },
            message: "Documents submitted successfully for review."
        };
    }

    async reviewDocument(req, res, next) {
        const { channelPartnerId, docKey } = req.params;
        const { status, remark } = req.body;

        if (!['APPROVED', 'REJECTED'].includes(status)) {
            return next(ErrorResponse.badRequest("Status must be either APPROVED or REJECTED."));
        }

        if (status === 'REJECTED' && !remark) {
            return next(ErrorResponse.badRequest("Remark is required when rejecting a document."));
        }

        const cp = await ChannelPartner.findById(channelPartnerId);
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }

        if (!cp.documents || !cp.documents.docStates || !cp.documents.docStates[docKey]) {
            return next(ErrorResponse.badRequest("Document not found in submissions."));
        }

        cp.documents.docStates[docKey].status = status;
        cp.documents.docStates[docKey].remark = status === 'REJECTED' ? remark : '';

        // Check overall status
        const states = Object.values(cp.documents.docStates);
        const anyRejected = states.some(doc => doc.status === 'REJECTED');
        const allApproved = states.every(doc => doc.status === 'APPROVED');

        if (anyRejected) {
            cp.documents.status = 'REJECTED';
        } else if (allApproved) {
            cp.documents.status = 'APPROVED';
        } else {
            cp.documents.status = 'SUBMITTED';
        }

        cp.markModified('documents');
        await cp.save();

        return { message: `Document ${docKey} ${status.toLowerCase()} successfully`, documents: cp.documents };
    }

    async generateAgreement(req, res, next) {
        const { channelPartnerId } = req.params;
        const cp = await ChannelPartner.findById(channelPartnerId);
        
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }

        if (!cp.pan && !cp.panDetails?.panNumber) {
            return next(ErrorResponse.badRequest("Verified PAN is required to generate the agreement."));
        }
        if (!cp.mobile) {
            return next(ErrorResponse.badRequest("Verified mobile number is required to generate the agreement."));
        }
        if (!cp.email) {
            return next(ErrorResponse.badRequest("Verified email address is required to generate the agreement."));
        }

        const templatePath = path.join(process.cwd(), 'templates', 'pdf', 'ULSPL Connector Agreement - AcroForm.pdf');
        if (!fs.existsSync(templatePath)) {
            return next(ErrorResponse.internalServer("Agreement template not found on server."));
        }

        try {
            const pdfBytes = fs.readFileSync(templatePath);
            const pdfDoc = await PDFDocument.load(pdfBytes);
            const form = pdfDoc.getForm();

            // Format date as DD/MM/YYYY
            const now = new Date();
            const signingDate = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
            
            // Name logic
            const cpName = cp.businessDetails?.udyam?.enterpriseName || cp.businessDetails?.gst?.legalName || cp.panDetails?.fullName || cp.aadhaarDetails?.fullName || '';
            const pan = cp.panDetails?.panNumber || cp.pan || '';
            
            // Address logic
            const udyamAddr = cp.businessDetails?.udyam?.officialAddress;
            const gstAddr = cp.businessDetails?.gst?.address;
            
            // The selected address from the bank verification step is saved as a string in cp.bankDetails.addressDetails
            const selectedAddress = typeof cp.bankDetails?.addressDetails === 'string' 
                ? cp.bankDetails.addressDetails 
                : (cp.bankDetails?.addressDetails ? `${cp.bankDetails.addressDetails.addressLine1 || ''} ${cp.bankDetails.addressDetails.addressLine2 || ''}`.trim() : '');
                
            const aadhaarAddr = cp.aadhaarDetails?.fullAddress;
            
            const businessAddress = udyamAddr || gstAddr || aadhaarAddr || selectedAddress || '';
            const commAddress = selectedAddress || aadhaarAddr || businessAddress || '';
            
            const mobile = cp.mobile || '';
            const email = cp.email || '';
            const authSignName = cp.authPanDetails?.fullName || cp.panDetails?.fullName || '';

            const AGREEMENT_FIELDS = {
                signingDate,
                channelPartnerName: cpName,
                pan,
                businessAddress,
                connectorName: cpName,
                contactName: authSignName,
                communicationAddress: commAddress,
                mobile,
                email,
                executionPartnerName: cpName,
                authorizedSignatoryName: authSignName,
                scheduleFirmName: cpName,
                additionalGuidelinesConnectorName: cpName,
                conflictConnectorName: cpName
            };

            const setTextField = (formObj, fieldName, value) => {
                try {
                    const field = formObj.getTextField(fieldName);
                    if (!field) {
                        console.warn(`PDF field not found: ${fieldName}`);
                        return;
                    }
                    field.setText(value == null ? "" : String(value));
                    field.enableReadOnly(); // Prevent user from editing filled fields
                } catch (err) {
                    console.warn(`Could not set field ${fieldName}: ${err.message}`);
                }
            };

            Object.entries(AGREEMENT_FIELDS).forEach(([fieldName, value]) => {
                setTextField(form, fieldName, value);
            });

            // eSign process requires unflattened PDF with signature fields intact

            // --- Merge logic starts here ---
            const agreementPdfBytes = await pdfDoc.save();

            // Generate KYC Form
            const { default: pdfGeneratorService } = await import("./pdfGenerator.service.js");
            const kycPdfBytes = await pdfGeneratorService.generateKycForm(cp);

            // Merge PDFs
            const mergedPdf = await PDFDocument.create();
            const kycDoc = await PDFDocument.load(kycPdfBytes);
            const agreementDoc = await PDFDocument.load(agreementPdfBytes);

            const copiedKycPages = await mergedPdf.copyPages(kycDoc, kycDoc.getPageIndices());
            copiedKycPages.forEach((page) => mergedPdf.addPage(page));

            const copiedAgreementPages = await mergedPdf.copyPages(agreementDoc, agreementDoc.getPageIndices());
            copiedAgreementPages.forEach((page) => mergedPdf.addPage(page));

            const pdfBytesOut = await mergedPdf.save();
            // --- Merge logic ends here ---

            const targetDir = path.join(process.cwd(), 'uploads', 'Agreements');
            if (!fs.existsSync(targetDir)) {
                fs.mkdirSync(targetDir, { recursive: true });
            }

            const timestamp = Date.now();
            const sanitizedId = String(cp._id).replace(/[^a-zA-Z0-9_-]/g, '');
            const fileName = `ULSPL-Connector-Agreement-${sanitizedId}-${timestamp}.pdf`;
            const filePath = path.join(targetDir, fileName);
            
            fs.writeFileSync(filePath, pdfBytesOut);

            const fileUrl = `/uploads/Agreements/${fileName}`;

            // Update CP state to Stage 9
            if (cp.currentStage === 8) {
                cp.currentStage = 9;
            }
            if (!cp.completedStages.includes(8)) {
                cp.completedStages.push(8);
            }
            
            const templateVersion = "ULSPL_CONNECTOR_AGREEMENT_V1";
            cp.agreement = {
                generated: true,
                generatedAt: new Date(),
                fileName,
                filePath,
                fileUrl,
                templateVersion
            };
            
            if (!cp.documents) cp.documents = {};
            cp.documents.agreementUrl = fileUrl;
            
            cp.markModified('agreement');
            cp.markModified('documents');
            await cp.save();

            return {
                message: "Connector agreement generated successfully",
                data: {
                    channelPartnerId: cp._id,
                    fileName,
                    fileUrl,
                    generatedAt: cp.agreement.generatedAt
                },
                onboarding: {
                    currentStage: cp.currentStage,
                    completedStages: cp.completedStages
                }
            };
        } catch (err) {
            console.error("PDF Generation Error:", err);
            return next(ErrorResponse.internalServer("Failed to generate PDF agreement."));
        }
    }

    async downloadAgreement(req, res, next) {
        const { channelPartnerId } = req.params;
        const cp = await ChannelPartner.findById(channelPartnerId);
        
        if (!cp) {
            return next(ErrorResponse.notFound("Channel Partner not found."));
        }

        let filePath;
        let fileName;

        if (cp.documents && cp.documents.adminSignedAgreementUrl) {
            filePath = path.join(process.cwd(), cp.documents.adminSignedAgreementUrl);
            fileName = `fully-signed-agreement-${channelPartnerId}.pdf`;
        } else if (cp.agreement && cp.agreement.filePath) {
            filePath = cp.agreement.filePath;
            fileName = cp.agreement.fileName;
        } else {
            return next(ErrorResponse.notFound("Agreement not generated yet."));
        }

        if (!fs.existsSync(filePath)) {
            return next(ErrorResponse.notFound("Agreement file not found on server."));
        }

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        
        const fileStream = fs.createReadStream(filePath);
        fileStream.pipe(res);
    }
}

export default new ChannelPartnerService();
