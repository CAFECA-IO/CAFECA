// Info: (20261227 - Luphia) 供應工具只從容器終端執行。獨立打包以免在執行映像安裝原始碼或 TypeScript 工具。
if (process.env.CAFECA_STANDALONE === "1") {
  const { build } = await import("esbuild");
  // Info: (20261228 - Luphia) 部署與證據工具在相同的已核准映像執行，獨立容器不掛載網站金鑰。
  await build({
    entryPoints: ["scripts/pilot-supply.mts", "scripts/deploy-worker.mts", "scripts/deployment-wallet.mts", "scripts/web-deployment.mts", "scripts/activation-evidence.mts"],
    outdir: ".next/standalone/scripts", outExtension: { ".js": ".cjs" },
    platform: "node", target: "node24", conditions: ["react-server"], format: "cjs",
    bundle: true, external: ["pkcs11js"], legalComments: "none",
  });
}
