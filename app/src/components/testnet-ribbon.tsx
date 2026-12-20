/** Info: (20261210 - Luphia) 測試網緞帶：後台「網站設定」開啟時顯示在所有畫面左上角；不攔截點擊 */
export function TestnetRibbon() {
  return (
    <div className="pointer-events-none fixed left-0 top-0 z-[90] size-24 overflow-hidden" role="note" aria-label="測試網" data-testid="testnet-ribbon">
      <div className="absolute left-[-34px] top-[18px] w-[136px] -rotate-45 bg-warn py-1 text-center text-[11px] font-semibold tracking-wider text-white shadow-md">
        測試網
      </div>
    </div>
  );
}
