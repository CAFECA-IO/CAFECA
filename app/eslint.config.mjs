import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // 身分與區塊鏈脫鉤（計畫 I-1、驗收「依賴檢查」）：登入、session、身分模組不得直接讀寫區塊鏈。
  // 需要鏈上資料時只能經由 server/passkey-auth/key-sync.ts 在背景同步到鏈下金鑰目錄。
  {
    files: ["src/app/api/auth/**", "src/server/session.ts", "src/server/login.ts", "src/server/passkey-auth/**"],
    ignores: ["src/server/passkey-auth/key-sync.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/server/chain", "**/server/chain", "./chain", "../chain", "@/server/anchor/**", "../anchor/**"],
              message: "身分模組不得依賴區塊鏈：請改用 server/passkey-auth 的鏈下金鑰目錄",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // postinstall 複製的第三方 WASM 載入器。
    "public/mediapipe/**",
  ]),
]);

export default eslintConfig;
