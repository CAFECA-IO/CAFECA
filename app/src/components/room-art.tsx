/**
 * Info: (20261208 - Luphia)
 * 聊天室插畫（座頭鯨與海洋；與身分證卡面同一風格）
 * - WhaleLoading：載入聊天記錄時，座頭鯨游動、噴氣孔冒泡、出現「輸入中」泡泡
 * - WhaleHello：沒有訊息時，正面的座頭鯨揮動胸鰭打招呼
 * 動畫在 globals.css（.whale-*），使用者關閉動態效果時顯示靜止畫面。
 */

function Rays() {
  return (
    <g className="whale-ray">
      <polygon points="60,0 88,0 30,260 2,260" fill="#ffffff" fillOpacity="0.04" />
      <polygon points="168,0 188,0 150,260 130,260" fill="#ffffff" fillOpacity="0.035" />
      <polygon points="226,0 242,0 218,260 202,260" fill="#ffffff" fillOpacity="0.03" />
    </g>
  );
}

function Bubble({ cx, cy, r, delay }: { cx: number; cy: number; r: number; delay: number }) {
  return <circle className="whale-bubble" style={{ animationDelay: `${delay}s` }} cx={cx} cy={cy} r={r} fill="none" stroke="#f3e9ff" strokeOpacity=".6" strokeWidth="1.5" />;
}

export function WhaleLoading({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 260 260" className={className} role="img" aria-label="載入聊天記錄中" data-testid="chat-loading">
      <title>載入聊天記錄中</title>
      <Rays />
      <path d="M0 22 Q 22 14 44 22 T 88 22 T 132 22 T 176 22 T 220 22 T 264 22" fill="none" stroke="#3a3063" strokeWidth="2" />
      <Bubble cx={88} cy={128} r={5} delay={0} />
      <Bubble cx={80} cy={126} r={3.5} delay={0.6} />
      <Bubble cx={95} cy={124} r={2.5} delay={1.2} />
      <Bubble cx={84} cy={122} r={4} delay={1.8} />
      <g className="whale-say">
        <path d="M70 56h56a14 14 0 0114 14v6a14 14 0 01-14 14H92l-12 10v-10h-10a14 14 0 01-14-14v-6a14 14 0 0114-14z" fill="#2c2350" stroke="#3a3063" strokeWidth="1.5" />
        {[80, 98, 116].map((x, i) => (
          <circle key={x} className="whale-dot" style={{ animationDelay: `${i * 0.15}s` }} cx={x} cy="73" r="4" fill="#8c82b3" />
        ))}
      </g>
      <g className="whale-swim">
        <g className="whale-tail">
          <polygon points="212,152 236,132 246,136 230,158" fill="#432d6b" />
          <polygon points="212,158 230,158 246,180 236,184" fill="#3b2861" />
        </g>
        <path d="M44 162 C 52 140, 96 128, 140 130 C 172 132, 196 142, 216 154 C 196 168, 150 184, 104 184 C 72 184, 48 178, 44 162 Z" fill="#3e2a65" />
        <polygon points="60,148 104,132 140,131 120,158 78,164" fill="#4b3276" />
        <polygon points="140,131 176,136 160,156 120,158" fill="#432d6b" />
        <polygon points="104,132 140,131 120,158" fill="#ef5da8" fillOpacity=".18" />
        <polygon points="176,136 206,148 182,158 160,156" fill="#ef5da8" fillOpacity=".12" />
        <path d="M48 166 C 70 176, 110 180, 150 172 C 132 182, 100 186, 76 182 C 62 180, 52 174, 48 166 Z" fill="#8e74b3" />
        <path d="M60 171 L 120 176 M64 175 L 116 180" stroke="#6b56a0" strokeWidth="1.2" strokeLinecap="round" />
        <polygon points="164,136 172,126 180,138" fill="#36255a" />
        <path d="M92 172 C 108 188, 124 204, 146 216 C 138 200, 122 184, 106 170 Z" fill="#36255a" />
        <path d="M146 216 C 138 200, 122 184, 106 170 L 112 172 C 126 186, 140 200, 146 216 Z" fill="#8e74b3" fillOpacity=".6" />
        <circle cx="64" cy="160" r="2.6" fill="#f3e9ff" />
        <path d="M46 164 C 56 168, 66 168, 76 166" stroke="#2b1d4a" strokeWidth="1.5" fill="none" strokeLinecap="round" />
        <circle cx="84" cy="138" r="1.6" fill="#2b1d4a" />
      </g>
    </svg>
  );
}

function Fish({ x, y, scale = 1, color }: { x: number; y: number; scale?: number; color: string }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path d="M0 0 C 6 -5, 14 -5, 18 0 C 14 5, 6 5, 0 0 Z" fill={color} />
      <polygon points="18,0 24,-4 24,4" fill={color} />
    </g>
  );
}

export function WhaleHello({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 260 260" className={className} role="img" aria-label="還沒有訊息" data-testid="chat-empty">
      <title>還沒有訊息</title>
      <Rays />
      <g className="whale-fish">
        <Fish x={270} y={36} color="#f69a5a" />
        <Fish x={312} y={54} scale={0.75} color="#b367c6" />
      </g>
      <Bubble cx={118} cy={84} r={4} delay={0} />
      <Bubble cx={138} cy={82} r={3} delay={1} />
      <Bubble cx={128} cy={80} r={2.2} delay={2} />
      <path d="M214 34l3 7 7 3-7 3-3 7-3-7-7-3 7-3z" fill="#f69a5a" />
      <g className="whale-bob">
        <polygon points="112,100 84,76 100,76 130,94" fill="#3b2861" />
        <polygon points="148,100 176,76 160,76 130,94" fill="#432d6b" />
        <path d="M66 162 C 50 178, 36 198, 24 216 C 42 208, 60 190, 74 174 Z" fill="#36255a" />
        <path d="M24 216 C 42 208, 60 190, 74 174 L 70 172 C 56 188, 40 204, 24 216 Z" fill="#8e74b3" fillOpacity=".7" />
        <circle cx="44" cy="196" r="2" fill="#8e74b3" />
        <circle cx="54" cy="185" r="2" fill="#8e74b3" />
        <path d="M62 152 C 62 110, 94 92, 130 92 C 166 92, 198 110, 198 152 C 198 192, 168 214, 130 214 C 92 214, 62 192, 62 152 Z" fill="#3e2a65" />
        <polygon points="80,124 112,100 130,98 120,132" fill="#4b3276" />
        <polygon points="130,98 150,100 180,124 140,132" fill="#432d6b" />
        <polygon points="112,100 130,98 120,132" fill="#ef5da8" fillOpacity=".18" />
        <polygon points="150,100 180,124 160,118" fill="#ef5da8" fillOpacity=".14" />
        {[
          [112, 110, 3],
          [130, 104, 3],
          [148, 110, 3],
          [122, 120, 2.4],
          [140, 120, 2.4],
        ].map(([cx, cy, r]) => (
          <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} fill="#51377e" />
        ))}
        <path d="M74 172 C 92 194, 168 194, 186 172 C 180 200, 160 214, 130 214 C 100 214, 80 200, 74 172 Z" fill="#8e74b3" />
        <path d="M104 190 L 108 210 M118 192 L 120 213 M130 193 L 130 214 M142 192 L 140 213 M156 190 L 152 210" stroke="#6b56a0" strokeWidth="1.3" strokeLinecap="round" />
        <path d="M80 166 C 102 184, 158 184, 180 166" stroke="#2b1d4a" strokeWidth="2" fill="none" strokeLinecap="round" />
        {[92, 168].map((x) => (
          <g key={x} className="whale-blink">
            <circle cx={x} cy="144" r="6" fill="#f3e9ff" />
            <circle cx={x === 92 ? 93 : 167} cy="145" r="3" fill="#2b1d4a" />
          </g>
        ))}
        <ellipse cx="84" cy="160" rx="6" ry="3.5" fill="#ef5da8" fillOpacity=".45" />
        <ellipse cx="176" cy="160" rx="6" ry="3.5" fill="#ef5da8" fillOpacity=".45" />
        <g className="whale-fin">
          <path d="M194 166 C 210 148, 224 128, 242 108 C 238 130, 222 152, 202 176 Z" fill="#36255a" />
          <path d="M242 108 C 238 130, 222 152, 202 176 L 198 172 C 216 150, 232 130, 242 108 Z" fill="#8e74b3" fillOpacity=".7" />
          <circle cx="226" cy="132" r="2" fill="#8e74b3" />
          <circle cx="216" cy="145" r="2" fill="#8e74b3" />
        </g>
      </g>
      <path d="M0 246 Q 40 236 80 244 T 160 242 T 260 244 V260 H0 Z" fill="#221a3d" />
      <path className="whale-weed" d="M22 248 C 16 232, 28 222, 22 206 C 30 220, 20 232, 28 248 Z" fill="#3a3063" />
      <path className="whale-weed" style={{ animationDelay: "-1.2s" }} d="M236 246 C 230 228, 242 218, 236 200 C 246 216, 234 228, 242 246 Z" fill="#3a3063" />
      <path className="whale-weed" style={{ animationDelay: "-1.2s" }} d="M34 248 C 30 236, 38 230, 34 220 C 40 230, 34 238, 40 248 Z" fill="#4b3276" />
    </svg>
  );
}
