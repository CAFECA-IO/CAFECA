// Info: (20261222 - Luphia) 只供合成資料的可行性試驗。公開輸入由驗證方依信任設定及最新完整快照重建。
fn main(
    root: pub [u8; 32],
    issuer_x: pub [u8; 32],
    issuer_y: pub [u8; 32],
    scope_hash: pub [u8; 32],
    rp_id_hash: pub [u8; 32],
    client_hash: pub [u8; 32],
    account: [u8; 20],
    qx: [u8; 32],
    qy: [u8; 32],
    binding: [u8; 64],
    authenticator_data: [u8; 37],
    signature: [u8; 64],
    path: [[u8; 32]; 3],
    right: [bool; 3],
) {
    // Info: (20261222 - Luphia) 發行者只證明既有代號歸屬，不能代簽當次的裝置挑戰。
    let mut link = [0u8; 53];
    link[0] = 2;
    for i in 0..32 { link[i + 1] = scope_hash[i]; }
    for i in 0..20 { link[i + 33] = account[i]; }
    assert(std::ecdsa_secp256r1::verify_signature(issuer_x, issuer_y, binding, hashlib::digest(link)));

    // Info: (20261222 - Luphia) 固定長度的 WebAuthn 簡化設定，驗證 UP、UV，拒絕 AT、ED 與不一致的備份旗標。
    for i in 0..32 { assert(authenticator_data[i] == rp_id_hash[i]); }
    let flags = authenticator_data[32];
    assert((flags & 0xe7) == 5);
    assert(((flags & 16) == 0) | ((flags & 8) == 8));
    let mut message = [0u8; 69];
    for i in 0..37 { message[i] = authenticator_data[i]; }
    for i in 0..32 { message[i + 37] = client_hash[i]; }
    assert(std::ecdsa_secp256r1::verify_signature(qx, qy, signature, hashlib::digest(message)));

    // Info: (20261222 - Luphia) 同一組帳戶與裝置金鑰必須存在於驗證方重建的共同資格清單。
    let mut leaf = [0u8; 117];
    for i in 0..20 { leaf[i + 1] = account[i]; }
    for i in 0..32 {
        leaf[i + 21] = qx[i];
        leaf[i + 53] = qy[i];
        leaf[i + 85] = rp_id_hash[i];
    }
    let mut node = hashlib::digest(leaf);
    for level in 0..3 {
        let sibling = path[level];
        let mut pair = [0u8; 65];
        pair[0] = 1;
        for i in 0..32 {
            pair[i + 1] = if right[level] { sibling[i] } else { node[i] };
            pair[i + 33] = if right[level] { node[i] } else { sibling[i] };
        }
        node = hashlib::digest(pair);
    }
    assert(node == root);
}
