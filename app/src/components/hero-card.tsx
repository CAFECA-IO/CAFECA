import { CardBack, CardFront } from "./cafeca-card";
import { ExampleScreen } from "./card-preview";

/** Info: (20270102 - Luphia) 首頁主視覺沿用直式實體卡。卡背只顯示固定範例，按鍵不作用。 */
export function HeroCard() {
  return (
    <div className="flex items-center justify-center">
      <div className="mt-10 -mr-9 w-[36%] max-w-[200px] -rotate-6 sm:-mr-12"><CardFront /></div>
      <div className="relative w-[52%] max-w-[250px]">
        <CardBack><ExampleScreen scene="出示" result={null} /></CardBack>
      </div>
    </div>
  );
}
