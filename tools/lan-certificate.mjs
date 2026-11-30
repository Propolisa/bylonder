// A local certificate authority for this machine's dev servers on the home network, kept in .tools/dev-gallery/
// (git-ignored): a phone or another computer installs its ca.crt once, and every HTTPS page served with the server
// certificate it signs for this machine's LAN address is trusted (npm run dev:https, the dev gallery).
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { TOOLS } from "../tests/e2e/tools.mjs";

const forge = createRequire(import.meta.url)("node-forge");
const AUTHORITY = "Bylonder dev gallery CA";
export const certificateDir = join(TOOLS.root, "dev-gallery");

/** This machine's address on the home network, else localhost. */
export const lan = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal && /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))?.address ?? "localhost";

/** A file of the certificate directory, made by `make` when missing. */
export function kept(name, make) {
  mkdirSync(certificateDir, { recursive: true });
  if (!existsSync(join(certificateDir, name))) writeFileSync(join(certificateDir, name), make());
  return readFileSync(join(certificateDir, name), "utf8");
}

// A certificate signed by `issuer` (itself when none: the authority's own).
function certificate(subject, keys, issuer, extensions, years) {
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = randomBytes(8).toString("hex");
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + years * 365 * 86400000);
  cert.setSubject([{ name: "commonName", value: subject }]);
  cert.setIssuer([{ name: "commonName", value: issuer?.subject ?? subject }]);
  cert.setExtensions(extensions);
  cert.sign(issuer?.key ?? keys.privateKey, forge.md.sha256.create());
  return cert;
}

/** The authority ({ key, cert } in PEM), made once; its ca.crt is what a device installs. */
export function authority() {
  const made = JSON.parse(kept("ca.json", () => {
    const keys = forge.pki.rsa.generateKeyPair(2048);
    const cert = certificate(AUTHORITY, keys, null, [{ name: "basicConstraints", cA: true }, { name: "keyUsage", keyCertSign: true, cRLSign: true }], 10);
    return JSON.stringify({ key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(cert) });
  }));
  kept("ca.crt", () => made.cert);
  return made;
}

/** The server's certificate ({ key, cert } in PEM, the chain included) for this machine's address, made again when it changes. */
export function lanCertificate() {
  const ca = authority();
  return JSON.parse(kept(`server-${lan}.json`, () => {
    const keys = forge.pki.rsa.generateKeyPair(2048);
    const cert = certificate(lan, keys, { subject: AUTHORITY, key: forge.pki.privateKeyFromPem(ca.key) },
      [{ name: "subjectAltName", altNames: [{ type: 7, ip: lan }, { type: 2, value: "localhost" }] }, { name: "extKeyUsage", serverAuth: true }], 2);
    return JSON.stringify({ key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(cert) + ca.cert });
  }));
}
