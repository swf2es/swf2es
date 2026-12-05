// A certificate's DER shape for the browser's SecureSocket host, which has no OpenSSL. Apart
// from der.ts, which node's hosts load too: the size bound comes from the player's main entry,
// which a page's import map already names and a page has loaded anyway.
import { MAX_CERTIFICATE_BYTES } from "@swf2es/player";
import { content, type Field, fields, MAX_NAME_ATTRIBUTES, oid, sequence } from "./der.js";

/** A name's attributes, walked as readCertificate walks them, their text left undecoded. */
function checkName(field: Field | undefined): void {
  let count = 0;
  for (const set of sequence(field)) {
    const entries = fields(content(set, 49));
    count += entries.length;
    if (count > MAX_NAME_ATTRIBUTES) {
      throw new Error("Too many certificate name attributes");
    }

    for (let i = 0; i < entries.length; i++) {
      const entry = sequence(entries[i]);
      oid(entry[0]);
      if (!entry[1]) {
        throw new Error("Missing certificate name value");
      }
    }
  }
}

/** UTCTime or GeneralizedTime, the two a validity's dates may be. */
function isTime(field: Field): boolean {
  return field.tag === 23 || field.tag === 24;
}

/**
 * Whether `bytes` is one DER certificate in shape: the fields readCertificate reads, where it
 * reads them. Without OpenSSL, the signature and the dates' text go unchecked, so it accepts
 * some that node's validCertificate refuses; a host that never applies the certificate needs
 * no more than the shape.
 */
export function isCertificateDer(bytes: Uint8Array): boolean {
  if (bytes.length === 0 || bytes.length > MAX_CERTIFICATE_BYTES) {
    return false;
  }

  try {
    const top = fields(bytes);
    if (top.length !== 1) {
      return false;
    }

    const certificate = sequence(top[0]);
    if (certificate.length !== 3) {
      return false;
    }

    oid(sequence(certificate[1])[0]);
    content(certificate[2], 3);
    const tbs = sequence(certificate[0]);
    let at = 0;
    if (tbs[0]?.tag === 160) {
      const version = content(fields(tbs[at++].bytes)[0], 2);
      if (version.length !== 1 || version[0] > 2) {
        return false;
      }
    }

    content(tbs[at++], 2);
    oid(sequence(tbs[at++])[0]);
    checkName(tbs[at++]);
    const validity = sequence(tbs[at++]);
    if (validity.length !== 2 || !isTime(validity[0]) || !isTime(validity[1])) {
      return false;
    }

    checkName(tbs[at++]);
    const publicKey = sequence(tbs[at++]);
    oid(sequence(publicKey[0])[0]);
    content(publicKey[1], 3);

    return true;
  } catch {
    return false;
  }
}
