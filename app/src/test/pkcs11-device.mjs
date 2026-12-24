// Info: (20261224 - Luphia) 僅供測試物件查詢與產生時機。沒有密鑰、簽署功能或連線驅動。
export const device = {
  slots: 1, publicKeys: 0, privateKeys: 0, secrets: 0, fault: false, searches: 0, finished: 0, generated: 0,
  flag: Buffer.of(0), params: Buffer.from("06052b8104000a", "hex"),
};

export class PKCS11 {
  load(path) {
    if (path !== "synthetic-only") throw new Error("unexpected device");
  }
  C_Initialize() { this.remaining = 0; }
  C_GetSlotList() { return Array.from({ length: device.slots }, (_, i) => Buffer.of(i)); }
  C_GetTokenInfo() { return { label: "test-token" }; }
  C_OpenSession() { return Buffer.of(9); }
  C_Login() { this.ready = true; }
  C_FindObjectsInit(session, template) {
    if (!this.ready || !session) throw new Error("not ready");
    device.searches++;
    this.remaining = ({ 2: device.publicKeys, 3: device.privateKeys, 4: device.secrets })[template[0].value];
  }
  C_FindObjects() {
    if (device.fault) throw new Error("DEVICE_ERROR");
    if (this.remaining < 1) return null;
    return Buffer.of(this.remaining--);
  }
  C_FindObjectsFinal() { device.finished++; }
  C_GetAttributeValue(session, handle, template) {
    if (!session || !handle) throw new Error("missing handle");
    return [{ value: template[0].type === 0x180 ? device.params : device.flag }];
  }
  C_GenerateKeyPair() {
    device.generated++;
    device.publicKeys = device.privateKeys = 1;
  }
  C_GenerateKey() {
    device.generated++;
    device.secrets = 1;
  }
}
