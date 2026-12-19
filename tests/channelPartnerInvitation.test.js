process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests";
process.env.FRONTEND_URL = "https://app.loansahayak.in";
process.env.TEST_OTP_ENABLED = "false";

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

import errorHandler from "../middlewares/error.handler.js";
import otpRoutes from "../routes/otp.route.js";
import channelPartnerRoutes from "../routes/channelPartner.route.js";
import channelPartnerCodeRoutes from "../routes/channelPartnerCode.route.js";
import channelPartnerInvitationRoutes from "../routes/channelPartnerInvitation.route.js";

const app = express();
app.use(express.json());
app.use("/api/v1/otp", otpRoutes);
app.use("/api/v1/channel-partners", channelPartnerRoutes);
app.use("/api/v1/channel-partner-codes", channelPartnerCodeRoutes);
app.use("/api/v1/channel-partner-invitations", channelPartnerInvitationRoutes);
app.use(errorHandler);
import Employee from "../models/Employee.model.js";
import Advisor from "../models/Advisor.model.js";
import ChannelPartner from "../models/ChannelPartner.model.js";
import ChannelPartnerInvitation from "../models/ChannelPartnerInvitation.model.js";
import ChannelPartnerRegistrationSession from "../models/ChannelPartnerRegistrationSession.model.js";
import Otp from "../models/Otp.model.js";
import Counter from "../models/Counter.model.js";
import EsignRequest from "../models/EsignRequest.model.js";
import otpService from "../services/otp.service.js";
import whatsappMessageService from "../services/whatsappMessage.service.js";
import emailService from "../services/email.service.js";
import channelPartnerInvitationService from "../services/channelPartnerInvitation.service.js";

// ============================================================================
// In-Memory Mongoose Store with Atomic Conditional Update & Transaction Support
// ============================================================================
const createMemoryStore = () => {
    const collections = {
        employees: new Map(),
        advisors: new Map(),
        channelPartners: new Map(),
        invitations: new Map(),
        sessions: new Map(),
        otps: new Map(),
        counters: new Map(),
        esignRequests: new Map(),
    };

    const clone = (val) => {
        if (val === null || val === undefined || typeof val !== "object") return val;
        if (val instanceof Date) return new Date(val.getTime());
        if (val instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(val.toString());
        if (Array.isArray(val)) return val.map(clone);
        const out = {};
        for (const [k, v] of Object.entries(val)) {
            if (typeof v === "function") continue;
            out[k] = clone(v);
        }
        return out;
    };

    const getByPath = (obj, path) => {
        if (!obj) return undefined;
        return path.split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
    };

    const setByPath = (obj, path, value) => {
        const keys = path.split(".");
        let curr = obj;
        for (let i = 0; i < keys.length - 1; i++) {
            if (!curr[keys[i]] || typeof curr[keys[i]] !== "object") curr[keys[i]] = {};
            curr = curr[keys[i]];
        }
        curr[keys[keys.length - 1]] = value;
    };

    const eqId = (a, b) => String(a) === String(b);

    const matchesFilter = (doc, filter = {}) => {
        for (const [key, cond] of Object.entries(filter)) {
            if (key === "$and") {
                if (!cond.every((sub) => matchesFilter(doc, sub))) return false;
                continue;
            }
            if (key === "$or") {
                if (!cond.some((sub) => matchesFilter(doc, sub))) return false;
                continue;
            }
            if (key === "$expr") {
                const lt = cond.$lt;
                const gte = cond.$gte;
                if (lt) {
                    const left = getByPath(doc, lt[0].slice(1));
                    const right = getByPath(doc, lt[1].slice(1));
                    if (!(left < right)) return false;
                }
                if (gte) {
                    const left = getByPath(doc, gte[0].slice(1));
                    const right = getByPath(doc, gte[1].slice(1));
                    if (!(left >= right)) return false;
                }
                continue;
            }
            const val = getByPath(doc, key);
            if (cond && typeof cond === "object" && !(cond instanceof Date) && !(cond instanceof mongoose.Types.ObjectId) && !(cond instanceof RegExp)) {
                if ("$gt" in cond) {
                    if (val == null || !(new Date(val) > new Date(cond.$gt))) return false;
                }
                if ("$lte" in cond) {
                    if (val == null || !(new Date(val) <= new Date(cond.$lte))) return false;
                }
                if ("$ne" in cond) {
                    if (cond.$ne === null) {
                        if (val == null) return false;
                    } else if (Array.isArray(val)) {
                        // Mongoose array dot path like "registrations.channelPartnerId": { $ne: id }
                        if (val.some((v) => eqId(v, cond.$ne))) return false;
                    } else if (key.includes(".")) {
                        const [arrKey, subKey] = key.split(".");
                        const arr = doc[arrKey];
                        if (Array.isArray(arr)) {
                            if (arr.some((item) => eqId(item?.[subKey], cond.$ne))) return false;
                        } else if (eqId(val, cond.$ne)) {
                            return false;
                        }
                    } else if (eqId(val, cond.$ne)) {
                        return false;
                    }
                }
                if ("$in" in cond) {
                    if (!cond.$in.some((item) => eqId(val, item))) return false;
                }
                if ("$exists" in cond) {
                    const exists = val !== undefined;
                    if (exists !== cond.$exists) return false;
                }
            } else if (cond instanceof RegExp) {
                if (Array.isArray(doc.registrations) && key.startsWith("registrations.")) {
                    const subKey = key.split(".")[1];
                    if (!doc.registrations.some((r) => cond.test(String(r?.[subKey] || "")))) return false;
                } else if (!cond.test(String(val || ""))) {
                    return false;
                }
            } else {
                if (val instanceof mongoose.Types.ObjectId || cond instanceof mongoose.Types.ObjectId) {
                    if (!eqId(val, cond)) return false;
                } else if (val !== cond) {
                    return false;
                }
            }
        }
        return true;
    };

    const wrapDoc = (map, raw, ModelCtor, populateFields = {}) => {
        if (!raw) return null;
        const doc = clone(raw);
        doc.toObject = () => clone(raw);
        doc.markModified = () => {};
        doc.save = async (opts = {}) => {
            if (doc.__forceSaveError) {
                throw doc.__forceSaveError;
            }
            const now = new Date();
            if (!doc._id) doc._id = new mongoose.Types.ObjectId();
            if (!doc.createdAt) doc.createdAt = now;
            doc.updatedAt = now;
            const plain = clone({ ...doc });
            delete plain.toObject;
            delete plain.markModified;
            delete plain.save;
            map.set(String(doc._id), plain);
            return doc;
        };
        return doc;
    };

    const createQuery = (map, initialItems, isSingle = false) => {
        let items = initialItems;
        let selected = null;
        let sortSpec = null;
        let skipCount = 0;
        let limitCount = null;
        const populates = [];

        const exec = async () => {
            let result = items.map((d) => clone(d));
            if (sortSpec) {
                const [[sortKey, sortDir]] = Object.entries(sortSpec);
                result.sort((a, b) => {
                    const av = a[sortKey];
                    const bv = b[sortKey];
                    if (av < bv) return sortDir === -1 ? 1 : -1;
                    if (av > bv) return sortDir === -1 ? -1 : 1;
                    return 0;
                });
            }
            if (skipCount) result = result.slice(skipCount);
            if (limitCount !== null) result = result.slice(0, limitCount);

            const applySelectAndPopulate = (item) => {
                if (!item) return null;
                for (const pop of populates) {
                    if (pop.path === "createdBy" || pop.path === "revokedBy" || pop.path === "generatedBy" || pop.path === "approvedBy") {
                        const empId = item[pop.path];
                        if (empId) {
                            const emp = collections.employees.get(String(empId));
                            if (emp) item[pop.path] = { _id: emp._id, name: emp.name, email: emp.email };
                        }
                    } else if (pop.path === "department" && item.department) {
                        item.department = { _id: item.department, name: "Admin" };
                    } else if (pop.path === "registrations.channelPartnerId" && Array.isArray(item.registrations)) {
                        item.registrations = item.registrations.map((reg) => {
                            const cp = collections.channelPartners.get(String(reg.channelPartnerId));
                            return { ...reg, channelPartnerId: cp ? clone(cp) : reg.channelPartnerId };
                        });
                    }
                }
                if (selected === "-tokenHash") {
                    delete item.tokenHash;
                }
                return wrapDoc(map, item);
            };

            if (isSingle) {
                return result[0] ? applySelectAndPopulate(result[0]) : null;
            }
            return result.map(applySelectAndPopulate);
        };

        const q = {
            select(s) { selected = s; return q; },
            populate(path, select) { populates.push({ path, select }); return q; },
            sort(s) { sortSpec = s; return q; },
            skip(n) { skipCount = n; return q; },
            limit(n) { limitCount = n; return q; },
            session() { return q; },
            lean() { return q; },
            then(resolve, reject) { return exec().then(resolve, reject); },
        };
        return q;
    };

    const bindModel = (Model, map, defaults = {}) => {
        const orig = {
            findOne: Model.findOne,
            find: Model.find,
            findById: Model.findById,
            findOneAndUpdate: Model.findOneAndUpdate,
            create: Model.create,
            countDocuments: Model.countDocuments,
            updateMany: Model.updateMany,
            updateOne: Model.updateOne,
            deleteOne: Model.deleteOne,
        };

        Model.findOne = (filter = {}) => {
            const matched = [...map.values()].filter((d) => matchesFilter(d, filter));
            return createQuery(map, matched, true);
        };

        Model.find = (filter = {}) => {
            const matched = [...map.values()].filter((d) => matchesFilter(d, filter));
            return createQuery(map, matched, false);
        };

        Model.findById = (id) => {
            const doc = id ? map.get(String(id)) : null;
            return createQuery(map, doc ? [doc] : [], true);
        };

        Model.countDocuments = async (filter = {}) => {
            return [...map.values()].filter((d) => matchesFilter(d, filter)).length;
        };

        Model.create = async (payload) => {
            const now = new Date();
            const doc = {
                ...clone(defaults),
                ...clone(payload),
                _id: payload._id || new mongoose.Types.ObjectId(),
                createdAt: now,
                updatedAt: now,
            };
            map.set(String(doc._id), doc);
            return wrapDoc(map, doc);
        };

        Model.findOneAndUpdate = async (filter, update, options = {}) => {
            let target = [...map.values()].find((d) => matchesFilter(d, filter));
            if (!target && options.upsert) {
                target = {
                    ...clone(defaults),
                    ...clone(filter),
                    _id: new mongoose.Types.ObjectId(),
                    seq: 0,
                    createdAt: new Date(),
                };
            }
            if (!target) return null;
            const updated = clone(target);
            if (update.$inc) {
                for (const [k, v] of Object.entries(update.$inc)) {
                    updated[k] = (updated[k] || 0) + v;
                }
            }
            if (update.$set) {
                for (const [k, v] of Object.entries(update.$set)) {
                    setByPath(updated, k, clone(v));
                }
            }
            if (update.$push) {
                for (const [k, v] of Object.entries(update.$push)) {
                    if (!Array.isArray(updated[k])) updated[k] = [];
                    updated[k].push(clone(v));
                }
            }
            updated.updatedAt = new Date();
            map.set(String(updated._id), updated);
            return wrapDoc(map, updated);
        };

        Model.updateMany = async (filter, update) => {
            let modified = 0;
            for (const [id, d] of map.entries()) {
                if (matchesFilter(d, filter)) {
                    const updated = clone(d);
                    if (update.$set) {
                        for (const [k, v] of Object.entries(update.$set)) {
                            setByPath(updated, k, clone(v));
                        }
                    }
                    map.set(id, updated);
                    modified++;
                }
            }
            return { modifiedCount: modified };
        };

        Model.updateOne = async (filter, update) => {
            for (const [id, d] of map.entries()) {
                if (matchesFilter(d, filter)) {
                    const updated = clone(d);
                    if (update.$inc) {
                        for (const [k, v] of Object.entries(update.$inc)) {
                            updated[k] = (updated[k] || 0) + v;
                        }
                    }
                    if (update.$set) {
                        for (const [k, v] of Object.entries(update.$set)) {
                            setByPath(updated, k, clone(v));
                        }
                    }
                    if (update.$pull) {
                        for (const [k, cond] of Object.entries(update.$pull)) {
                            if (Array.isArray(updated[k])) {
                                updated[k] = updated[k].filter((item) => !matchesFilter(item, cond));
                            }
                        }
                    }
                    map.set(id, updated);
                    return { modifiedCount: 1 };
                }
            }
            return { modifiedCount: 0 };
        };

        Model.deleteOne = async (filter) => {
            for (const [id, d] of map.entries()) {
                if (matchesFilter(d, filter)) {
                    map.delete(id);
                    return { deletedCount: 1 };
                }
            }
            return { deletedCount: 0 };
        };

        return orig;
    };

    const snapshotAll = () => {
        const snap = {};
        for (const [k, map] of Object.entries(collections)) {
            snap[k] = new Map([...map.entries()].map(([id, doc]) => [id, clone(doc)]));
        }
        return snap;
    };

    const restoreAll = (snap) => {
        for (const [k, savedMap] of Object.entries(snap)) {
            collections[k].clear();
            for (const [id, doc] of savedMap.entries()) {
                collections[k].set(id, doc);
            }
        }
    };

    return {
        collections,
        bindAll() {
            bindModel(Employee, collections.employees, { isActive: true, isOwner: false });
            bindModel(Advisor, collections.advisors, { isActive: true });
            bindModel(ChannelPartner, collections.channelPartners, {
                currentStage: 1,
                completedStages: [],
                status: "pending",
                applicationStatus: "IN_PROGRESS",
                mobileVerified: false,
                emailVerified: false,
                registrationSource: "MANUAL",
                registrationCompletedAt: null,
            });
            bindModel(ChannelPartnerInvitation, collections.invitations, {
                feature: "channel_partner_registration",
                maxRegistrations: 1,
                registrationCount: 0,
                status: "active",
                registrations: [],
            });
            bindModel(ChannelPartnerRegistrationSession, collections.sessions, {
                mobileVerified: false,
                emailVerified: false,
                currentStage: 1,
                status: "IN_PROGRESS",
            });
            bindModel(Otp, collections.otps, { attempts: 0, maxAttempts: 5, verified: false });
            bindModel(Counter, collections.counters, { seq: 0 });
            bindModel(EsignRequest, collections.esignRequests, { status: "INITIATED" });
        },
        reset() {
            Object.values(collections).forEach((m) => m.clear());
        },
        snapshotAll,
        restoreAll,
    };
};

// ============================================================================
// In-Process Express HTTP Dispatcher (No TCP port binding needed in sandbox)
// ============================================================================
const store = createMemoryStore();
let lastWhatsappOtp = null;
let lastEmailOtp = null;

const request = (path, { method = "GET", headers = {}, body = null } = {}) => {
    return new Promise((resolve, reject) => {
        const rawBody = body ? JSON.stringify(body) : "";
        const socket = new Duplex({
            read() {},
            write(_chunk, _enc, cb) {
                cb();
            },
        });
        socket.remoteAddress = "127.0.0.1";

        const req = new http.IncomingMessage(socket);
        req.method = method;
        req.url = `/api/v1${path}`;
        req.headers = {
            host: "localhost:3000",
            ...(body
                ? {
                      "content-type": "application/json",
                      "content-length": String(Buffer.byteLength(rawBody)),
                  }
                : {}),
        };
        for (const [k, v] of Object.entries(headers)) {
            req.headers[k.toLowerCase()] = v;
        }

        const res = new http.ServerResponse(req);
        const chunks = [];
        res.assignSocket(socket);
        res.write = (chunk, encoding) => {
            if (chunk) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
            }
            return true;
        };
        const origEnd = res.end.bind(res);
        res.end = (chunk, encoding, cb) => {
            if (chunk) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
            }
            const text = Buffer.concat(chunks).toString("utf8");
            let json = null;
            try {
                json = JSON.parse(text);
            } catch {
                json = { raw: text };
            }
            origEnd(chunk, encoding, cb);
            resolve({ status: res.statusCode, data: json });
        };

        res.on("error", reject);
        app(req, res);

        if (rawBody) {
            req.push(rawBody);
        }
        req.push(null);
    });
};

const createAuthUser = async ({ isOwner = false, role = "admin", name = "Test Admin" } = {}) => {
    const id = new mongoose.Types.ObjectId();
    const groupId = isOwner ? id : new mongoose.Types.ObjectId();
    await Employee.create({
        _id: id,
        name,
        email: `${name.toLowerCase().replace(/\s+/g, ".")}@loansahayak.in`,
        mobile: "9000000099",
        role,
        isOwner,
        isActive: true,
        groupId,
        ownerId: groupId,
        designation: isOwner ? "Super Admin" : "Manager",
        department: new mongoose.Types.ObjectId(),
        createdBy: groupId,
    });
    const token = jwt.sign(
        {
            id: new mongoose.Types.ObjectId(),
            referenceId: id,
            role: "employee",
            groupId,
            ownerId: groupId,
        },
        process.env.JWT_SECRET,
        { expiresIn: "1h" }
    );
    return { employeeId: id, groupId, token };
};

describe("Private Channel Partner Registration Links", () => {
    let origStartSession;
    let origSendOtp;
    let origSendEmailOtp;
    let origCpSave;

    before(async () => {
        store.bindAll();

        // Intercept ChannelPartner prototype save for new instances (used in createVerifiedChannelPartner)
        origCpSave = ChannelPartner.prototype.save;
        ChannelPartner.prototype.save = async function () {
            if (this.__forceSaveError) throw this.__forceSaveError;
            const now = new Date();
            if (!this._id) this._id = new mongoose.Types.ObjectId();
            if (!this.createdAt) this.createdAt = now;
            this.updatedAt = now;
            const plain = this.toObject();
            store.collections.channelPartners.set(String(this._id), plain);
            return this;
        };

        // Transaction-aware startSession serialized with a lock (mirrors MongoDB document-level write locking)
        let txQueue = Promise.resolve();
        origStartSession = mongoose.startSession;
        mongoose.startSession = async () => {
            let snap = null;
            let active = false;
            let releaseLock = null;
            return {
                async startTransaction() {
                    // Wait for prior in-flight transaction to finish before snapshotting
                    let acquire;
                    const prev = txQueue;
                    txQueue = new Promise((res) => {
                        acquire = res;
                    });
                    await prev;
                    releaseLock = acquire;
                    snap = store.snapshotAll();
                    active = true;
                },
                inTransaction() {
                    return active;
                },
                async commitTransaction() {
                    active = false;
                    snap = null;
                    if (releaseLock) {
                        const fn = releaseLock;
                        releaseLock = null;
                        fn();
                    }
                },
                async abortTransaction() {
                    if (active && snap) {
                        store.restoreAll(snap);
                    }
                    active = false;
                    snap = null;
                    if (releaseLock) {
                        const fn = releaseLock;
                        releaseLock = null;
                        fn();
                    }
                },
                async endSession() {
                    active = false;
                    if (releaseLock) {
                        const fn = releaseLock;
                        releaseLock = null;
                        fn();
                    }
                },
            };
        };

        // Stub external WhatsApp and Email transports while preserving real OTP generation/hashing
        origSendOtp = whatsappMessageService.sendOtp;
        origSendEmailOtp = emailService.sendEmailOtp;
        whatsappMessageService.sendOtp = async (mobile, otp) => {
            lastWhatsappOtp = { mobile, otp };
            return { ok: true };
        };
        emailService.sendEmailOtp = async (email, otp) => {
            lastEmailOtp = { email, otp };
            return true;
        };
    });

    after(async () => {
        mongoose.startSession = origStartSession;
        whatsappMessageService.sendOtp = origSendOtp;
        emailService.sendEmailOtp = origSendEmailOtp;
        ChannelPartner.prototype.save = origCpSave;
    });

    beforeEach(() => {
        store.reset();
        lastWhatsappOtp = null;
        lastEmailOtp = null;
    });

    // ========================================================================
    // 1. Invitation Management & Security
    // ========================================================================
    describe("Invitation Management (Super Admin Only)", () => {
        it("rejects unauthenticated and non-owner users", async () => {
            const unauth = await request("/channel-partner-invitations", { method: "POST", body: { expirationOption: "7_days" } });
            assert.equal(unauth.status, 401);

            const nonOwner = await createAuthUser({ isOwner: false, name: "Regular Admin" });
            const forbiddenCreate = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${nonOwner.token}` },
                body: { expirationOption: "7_days", maxRegistrations: 1 },
            });
            assert.equal(forbiddenCreate.status, 403);

            const forbiddenList = await request("/channel-partner-invitations", {
                headers: { Authorization: `Bearer ${nonOwner.token}` },
            });
            assert.equal(forbiddenList.status, 403);
        });

        it("generates unique cryptographically random tokens, stores only SHA-256 hash, and hides raw token in list/details", async () => {
            const superAdmin = await createAuthUser({ isOwner: true, name: "Super Admin" });

            const res1 = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "7_days", maxRegistrations: 2 },
            });
            const res2 = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "15_days", maxRegistrations: 1 },
            });

            assert.equal(res1.status, 201);
            assert.equal(res2.status, 201);

            const url1 = res1.data.data.registrationUrl;
            const url2 = res2.data.data.registrationUrl;
            assert.ok(url1.startsWith("https://app.loansahayak.in/cp-register/"));
            assert.notEqual(url1, url2);

            const rawToken1 = url1.split("/cp-register/")[1];
            assert.equal(rawToken1.length, 64);

            const stored = store.collections.invitations.get(String(res1.data.data._id));
            assert.ok(stored);
            assert.notEqual(stored.tokenHash, rawToken1);
            assert.equal(stored.tokenHash, crypto.createHash("sha256").update(rawToken1).digest("hex"));

            // List API must never expose tokenHash or raw token
            const listRes = await request("/channel-partner-invitations", {
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });
            assert.equal(listRes.status, 200);
            assert.equal(listRes.data.data.invitations.length, 2);
            for (const inv of listRes.data.data.invitations) {
                assert.equal(inv.tokenHash, undefined);
                assert.equal(inv.token, undefined);
                assert.equal(inv.registrationUrl, undefined);
            }

            // Details API
            const detRes = await request(`/channel-partner-invitations/${res1.data.data._id}`, {
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });
            assert.equal(detRes.status, 200);
            assert.equal(detRes.data.data.tokenHash, undefined);
            assert.equal(detRes.data.data.maxRegistrations, 2);
            assert.equal(detRes.data.data.remainingRegistrations, 2);
        });

        it("revokes an active invitation", async () => {
            const superAdmin = await createAuthUser({ isOwner: true });
            const createRes = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "1_day", maxRegistrations: 1 },
            });
            const id = createRes.data.data._id;
            const rawToken = createRes.data.data.registrationUrl.split("/cp-register/")[1];

            const revRes = await request(`/channel-partner-invitations/${id}/revoke`, {
                method: "PATCH",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });
            assert.equal(revRes.status, 200);
            assert.equal(revRes.data.data.status, "revoked");

            const valRes = await request(`/channel-partner-invitations/validate/${rawToken}`);
            assert.equal(valRes.status, 410);
            assert.equal(valRes.data.code, "INVITATION_REVOKED");
        });

        it("filters, searches, and paginates invitations without exposing token hashes", async () => {
            const superAdmin = await createAuthUser({ isOwner: true, name: "Owner Alpha" });
            const createdIds = [];
            for (let i = 0; i < 3; i++) {
                const res = await request("/channel-partner-invitations", {
                    method: "POST",
                    headers: { Authorization: `Bearer ${superAdmin.token}` },
                    body: { expirationOption: "7_days", maxRegistrations: 1 },
                });
                assert.equal(res.status, 201);
                createdIds.push(res.data.data._id);
            }
            // Mark second as expired and revoke third
            store.collections.invitations.get(String(createdIds[1])).expiresAt = new Date(Date.now() - 1000);
            await request(`/channel-partner-invitations/${createdIds[2]}/revoke`, {
                method: "PATCH",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });

            const activeList = await request("/channel-partner-invitations?status=active", {
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });
            assert.equal(activeList.status, 200);
            assert.equal(activeList.data.data.invitations.length, 1);

            const expiredList = await request("/channel-partner-invitations?status=expired", {
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });
            assert.equal(expiredList.status, 200);
            assert.equal(expiredList.data.data.invitations.length, 1);

            const revokedList = await request("/channel-partner-invitations?status=revoked", {
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });
            assert.equal(revokedList.status, 200);
            assert.equal(revokedList.data.data.invitations.length, 1);

            const paged = await request("/channel-partner-invitations?page=1&limit=2", {
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });
            assert.equal(paged.status, 200);
            assert.equal(paged.data.data.invitations.length, 2);
            assert.equal(paged.data.data.totalCount, 3);
            assert.equal(paged.data.data.totalPages, 2);
        });

        it("derives registrationUrl from server IP or domain when accessed remotely", async () => {
            const superAdmin = await createAuthUser({ isOwner: true, name: "Remote Owner" });
            const origFrontendUrl = process.env.FRONTEND_URL;
            process.env.FRONTEND_URL = "http://localhost:5173";

            try {
                const ipRes = await request("/channel-partner-invitations", {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${superAdmin.token}`,
                        Origin: "http://13.234.45.67:5173",
                    },
                    body: { expirationOption: "7_days", maxRegistrations: 1 },
                });
                assert.equal(ipRes.status, 201);
                assert.ok(ipRes.data.data.registrationUrl.startsWith("http://13.234.45.67:5173/cp-register/"));

                const domainRes = await request("/channel-partner-invitations", {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${superAdmin.token}`,
                        Origin: "https://app.loansahayak.in",
                    },
                    body: { expirationOption: "7_days", maxRegistrations: 1 },
                });
                assert.equal(domainRes.status, 201);
                assert.ok(domainRes.data.data.registrationUrl.startsWith("https://app.loansahayak.in/cp-register/"));
            } finally {
                process.env.FRONTEND_URL = origFrontendUrl;
            }
        });
    });

    // ========================================================================
    // 2. Invitation Validation
    // ========================================================================
    describe("Invitation Validation", () => {
        it("validates active, invalid, expired, revoked, and limit-reached tokens", async () => {
            const superAdmin = await createAuthUser({ isOwner: true });
            const createRes = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "7_days", maxRegistrations: 1 },
            });
            const rawToken = createRes.data.data.registrationUrl.split("/cp-register/")[1];
            const invId = String(createRes.data.data._id);

            // Valid
            const okRes = await request(`/channel-partner-invitations/validate/${rawToken}`);
            assert.equal(okRes.status, 200);
            assert.equal(okRes.data.data.valid, true);

            // Invalid token
            const badRes = await request("/channel-partner-invitations/validate/not-a-valid-token");
            assert.equal(badRes.status, 404);
            assert.equal(badRes.data.code, "INVALID_TOKEN");

            // Expired
            const invDoc = store.collections.invitations.get(invId);
            invDoc.expiresAt = new Date(Date.now() - 60_000);
            const expRes = await request(`/channel-partner-invitations/validate/${rawToken}`);
            assert.equal(expRes.status, 410);
            assert.equal(expRes.data.code, "INVITATION_EXPIRED");

            // Limit reached
            invDoc.expiresAt = new Date(Date.now() + 86_400_000);
            invDoc.registrationCount = 1;
            const limitRes = await request(`/channel-partner-invitations/validate/${rawToken}`);
            assert.equal(limitRes.status, 410);
            assert.equal(limitRes.data.code, "INVITATION_LIMIT_REACHED");
        });
    });

    // ========================================================================
    // 3. End-to-End Registration, OTPs, Duplicates, Session & Revocation
    // ========================================================================
    describe("Registration Flow, OTPs & Security", () => {
        const startSessionForLink = async (maxRegistrations = 1) => {
            const superAdmin = await createAuthUser({ isOwner: true });
            const createRes = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "7_days", maxRegistrations },
            });
            const rawToken = createRes.data.data.registrationUrl.split("/cp-register/")[1];
            const sessRes = await request("/channel-partner-invitations/public/session", {
                method: "POST",
                body: { token: rawToken },
            });
            assert.equal(sessRes.status, 201);
            return {
                superAdmin,
                invitationId: createRes.data.data._id,
                rawToken,
                sessionToken: sessRes.data.data.sessionToken,
            };
        };

        it("completes WhatsApp OTP, Email OTP, document submission, and increments count once", async () => {
            const { superAdmin, invitationId, sessionToken } = await startSessionForLink(1);

            const sessGet = await request("/channel-partner-invitations/public/session", {
                headers: { "x-registration-session": sessionToken },
            });
            assert.equal(sessGet.status, 200);
            assert.ok(sessGet.data.data.invitation?.expiresAt);

            // Send WhatsApp OTP
            const waSend = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9876543210" },
            });
            assert.equal(waSend.status, 200);
            assert.ok(lastWhatsappOtp?.otp);

            // Registration count MUST NOT increment before completion
            const invBefore = store.collections.invitations.get(String(invitationId));
            assert.equal(invBefore.registrationCount, 0);

            // Invalid WhatsApp OTP rejected
            const badWa = await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9876543210", otp: "000000" },
            });
            assert.equal(badWa.status, 400);

            // Valid WhatsApp OTP
            const waVerify = await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9876543210", otp: lastWhatsappOtp.otp },
            });
            assert.equal(waVerify.status, 200);
            assert.equal(waVerify.data.mobileVerified, true);

            // Send Email OTP
            const emSend = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9876543210", email: "partner@example.com" },
            });
            assert.equal(emSend.status, 200);
            assert.ok(lastEmailOtp?.otp);

            // Invalid Email OTP rejected
            const badEm = await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9876543210", email: "partner@example.com", otp: "999999" },
            });
            assert.equal(badEm.status, 400);

            // Valid Email OTP -> creates ChannelPartner record
            const emVerify = await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9876543210", email: "partner@example.com", otp: lastEmailOtp.otp },
            });
            assert.equal(emVerify.status, 200);
            assert.equal(emVerify.data.emailVerified, true);
            assert.ok(emVerify.data.channelPartnerId);
            assert.ok(emVerify.data.applicationNumber.startsWith("LSPA-"));

            // Simulate submitted documents on the CP record and finalize registration
            const cp = store.collections.channelPartners.get(emVerify.data.channelPartnerId);
            cp.documents = { status: "SUBMITTED", submittedAt: new Date(), docStates: {} };

            const completeRes = await request("/channel-partner-invitations/public/complete", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: {},
            });
            assert.equal(completeRes.status, 200);
            assert.equal(completeRes.data.data.applicationNumber, emVerify.data.applicationNumber);

            const invAfter = store.collections.invitations.get(String(invitationId));
            assert.equal(invAfter.registrationCount, 1);
            assert.equal(invAfter.registrations.length, 1);

            // Repeated submission must fail
            const dupSubmit = await request("/channel-partner-invitations/public/complete", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: {},
            });
            assert.equal(dupSubmit.status, 409);

            // Details view shows registered partner
            const detRes = await request(`/channel-partner-invitations/${invitationId}`, {
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });
            assert.equal(detRes.status, 200);
            assert.equal(detRes.data.data.status, "used");
            assert.equal(detRes.data.data.registrations.length, 1);
            assert.equal(detRes.data.data.registrations[0].mobile, "9876543210");

            // Post-submission Stages 7-9: owner session can check eSign status, but agreement generation requires APPROVED docs
            const agBeforeApprove = await request("/channel-partner-invitations/public/agreement/generate", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: {},
            });
            assert.equal(agBeforeApprove.status, 403);

            const esignRes = await request("/channel-partner-invitations/public/esign/active", {
                headers: { "x-registration-session": sessionToken },
            });
            assert.equal(esignRes.status, 200);
            assert.equal(esignRes.data.data.adminSigned, false);
        });

        it("blocks duplicate mobile, duplicate email, expired sessions, and mid-registration revocation", async () => {
            await ChannelPartner.create({
                mobile: "9111111111",
                email: "existing@example.com",
                mobileVerified: true,
                emailVerified: true,
            });

            const { superAdmin, invitationId, sessionToken } = await startSessionForLink(2);

            // Duplicate mobile
            const dupMob = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9111111111" },
            });
            assert.equal(dupMob.status, 409);

            // Fresh mobile succeeds
            const okMob = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9222222222" },
            });
            assert.equal(okMob.status, 200);
            await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9222222222", otp: lastWhatsappOtp.otp },
            });

            // Duplicate email
            const dupEm = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9222222222", email: "existing@example.com" },
            });
            assert.equal(dupEm.status, 409);

            // Revoke invitation mid-registration -> subsequent session calls fail with 410
            await request(`/channel-partner-invitations/${invitationId}/revoke`, {
                method: "PATCH",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });
            const afterRevoke = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9222222222", email: "new@example.com" },
            });
            assert.equal(afterRevoke.status, 410);
            assert.equal(afterRevoke.data.code, "INVITATION_REVOKED");

            // Expired session check
            const { sessionToken: sess2 } = await startSessionForLink(2);
            const sessHash = channelPartnerInvitationService.hashToken(sess2);
            for (const s of store.collections.sessions.values()) {
                if (s.sessionTokenHash === sessHash) {
                    s.expiresAt = new Date(Date.now() - 1000);
                }
            }
            const expSessRes = await request("/channel-partner-invitations/public/session", {
                headers: { "x-registration-session": sess2 },
            });
            assert.equal(expSessRes.status, 401);
            assert.equal(expSessRes.data.code, "SESSION_EXPIRED");
        });
    });

    // ========================================================================
    // 4. Concurrency & Transaction Rollback Safety
    // ========================================================================
    describe("Concurrency & Transaction Safety", () => {
        it("allows only 1 winner when 2 users simultaneously submit on a single-use link", async () => {
            const superAdmin = await createAuthUser({ isOwner: true });
            const createRes = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "7_days", maxRegistrations: 1 },
            });
            const invId = String(createRes.data.data._id);
            const rawToken = createRes.data.data.registrationUrl.split("/cp-register/")[1];

            const prepareCandidate = async (mobile, email) => {
                const sRes = await request("/channel-partner-invitations/public/session", {
                    method: "POST",
                    body: { token: rawToken },
                });
                const st = sRes.data.data.sessionToken;
                await request("/channel-partner-invitations/public/otp/send", {
                    method: "POST",
                    headers: { "x-registration-session": st },
                    body: { channel: "mobile", purpose: "channel_partner_mobile", mobile },
                });
                await request("/channel-partner-invitations/public/otp/verify", {
                    method: "POST",
                    headers: { "x-registration-session": st },
                    body: { channel: "mobile", purpose: "channel_partner_mobile", mobile, otp: lastWhatsappOtp.otp },
                });
                await request("/channel-partner-invitations/public/otp/send", {
                    method: "POST",
                    headers: { "x-registration-session": st },
                    body: { channel: "email", purpose: "channel_partner_email", mobile, email },
                });
                const ev = await request("/channel-partner-invitations/public/otp/verify", {
                    method: "POST",
                    headers: { "x-registration-session": st },
                    body: { channel: "email", purpose: "channel_partner_email", mobile, email, otp: lastEmailOtp.otp },
                });
                const cp = store.collections.channelPartners.get(ev.data.channelPartnerId);
                cp.documents = { status: "SUBMITTED", submittedAt: new Date(), docStates: {} };
                return st;
            };

            const st1 = await prepareCandidate("9333333331", "race1@example.com");
            const st2 = await prepareCandidate("9333333332", "race2@example.com");

            const [r1, r2] = await Promise.all([
                request("/channel-partner-invitations/public/complete", {
                    method: "POST",
                    headers: { "x-registration-session": st1 },
                    body: {},
                }),
                request("/channel-partner-invitations/public/complete", {
                    method: "POST",
                    headers: { "x-registration-session": st2 },
                    body: {},
                }),
            ]);

            const statuses = [r1.status, r2.status].sort((a, b) => a - b);
            assert.deepEqual(statuses, [200, 410]);

            const inv = store.collections.invitations.get(invId);
            assert.equal(inv.registrationCount, 1);
            assert.equal(inv.registrations.length, 1);
        });

        it("rolls back invitation registrationCount if ChannelPartner save fails during transaction", async () => {
            const superAdmin = await createAuthUser({ isOwner: true });
            const createRes = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "7_days", maxRegistrations: 1 },
            });
            const invId = String(createRes.data.data._id);
            const rawToken = createRes.data.data.registrationUrl.split("/cp-register/")[1];

            const sRes = await request("/channel-partner-invitations/public/session", {
                method: "POST",
                body: { token: rawToken },
            });
            const st = sRes.data.data.sessionToken;

            await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": st },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9444444444" },
            });
            await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": st },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9444444444", otp: lastWhatsappOtp.otp },
            });
            await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": st },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9444444444", email: "rollback@example.com" },
            });
            const ev = await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": st },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9444444444", email: "rollback@example.com", otp: lastEmailOtp.otp },
            });

            const cp = store.collections.channelPartners.get(ev.data.channelPartnerId);
            cp.documents = { status: "SUBMITTED", submittedAt: new Date(), docStates: {} };

            // Force save failure on cp inside transaction
            const origFindById = ChannelPartner.findById;
            ChannelPartner.findById = (id) => {
                const q = origFindById(id);
                const origThen = q.then.bind(q);
                q.then = (res, rej) =>
                    origThen((doc) => {
                        if (doc && String(doc._id) === ev.data.channelPartnerId) {
                            doc.__forceSaveError = new Error("Simulated DB write failure");
                        }
                        return res(doc);
                    }, rej);
                return q;
            };

            try {
                const failRes = await request("/channel-partner-invitations/public/complete", {
                    method: "POST",
                    headers: { "x-registration-session": st },
                    body: {},
                });
                assert.equal(failRes.status, 500);
            } finally {
                ChannelPartner.findById = origFindById;
            }

            // Slot MUST NOT be consumed after rollback
            const invAfter = store.collections.invitations.get(invId);
            assert.equal(invAfter.registrationCount, 0);
            assert.equal(invAfter.registrations.length, 0);
        });

        it("enforces atomic limit when standalone MongoDB does not support transactions", async () => {
            const superAdmin = await createAuthUser({ isOwner: true });
            const createRes = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "7_days", maxRegistrations: 1 },
            });
            const invId = String(createRes.data.data._id);
            const rawToken = createRes.data.data.registrationUrl.split("/cp-register/")[1];

            const savedStartSession = mongoose.startSession;
            mongoose.startSession = async () => ({
                startTransaction() {
                    const err = new Error("Transaction numbers are only allowed on a replica set member or mongos");
                    err.code = 20;
                    throw err;
                },
                inTransaction() { return false; },
                async abortTransaction() {},
                async endSession() {},
            });

            try {
                const sRes = await request("/channel-partner-invitations/public/session", {
                    method: "POST",
                    body: { token: rawToken },
                });
                const st = sRes.data.data.sessionToken;
                await request("/channel-partner-invitations/public/otp/send", {
                    method: "POST",
                    headers: { "x-registration-session": st },
                    body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9666666661" },
                });
                await request("/channel-partner-invitations/public/otp/verify", {
                    method: "POST",
                    headers: { "x-registration-session": st },
                    body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9666666661", otp: lastWhatsappOtp.otp },
                });
                await request("/channel-partner-invitations/public/otp/send", {
                    method: "POST",
                    headers: { "x-registration-session": st },
                    body: { channel: "email", purpose: "channel_partner_email", mobile: "9666666661", email: "fallback@example.com" },
                });
                const ev = await request("/channel-partner-invitations/public/otp/verify", {
                    method: "POST",
                    headers: { "x-registration-session": st },
                    body: { channel: "email", purpose: "channel_partner_email", mobile: "9666666661", email: "fallback@example.com", otp: lastEmailOtp.otp },
                });
                const cp = store.collections.channelPartners.get(ev.data.channelPartnerId);
                cp.documents = { status: "SUBMITTED", submittedAt: new Date(), docStates: {} };

                const completeRes = await request("/channel-partner-invitations/public/complete", {
                    method: "POST",
                    headers: { "x-registration-session": st },
                    body: {},
                });
                assert.equal(completeRes.status, 200);
                assert.equal(store.collections.invitations.get(invId).registrationCount, 1);
            } finally {
                mongoose.startSession = savedStartSession;
            }
        });
    });

    // ========================================================================
    // 5. Regression: Existing Manual OTP & Code Generation Flows
    // ========================================================================
    describe("Regression: Existing Manual OTP & Channel Partner Code Flow", () => {
        it("preserves existing manual /api/v1/otp/send and /verify flow", async () => {
            const sendWa = await request("/otp/send", {
                method: "POST",
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9555555555" },
            });
            assert.equal(sendWa.status, 200);
            assert.ok(lastWhatsappOtp?.otp);

            const verifyWa = await request("/otp/verify", {
                method: "POST",
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9555555555", otp: lastWhatsappOtp.otp },
            });
            assert.equal(verifyWa.status, 200);
            assert.equal(verifyWa.data.mobileVerified, true);
            assert.equal(verifyWa.data.currentStage, 2);

            const sendEm = await request("/otp/send", {
                method: "POST",
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9555555555", email: "manual@example.com" },
            });
            assert.equal(sendEm.status, 200);
            assert.ok(lastEmailOtp?.otp);

            const verifyEm = await request("/otp/verify", {
                method: "POST",
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9555555555", email: "manual@example.com", otp: lastEmailOtp.otp },
            });
            assert.equal(verifyEm.status, 200);
            assert.equal(verifyEm.data.emailVerified, true);
            assert.equal(verifyEm.data.currentStage, 3);
        });

        it("preserves LSP code generation, Level 1/2 referral derivation, and Fixed/Variable deal config for invitation CPs", async () => {
            const superAdmin = await createAuthUser({ isOwner: true });

            // Create Level 2 and Level 1 active referrers
            const ref2 = await ChannelPartner.create({
                mobile: "9700000002",
                email: "ref2@example.com",
                code: "LSP-000001",
                status: "active",
                processedDealType: "Fixed",
                processedDealPercentage: 10,
                reportedDealType: "Fixed",
                reportedDealPercentage: 8,
            });
            const ref1 = await ChannelPartner.create({
                mobile: "9700000001",
                email: "ref1@example.com",
                code: "LSP-000002",
                status: "active",
                referredByLevel1Id: ref2._id,
                processedDealType: "Fixed",
                processedDealPercentage: 7,
                reportedDealType: "Fixed",
                reportedDealPercentage: 6,
            });
            const invCp = await ChannelPartner.create({
                mobile: "9700000003",
                email: "invcp@example.com",
                mobileVerified: true,
                emailVerified: true,
                registrationSource: "INVITATION_LINK",
                panDetails: { fullName: "Invited Partner" },
            });

            const codeRes = await request("/channel-partner-codes", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: {
                    channelPartnerId: String(invCp._id),
                    referredByLevel1Id: String(ref1._id),
                    processedDealType: "Fixed",
                    processedDealPercentage: 5,
                    reportedDealType: "Variable",
                    reportedDealPercentage: 4,
                },
            });
            assert.equal(codeRes.status, 200);
            assert.ok(codeRes.data.data.code.startsWith("LSP-"));

            const savedCp = store.collections.channelPartners.get(String(invCp._id));
            assert.equal(String(savedCp.referredByLevel1Id), String(ref1._id));
            assert.equal(String(savedCp.referredByLevel2Id), String(ref2._id));
            assert.equal(savedCp.processedDealType, "Fixed");
            assert.equal(savedCp.processedBalanceReferralDealPercentage, 2);
            assert.equal(savedCp.reportedDealType, "Variable");
            assert.equal(savedCp.reportedBalanceReferralDealPercentage, 0);
        });
    });

    // ========================================================================
    // 6. No Time Limit Invitations & Same-Token Resume Onboarding
    // ========================================================================
    describe("No Time Limit & Same-Token Resume Onboarding", () => {
        it("supports no_expiry invitations with expiresAt=null across create, list, validate, and complete", async () => {
            const superAdmin = await createAuthUser({ isOwner: true });

            const createRes = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "no_expiry", maxRegistrations: 2 },
            });
            assert.equal(createRes.status, 201);
            assert.equal(createRes.data.data.expiresAt, null);
            assert.equal(createRes.data.data.noExpiry, true);
            assert.equal(createRes.data.data.status, "active");

            const rawToken = createRes.data.data.registrationUrl.split("/cp-register/")[1];
            const invitationId = String(createRes.data.data._id);

            const listRes = await request("/channel-partner-invitations?status=active", {
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });
            assert.equal(listRes.status, 200);
            assert.equal(listRes.data.data.invitations.length, 1);
            assert.equal(listRes.data.data.invitations[0].expiresAt, null);
            assert.equal(listRes.data.data.invitations[0].noExpiry, true);
            assert.equal(listRes.data.data.invitations[0].status, "active");

            const valRes = await request(`/channel-partner-invitations/validate/${rawToken}`);
            assert.equal(valRes.status, 200);
            assert.equal(valRes.data.data.expiresAt, null);
            assert.equal(valRes.data.data.noExpiry, true);

            const sessRes = await request("/channel-partner-invitations/public/session", {
                method: "POST",
                body: { token: rawToken },
            });
            assert.equal(sessRes.status, 201);
            const sessionToken = sessRes.data.data.sessionToken;

            const waSend = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9811111111" },
            });
            assert.equal(waSend.status, 200);
            const waVerify = await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9811111111", otp: lastWhatsappOtp.otp },
            });
            assert.equal(waVerify.status, 200);

            const emSend = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9811111111", email: "noexpiry@example.com" },
            });
            assert.equal(emSend.status, 200);
            const emVerify = await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9811111111", email: "noexpiry@example.com", otp: lastEmailOtp.otp },
            });
            assert.equal(emVerify.status, 200);

            const cp = store.collections.channelPartners.get(emVerify.data.channelPartnerId);
            cp.documents = { status: "SUBMITTED", submittedAt: new Date(), docStates: {} };

            const compRes = await request("/channel-partner-invitations/public/complete", {
                method: "POST",
                headers: { "x-registration-session": sessionToken },
                body: {},
            });
            assert.equal(compRes.status, 200);
            const invAfter = store.collections.invitations.get(invitationId);
            assert.equal(invAfter.registrationCount, 1);
            assert.equal(invAfter.maxRegistrations, 2);
        });

        it("resumes onboarding when the same token URL encounters its own partial CP, but rejects 409 for a different token", async () => {
            const superAdmin = await createAuthUser({ isOwner: true });

            const invA = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "7_days", maxRegistrations: 2 },
            });
            const tokenA = invA.data.data.registrationUrl.split("/cp-register/")[1];

            const invB = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "7_days", maxRegistrations: 2 },
            });
            const tokenB = invB.data.data.registrationUrl.split("/cp-register/")[1];

            // User starts onboarding on Token A and verifies mobile + email
            const sessA1 = await request("/channel-partner-invitations/public/session", {
                method: "POST",
                body: { token: tokenA },
            });
            assert.equal(sessA1.status, 201);
            const sessionA1 = sessA1.data.data.sessionToken;

            await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionA1 },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9822222222" },
            });
            await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": sessionA1 },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9822222222", otp: lastWhatsappOtp.otp },
            });

            await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionA1 },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9822222222", email: "resume@example.com" },
            });
            await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": sessionA1 },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9822222222", email: "resume@example.com", otp: lastEmailOtp.otp },
            });

            // Re-open the SAME token A URL in a new browser/incognito session
            const sessA2 = await request("/channel-partner-invitations/public/session", {
                method: "POST",
                body: { token: tokenA },
            });
            assert.equal(sessA2.status, 201);
            const sessionA2 = sessA2.data.data.sessionToken;

            const statusSame = await request("/channel-partner-invitations/public/status?mobile=9822222222", {
                headers: { "x-registration-session": sessionA2 },
            });
            assert.equal(statusSame.status, 200);
            assert.equal(statusSame.data.existingChannelPartner, true);
            assert.equal(statusSame.data.mobileVerified, true);
            assert.equal(statusSame.data.emailVerified, true);
            assert.equal(statusSame.data.email, "resume@example.com");
            assert.equal(statusSame.data.message, "Mobile number recognized. Resuming Channel Partner onboarding...");

            // Also verify POST /public/otp/send on a fresh session of token A returns resume info instead of 409
            const sessA3 = await request("/channel-partner-invitations/public/session", {
                method: "POST",
                body: { token: tokenA },
            });
            assert.equal(sessA3.status, 201);
            const sendSameRes = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessA3.data.data.sessionToken },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9822222222" },
            });
            assert.equal(sendSameRes.status, 200);
            assert.equal(sendSameRes.data.existingChannelPartner, true);
            assert.equal(sendSameRes.data.mobileVerified, true);
            assert.equal(sendSameRes.data.message, "Mobile number recognized. Resuming Channel Partner onboarding...");

            // Now open a DIFFERENT token B and enter the same mobile -> must return 409
            const sessB = await request("/channel-partner-invitations/public/session", {
                method: "POST",
                body: { token: tokenB },
            });
            assert.equal(sessB.status, 201);
            const sessionB = sessB.data.data.sessionToken;

            const statusDiff = await request("/channel-partner-invitations/public/status?mobile=9822222222", {
                headers: { "x-registration-session": sessionB },
            });
            assert.equal(statusDiff.status, 409);
            assert.equal(statusDiff.data.message, "This mobile number is already registered with another Channel Partner.");

            const sendDiff = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": sessionB },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9822222222" },
            });
            assert.equal(sendDiff.status, 409);
            assert.equal(sendDiff.data.message, "This mobile number is already registered with another Channel Partner.");
        });

        it("frees orphaned draft Channel Partner when prior invitation is revoked/expired/exhausted, allowing registration on a new invitation", async () => {
            const superAdmin = await createAuthUser({ isOwner: true });

            const invOld = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "7_days", maxRegistrations: 1 },
            });
            const invOldId = invOld.data.data._id;
            const tokenOld = invOld.data.data.registrationUrl.split("/cp-register/")[1];

            const invNew = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "7_days", maxRegistrations: 1 },
            });
            const tokenNew = invNew.data.data.registrationUrl.split("/cp-register/")[1];

            // User verifies mobile + email on old invitation (creates draft CP, not yet submitted)
            const sOld = await request("/channel-partner-invitations/public/session", {
                method: "POST",
                body: { token: tokenOld },
            });
            const stOld = sOld.data.data.sessionToken;

            await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": stOld },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9833333333" },
            });
            await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": stOld },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9833333333", otp: lastWhatsappOtp.otp },
            });
            await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": stOld },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9833333333", email: "orphan@example.com" },
            });
            await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": stOld },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9833333333", email: "orphan@example.com", otp: lastEmailOtp.otp },
            });

            // Revoke old invitation before user finishes registration
            await request(`/channel-partner-invitations/${invOldId}/revoke`, {
                method: "PATCH",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
            });

            // User opens new invitation and registers with same mobile + email -> should succeed cleanly
            const sNew = await request("/channel-partner-invitations/public/session", {
                method: "POST",
                body: { token: tokenNew },
            });
            assert.equal(sNew.status, 201);
            const stNew = sNew.data.data.sessionToken;

            const mobSendNew = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": stNew },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9833333333" },
            });
            assert.equal(mobSendNew.status, 200);
            assert.equal(mobSendNew.data.existingChannelPartner, undefined);

            const mobVerifyNew = await request("/channel-partner-invitations/public/otp/verify", {
                method: "POST",
                headers: { "x-registration-session": stNew },
                body: { channel: "mobile", purpose: "channel_partner_mobile", mobile: "9833333333", otp: lastWhatsappOtp.otp },
            });
            assert.equal(mobVerifyNew.status, 200);

            const emSendNew = await request("/channel-partner-invitations/public/otp/send", {
                method: "POST",
                headers: { "x-registration-session": stNew },
                body: { channel: "email", purpose: "channel_partner_email", mobile: "9833333333", email: "orphan@example.com" },
            });
            assert.equal(emSendNew.status, 200);
        });

        it("rejects invalid expirationOption and handles comma-separated FRONTEND_URL", async () => {
            const superAdmin = await createAuthUser({ isOwner: true });

            const badOpt = await request("/channel-partner-invitations", {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdmin.token}` },
                body: { expirationOption: "99_years", expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
            });
            assert.equal(badOpt.status, 400);
            assert.equal(badOpt.data.code, "INVALID_EXPIRATION");

            const origFrontendUrl = process.env.FRONTEND_URL;
            process.env.FRONTEND_URL = "https://app.loansahayak.in,http://localhost:5173";
            try {
                const url = channelPartnerInvitationService.buildRegistrationUrl("a".repeat(64));
                assert.equal(url, `https://app.loansahayak.in/cp-register/${"a".repeat(64)}`);
            } finally {
                process.env.FRONTEND_URL = origFrontendUrl;
            }
        });
    });
});
