# Borg 測試網的 CAFECA 同步入口

這裡保存既有 Caloud App `borg-testnet` 的設定轉換工具。CAFECA 自身的部署不會修改共用服務。已套用過的環境無需再執行。

## 首次套用

限測試網管理者在已核對的 c054 四席網路使用。先備份現有 Compose，確保原有 `chain3` 資料完整，確認可安排短暫出塊中斷。不要匯出環境變數或節點金鑰。

```sh
node deploy/borg-testnet/prepare.mjs < before.yml > after.yml
docker compose --env-file /dev/null -f after.yml config --quiet
```

比對展開後的服務，只有 `node` 和 `rpc-filter` 的啟動命令及卷應有變更。在既有 App 僅更新 Compose，保留環境變數、網域、啟動服務和所有既有卷。

- 既有節點先檢查資料庫及金鑰檔存在，只將 `genesis.json` 複製到 `join-public`。過濾器只能讀此卷。
- `GET /.well-known/borgchain-genesis.json` 提供公開創世檔。比對節點日誌的 SHA-256、創世區塊、Peer ID 及部署前已確認高度的雜湊，確認高度繼續前進。
- `GET /p2p/28222` 只接受經指定 CAFECA 站點確認的升級連線。每環境同時限一條，目的地固定為 `node:4720`。匿名請求應回 403，原有 RPC 方法過濾維持不變。
- 更換 CAFECA 網域時，先核實該網域仍由 CAFECA 管理，移除不再使用的來源，再更新 `peer.py` 和線上 `rpc-filter`。回滾時在相同 App 套回原 Compose，保留原資料卷，並同步處理依賴此入口的跟隨節點。
