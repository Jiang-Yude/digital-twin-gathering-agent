/* ── Font Size Controls ── */
const FONT_DEFAULT = 17;
const FONT_STEP    = 1;
const FONT_MIN     = 14;
const FONT_MAX     = 24;
let currentFontSize = FONT_DEFAULT;

function applyFont() {
  const scale = currentFontSize / FONT_DEFAULT;
  const isLivePage = Boolean(document.body && document.body.classList.contains('live-page'));
  if (isLivePage) {
    document.documentElement.style.setProperty('--live-font-scale', String(scale));
    document.querySelectorAll('.page').forEach(el => {
      el.style.zoom = '';
    });
  } else {
    document.querySelectorAll('.page').forEach(el => {
      el.style.zoom = scale;
    });
  }
  const resetBtn = document.getElementById('font-reset');
  if (resetBtn) resetBtn.classList.toggle('active', currentFontSize === FONT_DEFAULT);
}

function stepFont(dir) {
  currentFontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, currentFontSize + dir * FONT_STEP));
  applyFont();
}

function resetFont() {
  currentFontSize = FONT_DEFAULT;
  applyFont();
}

/* ── Top Stars Background ── */
function drawTopStars() {
  const topBg = document.querySelector('.stars-top-bg');
  if (!topBg) return;
  
  for (let i = 0; i < 40; i++) {
    const s = document.createElement('div');
    s.className = 'top-star';
    const size = Math.random() > 0.7 ? 3 : (Math.random() > 0.4 ? 2 : 1.5);
    s.style.width = size + 'px';
    s.style.height = size + 'px';
    s.style.top = (Math.random() * 100) + '%';
    s.style.left = (Math.random() * 100) + '%';
    const duration = 1.5 + Math.random() * 2.5;
    const delay = Math.random() * 5;
    s.style.animation = `twinkle ${duration}s ease-in-out infinite`;
    s.style.animationDelay = delay + 's';
    topBg.appendChild(s);
  }
}

/* ── Fixed Stars (All Pages) ── */
function drawFixedStars() {
  // Top fixed stars
  const topFixed = document.querySelector('.stars-fixed-top');
  if (topFixed) {
    for (let i = 0; i < 30; i++) {
      const s = document.createElement('div');
      s.className = 'fixed-star';
      const size = Math.random() > 0.7 ? 3 : (Math.random() > 0.4 ? 2 : 1.5);
      s.style.width = size + 'px';
      s.style.height = size + 'px';
      s.style.top = (Math.random() * 100) + '%';
      s.style.left = (Math.random() * 100) + '%';
      const duration = 1.5 + Math.random() * 2.5;
      const delay = Math.random() * 5;
      s.style.animation = `twinkle ${duration}s ease-in-out infinite`;
      s.style.animationDelay = delay + 's';
      topFixed.appendChild(s);
    }
  }
  
  // Bottom fixed stars
  const bottomFixed = document.querySelector('.stars-fixed-bottom');
  if (bottomFixed) {
    for (let i = 0; i < 20; i++) {
      const s = document.createElement('div');
      s.className = 'fixed-star';
      const size = Math.random() > 0.7 ? 3 : (Math.random() > 0.4 ? 2 : 1.5);
      s.style.width = size + 'px';
      s.style.height = size + 'px';
      s.style.top = (Math.random() * 100) + '%';
      s.style.left = (Math.random() * 100) + '%';
      const duration = 1.5 + Math.random() * 2.5;
      const delay = Math.random() * 5;
      s.style.animation = `twinkle ${duration}s ease-in-out infinite`;
      s.style.animationDelay = delay + 's';
      bottomFixed.appendChild(s);
    }
  }
}

/* ── Village Scene (Pixel Art) ── */
function drawScene() {
  const scene = document.getElementById('village-scene');
  if (!scene) return;

  // 底部星星（保留）
  for (let i = 0; i < 15; i++) {
    const s = document.createElement('div');
    s.className = 'v-star';
    s.style.top    = (Math.random() * 55) + '%';
    s.style.left   = (Math.random() * 100) + '%';
    const duration = 1.5 + Math.random() * 2.5;
    const delay = Math.random() * 5;
    s.style.animation = `twinkle ${duration}s ease-in-out infinite`;
    s.style.animationDelay = delay + 's';
    scene.appendChild(s);
  }

  // 像素風小木屋（左 3 右 2，造型多樣）
  const housePositions = [
    // 左邊 3 棟
    { left: 5, height: 1.0, roof: '#8B5A00', wall: '#D4A574', floors: 1, windows: 1 },
    { left: 18, height: 1.3, roof: '#A0691D', wall: '#E6B87D', floors: 2, windows: 2 },
    { left: 32, height: 0.9, roof: '#8B5A00', wall: '#D4A574', floors: 1, windows: 1 },
    // 右邊 2 棟
    { left: 70, height: 1.1, roof: '#A0691D', wall: '#E6B87D', floors: 2, windows: 2 },
    { left: 85, height: 0.95, roof: '#8B5A00', wall: '#D4A574', floors: 1, windows: 1 }
  ];
  
  housePositions.forEach((house) => {
    const h = document.createElement('div');
    h.style.cssText = `position:absolute; bottom:28px; left:${house.left}%;`;
    
    const roofW = 16 * house.height;
    const roofH = 12 * house.height;
    const wallW = 32 * house.height;
    const wallH = 18 * house.height;
    const floorH = wallH / house.floors;
    
    let houseHTML = `
      <!-- 屋頂（修正） -->
      <div style="width:0;height:0;border-left:${roofW}px solid transparent;border-right:${roofW}px solid transparent;border-bottom:${roofH}px solid ${house.roof};position:relative;left:50%;transform:translateX(-50%);margin-bottom:0;image-rendering:pixelated;"></div>
    `;
    
    // 多層樓
    for (let floor = 0; floor < house.floors; floor++) {
      const isTopFloor = floor === 0;
      houseHTML += `
        <!-- 第 ${floor + 1} 層牆壁 -->
        <div style="width:${wallW}px;height:${floorH}px;background:${house.wall};border:1px solid #6B4423;position:relative;image-rendering:pixelated;border-top:${isTopFloor ? '1px solid #6B4423' : 'none'};">
      `;
      
      // 窗戶
      if (house.windows >= 1) {
        houseHTML += `
          <div style="width:${5 * house.height}px;height:${5 * house.height}px;background:#FFD700;position:absolute;top:${3 * house.height}px;left:${4 * house.height}px;box-shadow:${1 * house.height}px 0 0 #FFD700, 0 ${1 * house.height}px 0 #FFD700;"></div>
        `;
      }
      
      if (house.windows >= 2) {
        houseHTML += `
          <div style="width:${5 * house.height}px;height:${5 * house.height}px;background:#FFD700;position:absolute;top:${3 * house.height}px;right:${4 * house.height}px;box-shadow:${1 * house.height}px 0 0 #FFD700, 0 ${1 * house.height}px 0 #FFD700;"></div>
        `;
      }
      
      houseHTML += `</div>`;
    }
    
    // 門（只在底層）
    houseHTML += `
      <div style="width:${7 * house.height}px;height:${10 * house.height}px;background:#5C3A1E;position:absolute;bottom:${floorH - 10 * house.height}px;left:50%;margin-left:-${3.5 * house.height}px;border:1px solid #3D2817;"></div>
    `;
    
    h.innerHTML = houseHTML;
    scene.appendChild(h);
  });

  // 像素風景物（樹、灌木、石頭、雲、柵欄）
  const landscapePositions = [
    // 左邊邊角
    { left: 1, type: 'tree', height: 0.8, c1: '#2D5016', c2: '#3A6620' },
    { left: 8, type: 'bush', height: 0.6, c1: '#3A6620', c2: '#2D5016' },
    { left: 12, type: 'rock', height: 0.5 },
    { left: 2, type: 'rock', height: 0.4 },
    { left: 25, type: 'tree', height: 0.9, c1: '#2D5016', c2: '#3A6620' },
    { left: 42, type: 'bush', height: 0.7, c1: '#3A6620', c2: '#2D5016' },
    { left: 38, type: 'rock', height: 0.6 },
    
    // 右邊邊角
    { left: 55, type: 'bush', height: 0.65, c1: '#3A6620', c2: '#2D5016' },
    { left: 62, type: 'tree', height: 1.0, c1: '#2D5016', c2: '#3A6620' },
    { left: 78, type: 'rock', height: 0.55 },
    { left: 92, type: 'tree', height: 0.85, c1: '#2D5016', c2: '#3A6620' },
    { left: 96, type: 'bush', height: 0.6, c1: '#3A6620', c2: '#2D5016' },
    { left: 98, type: 'rock', height: 0.45 },
    
    // 雲朵
    { left: 5, type: 'cloud', height: 0.8, top: 15 },
    { left: 75, type: 'cloud', height: 0.65, top: 12 },
    { left: 90, type: 'cloud', height: 1.0, top: 8 }
  ];
  
  landscapePositions.forEach((obj) => {
    const el = document.createElement('div');
    el.style.cssText = `position:absolute; left:${obj.left}%;`;
    
    if (obj.type === 'tree') {
      const h = obj.height;
      el.style.bottom = '28px';
      el.innerHTML = `
        <div style="width:0;height:0;border-left:${9*h}px solid transparent;border-right:${9*h}px solid transparent;border-bottom:${12*h}px solid ${obj.c1};margin-left:-${1*h}px;image-rendering:pixelated;"></div>
        <div style="width:0;height:0;border-left:${11*h}px solid transparent;border-right:${11*h}px solid transparent;border-bottom:${11*h}px solid ${obj.c2};margin-left:-${3*h}px;margin-top:-${4*h}px;image-rendering:pixelated;"></div>
        <div style="width:${5*h}px;height:${8*h}px;background:#5C3A1E;margin-left:${5*h}px;border:1px solid #3D2817;image-rendering:pixelated;"></div>
      `;
    } else if (obj.type === 'bush') {
      const h = obj.height;
      el.style.bottom = '28px';
      el.innerHTML = `
        <div style="width:0;height:0;border-left:${8*h}px solid transparent;border-right:${8*h}px solid transparent;border-bottom:${10*h}px solid ${obj.c1};margin-left:-${1*h}px;image-rendering:pixelated;"></div>
        <div style="width:0;height:0;border-left:${10*h}px solid transparent;border-right:${10*h}px solid transparent;border-bottom:${9*h}px solid ${obj.c2};margin-left:-${2*h}px;margin-top:-${3*h}px;image-rendering:pixelated;"></div>
      `;
    } else if (obj.type === 'rock') {
      const h = obj.height;
      el.style.bottom = '28px';
      el.innerHTML = `
        <div style="width:${12*h}px;height:${8*h}px;background:#6B6B6B;border:1px solid #4A4A4A;border-radius:${2*h}px;image-rendering:pixelated;"></div>
      `;
    } else if (obj.type === 'cloud') {
      const h = obj.height;
      el.style.top = obj.top + '%';
      el.innerHTML = `
        <div style="width:${30*h}px;height:${12*h}px;background:#E8E8E8;border-radius:${6*h}px;position:relative;opacity:0.35;image-rendering:pixelated;"></div>
        <div style="width:${20*h}px;height:${10*h}px;background:#E8E8E8;border-radius:${5*h}px;position:absolute;top:${-4*h}px;left:${8*h}px;opacity:0.35;image-rendering:pixelated;"></div>
      `;
    }
    scene.appendChild(el);
  });
}

/* ── Page-load animation utility ── */
function animateIn(blocks) {
  blocks.forEach((el, i) => {
    if (!el) return;
    el.style.opacity = '0';
    el.style.transform = 'translateY(14px)';
    setTimeout(() => {
      el.style.transition = 'opacity 0.32s ease, transform 0.32s ease';
      el.style.opacity = '1';
      el.style.transform = 'translateY(0)';
    }, i === 0 ? 10 : i * 200);
  });
}

/* ── Init on page load ── */
document.addEventListener('DOMContentLoaded', function() {
  applyFont();
  drawTopStars();
  drawFixedStars();
  drawScene();
});
