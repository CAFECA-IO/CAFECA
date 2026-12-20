/**
 * Info: (20261209 - Luphia)
 * 來電鈴聲「迴聲」（鯨歌概念）：先下沉再揚起的「嗚—喔」，接著三顆氣泡聲，加上海底回音。
 * 以 Web Audio 即時合成，不需要音檔；手機喇叭聽不到太低的音，主音落在約 230–415 Hz，另加一個柔和的高八度泛音。
 * 每次呼叫播放約 1.6 秒（回音尾巴再長一些），來電時每 2.5 秒呼叫一次。
 */

/** Info: (20261209 - Luphia) 低通＋回音（延遲 0.21 秒、回授 0.38）：讓聲音像在水中 */
function underwater(ctx: AudioContext): AudioNode {
  const out = ctx.createGain();
  out.gain.value = 0.9;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 2400;
  lp.Q.value = 0.5;
  const delay = ctx.createDelay(1);
  delay.delayTime.value = 0.21;
  const feedback = ctx.createGain();
  feedback.gain.value = 0.38;
  const wet = ctx.createGain();
  wet.gain.value = 0.45;
  out.connect(lp);
  lp.connect(ctx.destination);
  lp.connect(delay);
  delay.connect(feedback);
  feedback.connect(delay);
  delay.connect(wet);
  wet.connect(ctx.destination);
  return out;
}

/** Info: (20261209 - Luphia) 一段滑音：依序滑過 points（Hz），帶輕微顫音與高八度泛音 */
function glide(ctx: AudioContext, dest: AudioNode, t: number, dur: number, points: number[], peak: number) {
  const osc = ctx.createOscillator();
  const overtone = ctx.createOscillator();
  const vibrato = ctx.createOscillator();
  const vibratoDepth = ctx.createGain();
  const gain = ctx.createGain();
  const overtoneGain = ctx.createGain();
  vibrato.frequency.value = 5.5;
  vibratoDepth.gain.value = 4;
  vibrato.connect(vibratoDepth);
  vibratoDepth.connect(osc.frequency);
  osc.frequency.setValueAtTime(points[0], t);
  overtone.frequency.setValueAtTime(points[0] * 2, t);
  const step = dur / (points.length - 1);
  points.slice(1).forEach((f, i) => {
    osc.frequency.exponentialRampToValueAtTime(f, t + step * (i + 1));
    overtone.frequency.exponentialRampToValueAtTime(f * 2, t + step * (i + 1));
  });
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(peak, t + Math.min(0.12, dur * 0.3));
  gain.gain.setValueAtTime(peak, t + dur * 0.7);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  overtoneGain.gain.value = 0.18;
  osc.connect(gain);
  overtone.connect(overtoneGain);
  overtoneGain.connect(gain);
  gain.connect(dest);
  for (const o of [osc, overtone, vibrato]) {
    o.start(t);
    o.stop(t + dur + 0.05);
  }
}

/** Info: (20261209 - Luphia) 一顆氣泡：短促上揚的高音 */
function bubble(ctx: AudioContext, dest: AudioNode, t: number) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.frequency.setValueAtTime(900, t);
  o.frequency.exponentialRampToValueAtTime(1700, t + 0.06);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.08, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
  o.connect(g);
  g.connect(dest);
  o.start(t);
  o.stop(t + 0.08);
}

/** Info: (20261209 - Luphia) 播放一次鈴聲 */
export function playWhaleRing(ctx: AudioContext) {
  const dest = underwater(ctx);
  const t = ctx.currentTime + 0.05;
  glide(ctx, dest, t, 1.1, [415, 233, 349], 0.24);
  bubble(ctx, dest, t + 1.2);
  bubble(ctx, dest, t + 1.32);
  bubble(ctx, dest, t + 1.48);
}
