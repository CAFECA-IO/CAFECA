# 身分延續與換鑰

舊工廠重播、歷史身分回填和跨站移交計畫已[獨立封存](archive/legacy-migration.md)。程式註解中引用的章節及階段對應封存版全文，可以唯讀查閱。

```sh
git show abfe7dd5a0cef72f35de7bda5dc014fc263fde24:docs/identity-continuity-plan.md
```

新站採用固定來源、既有帳戶和裝置憑證。平常只輪替系統金鑰，保留原身分、機構代號及歷史實名資格。詳細條件見[私密登入與實名治理](identity-services.md)、[使用者撤權、掛失及復原](identity-implementation.md)。鏈重置需另做[資料及權限檢查](chain-reset.md)。
