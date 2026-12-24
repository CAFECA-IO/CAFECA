# 舊站移交封存紀錄

2026-12-24 封存的本機分支為 `archive/legacy-migration-20261224`，固定版本為 `abfe7dd5a0cef72f35de7bda5dc014fc263fde24`。這個版本也是主線整合前的歷史節點。封存內容只有程式、測試、公開部署參照和文件，沒有線上資料、配對、私鑰或環境檔。

## 如何查閱

在具有該提交的儲存庫執行唯讀查閱。即使其他工作副本沒有這條本機分支，也可使用完整提交編號。

```sh
archive=abfe7dd5a0cef72f35de7bda5dc014fc263fde24
git show "$archive:docs/production-migration.md"
git show "$archive:docs/production-migration-runbook.md"
git show "$archive:docs/identity-migration.md"
git show "$archive:docs/identity-continuity-plan.md"
git ls-tree -r --name-only "$archive" -- app/src/server/migration app/scripts/migration.mts
```

歷史版本包括雙站配對、演練、歷史區塊盤點、限時受領、舊代理與 BORG 金鑰隔離、舊工廠重播及公開地址登入接續的研究。這些步驟只供歷史查閱。既有合約的固定治理地址和不可卸載模組仍限制撤權，封存沒有解除這些限制。測試結果也不能代替原站與接收站的移交驗收。

## 機構登入與實名治理原型

[原始審查](../digital-identity-review.md)使用的開發版曾包含會員接續和兩種驗證模式。下列唯讀指令可在本機查閱當時的限制、授權複查及提名設計。現行版的機構登入限模式 A，資格登錄由新版治理合約建立。

```sh
archive=abfe7dd5a0cef72f35de7bda5dc014fc263fde24
git show "$archive:app/src/server/federation/grants.ts" | sed -n '74,101p;141,209p'
git show "$archive:contracts/src/registry/RotatingAttestationRegistry.sol" | sed -n '67,112p'
```

## 新站界線

- 主線不掛載 `migration-control` 或 `data-next`，沒有配對、接收、切站、跨站備份或舊工廠重播指令。原管理頁及 API 已移出路由。
- 勿直接以主線覆蓋仍在移交狀態的環境。先停止發版，保留原掛載、停寫標記與備份。缺少掛載時，應用無法判別原卷是否另有尚未結案的狀態。
- [儲存保護](../../app/src/server/data-root.ts)檢出 `CAFECA_MIGRATION_*` 非空值、`data/.migration-fence`、`data/.maintenance`、殘留的非空目錄或不安全路徑會拒絕寫入。在鎖定中啟動的程序須重新啟動並通過檢查。禁止以刪除標記或清空資料卷作為解除方式。
- [同站換鑰](../identity-services.md)維持原站來源、原帳戶與同一條鏈，只處理離線副本。若未來要承接舊站，須另行審查資料、權限、復原方案及切換授權。
