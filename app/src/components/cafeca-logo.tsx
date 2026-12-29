// Info: (20261229 - Luphia) 與身分證、離線工具、網站圖示共用同一個六角形標誌。實體指紋按鍵另外繪製。
export const cafecaPurple = "#77338a";

function SymbolShape() {
  return <>
    <path d="M30 8 16 0 2 8v16l14 8 14-8-6-3.4-8 4.6-8-4.6v-9.2l8-4.6 8 4.6z" />
    <circle cx="16" cy="16" r="4" />
  </>;
}

export function CafecaMark({ className, title, fill = "currentColor" }: { className?: string; title?: string; fill?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill={fill} role={title ? "img" : undefined} aria-hidden={title ? undefined : true}>
      {title && <title>{title}</title>}
      <SymbolShape />
    </svg>
  );
}

export function CafecaTile({ className }: { className?: string }) {
  return <CafecaMark className={className} fill={`var(--cafeca-logo, ${cafecaPurple})`} />;
}

// Info: (20261229 - Luphia) 字形與字距固定，離線、內嵌或匯出時不需安裝字型。同一畫面可重複使用，沒有共用的 SVG id。
const letterC = "M20.8 7.5 16.1 8.4C15.6 5.6 13.8 3.8 10.9 3.8 7.1 3.8 4.9 6.7 4.9 11.5S7.1 19.2 10.9 19.2C13.9 19.2 15.6 17.4 16.2 14.8L20.9 15.5C20 20.4 16.3 23.4 10.8 23.4 4.2 23.4 0 18.8 0 11.5S4.3-.4 10.8-.4C16.3-.4 20.1 2.7 20.8 7.5Z";
const letterA = "M0 23 8.1 0h5.6L22 23h-5.1l-1.7-5.2H6.5L4.8 23ZM7.8 13.9h6.1l-3-9.3Z";

export function CafecaWordmark() {
  return (
    <svg className="cafeca-wordmark" viewBox="0 0 208 56" role="img" aria-label="CAFECA">
      <g className="cafeca-symbol" fill={cafecaPurple} transform="translate(-3.5 0) scale(1.75)"><SymbolShape /></g>
      <g className="cafeca-letters" fill="#241f2c" fillRule="evenodd" transform="translate(71 16.5)">
        <path d={letterC} />
        <path d={letterA} transform="translate(24 0)" />
        <path d="M51 23V0h15.1v4h-10.3v5.9h9.6v4h-9.6V23Z" />
        <path d="M71 0h15.6v4H75.8v5.4H86v3.9H75.8V19h10.9v4H71Z" />
        <path d={letterC} transform="translate(92 0)" />
        <path d={letterA} transform="translate(115 0)" />
      </g>
    </svg>
  );
}
