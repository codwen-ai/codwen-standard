// sign.mjs - detached ed25519 signatures over ledger records.
//
// Why: a ledger is append-only and git-native, and any clone can append a line.
// A signature binds WHO wrote a record to WHAT it says, so a reader can tell an
// authored line from one injected into the file by hand or by another process.
// The signature is detached (a `sig` field on the record) and covers only the
// semantic payload - the same fields the content hash covers, plus the identity
// and time - serialised with sorted keys so the bytes are identical on every
// machine and in every JSON implementation.
//
// Nothing here imports a dependency: ed25519 and DER/PEM handling come from
// node:crypto. Keys are exchanged as base64 of the DER form (SPKI public,
// PKCS8 private) or as PEM text; both are accepted on the way in.
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { readLedger, ledgerFile } from './ledger.mjs';

// The record fields the signature covers, in the canonical order used to build
// the payload. `hash` is deliberately excluded: it is a fold convenience, not an
// authorship claim, and a tampered hash must not silently invalidate a good sig.
export const SIGNED_FIELDS = ['op', 'key', 'set', 'note', 'id', 'ts', 'by'];
export const SIG_FIELD = 'sig';

// ---------------------------------------------------------------- keys
function toPrivateKey(input) {
    if (input && typeof input === 'object' && input.type) return input; // already a KeyObject
    if (typeof input !== 'string' || !input.trim()) throw new Error('privateKey must be a KeyObject, PEM string or base64 PKCS8 DER');
    if (input.includes('-----BEGIN')) return createPrivateKey(input);
    return createPrivateKey({ key: Buffer.from(input, 'base64'), format: 'der', type: 'pkcs8' });
}

function toPublicKey(input) {
    if (input && typeof input === 'object' && input.type) return input;
    if (typeof input !== 'string' || !input.trim()) throw new Error('publicKey must be a KeyObject, PEM string or base64 SPKI DER');
    if (input.includes('-----BEGIN')) return createPublicKey(input);
    return createPublicKey({ key: Buffer.from(input, 'base64'), format: 'der', type: 'spki' });
}

// A fresh ed25519 pair, base64-encoded DER (SPKI public, PKCS8 private).
export function generateKeypair() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    return {
        publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    };
}

// ---------------------------------------------------------------- canonical form
// Stable JSON: object keys sorted, arrays in order, so the signed bytes never
// depend on the order a JSON writer happened to emit or a parser reordered them.
function canonical(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

// The exact bytes a signature commits to: only the signed fields that are
// present, key-sorted, deep-stable.
export function signedPayload(record) {
    const out = {};
    for (const k of SIGNED_FIELDS) if (record[k] !== undefined) out[k] = record[k];
    return canonical(out);
}

// ---------------------------------------------------------------- sign / verify
// Returns a NEW record with a base64 `sig`; the input is never mutated.
export function signRecord(record, privateKey) {
    if (!record || typeof record !== 'object') throw new Error('signRecord needs a record object');
    const sig = cryptoSign(null, Buffer.from(signedPayload(record), 'utf8'), toPrivateKey(privateKey)).toString('base64');
    return { ...record, [SIG_FIELD]: sig };
}

// True only when the record carries a signature AND it validates against the
// public key. An unsigned record is false here - callers distinguish the two
// cases with isSigned, never by treating "no sig" as "valid".
export function verifyRecord(record, publicKey) {
    if (!record || typeof record !== 'object') return false;
    if (!isSigned(record)) return false;
    let sig;
    try {
        sig = Buffer.from(record[SIG_FIELD], 'base64');
    } catch {
        return false;
    }
    if (sig.length === 0) return false;
    try {
        return cryptoVerify(null, Buffer.from(signedPayload(record), 'utf8'), toPublicKey(publicKey), sig);
    } catch {
        return false; // a bad key or a malformed sig is a failed verification, not a throw
    }
}

// Presence of a signature string. Deliberately separate from verifyRecord so a
// reader never conflates "unsigned" with "verified".
export function isSigned(record) {
    return !!record && typeof record === 'object' && typeof record[SIG_FIELD] === 'string' && record[SIG_FIELD].length > 0;
}

// ---------------------------------------------------------------- whole-ledger
// Rewrite the ledger file, stamping a signature onto every record that has none.
// Already-signed records are left byte-for-byte untouched, so re-running is safe
// and a mixed ledger converges without invalidating existing signatures.
export function signLedger(root, ledger, { privateKey, by } = {}) {
    const file = ledgerFile(root, ledger);
    const text = readFileSync(file, 'utf8');
    const lines = text.split('\n');
    let records = 0;
    let signed = 0;
    let skipped = 0;
    const out = lines.map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        let obj;
        try {
            obj = JSON.parse(trimmed);
        } catch {
            return line; // never rewrite a line we cannot parse
        }
        records++;
        if (isSigned(obj)) {
            skipped++;
            return line;
        }
        const base = obj.by === undefined && by ? { ...obj, by } : obj;
        signed++;
        return JSON.stringify(signRecord(base, privateKey));
    });
    writeFileSync(file, out.join('\n'), 'utf8');
    return { records, signed, skipped };
}

// Verify every record in a ledger. Returns counts and the ids of records whose
// signature is present but does NOT validate. Unsigned records are counted in
// `records` but neither in `signed` nor in `invalid`.
export function verifyLedger(root, ledger, publicKey) {
    const file = ledgerFile(root, ledger);
    const { records } = readLedger(file);
    let signed = 0;
    let valid = 0;
    const invalid = [];
    for (const rec of records) {
        if (!isSigned(rec)) continue;
        signed++;
        if (verifyRecord(rec, publicKey)) valid++;
        else invalid.push(rec.id);
    }
    return { records: records.length, signed, valid, invalid };
}
