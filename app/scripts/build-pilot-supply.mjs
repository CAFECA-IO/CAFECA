// Info: (20261227 - Luphia) 供應工具只從容器終端執行。獨立打包以免在執行映像安裝原始碼或 TypeScript 工具。
if (process.env.CAFECA_STANDALONE === "1") {
  const { build } = await import("esbuild");
  await build({
    entryPoints: ["scripts/pilot-supply.mts"], outfile: ".next/standalone/scripts/pilot-supply.cjs",
    platform: "node", target: "node24", conditions: ["react-server"], format: "cjs",
    bundle: true, external: ["pkcs11js"], legalComments: "none",
  });
}
