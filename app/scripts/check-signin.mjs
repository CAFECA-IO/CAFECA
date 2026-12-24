// Info: (20261224 - Luphia) 部署後檢查與主機健康檢查共用同一判斷。錯誤時只回報結束碼，避免將探索文件寫入日誌。
const [origin, mode = ""] = process.argv.slice(2);
try {
  let body = "";
  for await (const chunk of process.stdin) {
    body += chunk;
    if (body.length > 32768) throw new Error();
  }
  const c = JSON.parse(body);
  if (mode === "demo") {
    if (!/^http:\/\/localhost:\d+$/.test(origin) || c.issuer !== origin || c.protocol !== "cafeca-signin" ||
        !c.chain?.rpc || !c.contracts?.keyring) throw new Error();
  } else {
    if (c.protocol !== "cafeca-private" || c.chain || c.contracts || c.channel || !Array.isArray(c.versions)) throw new Error();
    if (mode === "private") {
      if (!origin || c.enabled !== true || c.issuer !== origin || c.versions.length !== 1 || c.versions[0] !== 2 ||
          c.jwks_uri !== origin + "/api/federation/jwks" || c.authorization_endpoint !== origin + "/authorize" ||
          c.cafeca_modes_supported?.join(",") !== "A" || c.require_pushed_authorization_requests !== true) throw new Error();
    } else if (mode || c.enabled !== false || c.versions.length) throw new Error();
  }
} catch {
  process.exitCode = 1;
}
