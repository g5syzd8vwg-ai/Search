import { generateKeyPairSync } from "node:crypto";

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pub = publicKey.export({ format: "jwk" });
const pubBytes = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, "base64url"), Buffer.from(pub.y, "base64url")]);
const privateBytes = Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url");

console.log("VAPID_PUBLIC_KEY=" + pubBytes.toString("base64url"));
console.log("VAPID_PRIVATE_KEY=" + privateBytes.toString("base64url"));
console.log("VAPID_SUBJECT=mailto:your-contact-email@example.com");
console.log("\nKeep VAPID_PRIVATE_KEY secret. Do not commit these values.");
