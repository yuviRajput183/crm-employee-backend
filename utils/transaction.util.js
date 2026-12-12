import mongoose from "mongoose";

const isTransactionUnsupportedError = (error) => {
    if (!error) return false;
    const message = String(error.message || "");
    return (
        error.code === 20 ||
        error.codeName === "IllegalOperation" ||
        message.includes("Transaction numbers are only allowed on a replica set member or mongos")
    );
};

/**
 * Executes `work(session)` inside a MongoDB transaction when supported by the deployment.
 * Falls back to running `work(null)` (relying on atomic conditional updates) if MongoDB
 * is running as a standalone server without replica set transactions.
 */
export async function runWithOptionalTransaction(work) {
    let session = null;
    try {
        session = await mongoose.startSession();
        session.startTransaction();
        const result = await work(session);
        await session.commitTransaction();
        return { result, usedTransaction: true };
    } catch (error) {
        if (session) {
            try {
                if (session.inTransaction()) {
                    await session.abortTransaction();
                }
            } catch (_) {
                // Ignore abort errors on cleanup
            }
        }
        if (isTransactionUnsupportedError(error)) {
            const result = await work(null);
            return { result, usedTransaction: false };
        }
        throw error;
    } finally {
        if (session) {
            await session.endSession();
        }
    }
}
