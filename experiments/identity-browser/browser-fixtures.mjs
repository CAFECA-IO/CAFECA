import { once } from "node:events";
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer } from "node:net";

const opaque = () => randomBytes(32).toString("base64url");

export function credential() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const key = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const coordinate = (v) => "0x" + Buffer.from(v, "base64url").toString("hex");
  return { key, pub: { qx: coordinate(jwk.x), qy: coordinate(jwk.y), credentialId: opaque() } };
}

export async function install(browser, key, issuer, callback, viewport) {
  const ctx = await browser.newContext({ viewport, locale: "zh-TW", serviceWorkers: "block" });
  await ctx.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.origin === issuer) return route.continue();
    if (u.origin === "https://shop.example" && u.pathname === "/return") {
      callback(u, route.request().headers().referer);
      return route.fulfill({ body: "test callback", contentType: "text/html" });
    }
    return route.abort();
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  if (key) await cdp.send("WebAuthn.addCredential", { authenticatorId, credential: {
    credentialId: Buffer.from(key.pub.credentialId, "base64url").toString("base64"), rpId: new URL(issuer).hostname,
    isResidentCredential: true, privateKey: key.key, signCount: 0, userHandle: randomBytes(16).toString("base64"),
  } });
  return page;
}

export async function localPort() {
  const temp = createServer();
  temp.listen(0, "127.0.0.1");
  await once(temp, "listening");
  const { port } = temp.address();
  await new Promise((done) => temp.close(done));
  return String(port);
}

export async function runServer(root, env, run) {
  const server = spawn(process.execPath, ["server.js"], {
    cwd: root, env: { PATH: process.env.PATH, NODE_ENV: "production", ...env }, stdio: ["ignore", "pipe", "ignore"],
  });
  try {
    await new Promise((res, rej) => {
      const timeout = setTimeout(() => rej(Error("START_TIMEOUT")), 15000);
      server.stdout.on("data", (c) => { if (String(c).includes("Ready")) { clearTimeout(timeout); res(); } });
      server.on("exit", () => { clearTimeout(timeout); rej(Error("START_FAILED")); });
      server.on("error", rej);
    });
    await run();
  } finally {
    if (server.exitCode === null && server.pid) {
      const stop = once(server, "exit");
      server.kill();
      await stop;
    }
  }
}
