/** Info: (20261229 - Luphia) 左上角保留測試網提醒，縮至頁首留白內以免遮住標誌及導覽按鈕。 */
export function TestnetRibbon() {
  return (
    <div className="pointer-events-none fixed left-0 top-0 z-[90] rounded-br-md bg-[#9a5100] px-2 text-[11px] font-semibold leading-4 tracking-wider text-white shadow-sm" role="note" aria-label="測試網" data-testid="testnet-ribbon">
      測試網
    </div>
  );
}
