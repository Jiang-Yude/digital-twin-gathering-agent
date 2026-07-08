/* ── Gamify: Dock Effect + Speech Bubbles ── */

const INDEX_GREETINGS = {
  '江江':  '嗈！你有沒有那種——明明很會做，但要你教別人就卡住的經驗？我最喜歡挨這種東西了。',
  '湯老師':'嗈，我是湯老師。你今天身體有什麼感覺？不用想太多，第一個浮現的就對了。',
  '阿光':  '嗈，我是阿光，教練。練了十幾年，最常跋學員說的一句話是「先把動作做對，再來談重量」。',
  '烏托':  '嗈，不好意思⋯⋯我是烏托，如果這句話有哪裡說得不對，先說聲對不起。',
  '知了':  '嗈，我是知了，做環境跋土地相關的研究。簡單說就是用數據戠清楚這塊地到底怎麼了。',
  '小鹿':  '嗈，我是小鹿！還在念職能治療，但已經開始想以後怎麼開自己的復健中心了，哈。',
  '光光':  '嗈，我帶了相機，但今天不一定拍照。有時候光看就夠了，對吧？',
};

let globalBubble = null;

function createGlobalBubble() {
  if (!globalBubble) {
    globalBubble = document.createElement('div');
    globalBubble.className = 'tv-speech-bubble';
    document.body.appendChild(globalBubble);
  }
  return globalBubble;
}

function showBubble(text, targetEl) {
  const bubble = createGlobalBubble();
  bubble.textContent = text;
  bubble.classList.add('tv-bubble-show');
  const rect = targetEl.getBoundingClientRect();
  const bubbleWidth = 260;
  bubble.style.position = 'fixed';
  bubble.style.left = Math.max(10, rect.left + rect.width / 2 - bubbleWidth / 2) + 'px';
  bubble.style.top = (rect.top - 100) + 'px';
}

function hideBubble() {
  if (globalBubble) globalBubble.classList.remove('tv-bubble-show');
}

function applyDockEffect(hoveredEl) {
  const row = hoveredEl.parentElement;
  if (!row) return;
  const items = Array.from(row.querySelectorAll('.avatar-item'));
  const hoveredIndex = items.indexOf(hoveredEl);
  items.forEach((item, i) => {
    const frame = item.querySelector('.avatar-frame');
    if (!frame) return;
    const distance = Math.abs(i - hoveredIndex);
    let scale = 1, translateY = 0;
    if (distance === 0) { scale = 1.2; translateY = -8; }
    else if (distance === 1) { scale = 1.1; translateY = -4; }
    else if (distance === 2) { scale = 1.05; translateY = -2; }
    frame.style.transform = `scale(${scale}) translateY(${translateY}px)`;
  });
}

function resetDockEffect(el) {
  const row = el.parentElement;
  if (!row) return;
  const frames = row.querySelectorAll('.avatar-frame');
  frames.forEach(frame => { frame.style.transform = 'scale(1) translateY(0)'; });
}

function bindAvatarHover(item, greeting) {
  if (!item || !greeting) return;
  item.addEventListener('mouseenter', () => {
    applyDockEffect(item);
    showBubble(greeting, item);
  });
  item.addEventListener('mouseleave', () => {
    resetDockEffect(item);
    hideBubble();
  });
}

function initIndexAvatars() {
  const avatarRow = document.querySelector('.avatar-row');
  if (!avatarRow) return;
  const items = avatarRow.querySelectorAll('.avatar-item');
  items.forEach(item => {
    const nameEl = item.querySelector('.avatar-name');
    if (!nameEl) return;
    const name = nameEl.textContent.trim();
    const greeting = INDEX_GREETINGS[name];
    if (greeting) bindAvatarHover(item, greeting);
  });
}

/* ── Fixed Stars Initialization ── */
function initFixedStars() {
  // Top fixed stars
  const topFixed = document.querySelector('.stars-fixed-top');
  if (topFixed && topFixed.children.length === 0) {
    for (let i = 0; i < 30; i++) {
      const s = document.createElement('div');
      s.className = 'fixed-star';
      const size = Math.random() > 0.7 ? 3 : (Math.random() > 0.4 ? 2 : 1.5);
      s.style.width = size + 'px';
      s.style.height = size + 'px';
      s.style.top = (Math.random() * 100) + '%';
      s.style.left = (Math.random() * 100) + '%';
      s.style.position = 'absolute';
      s.style.backgroundColor = '#D4A843';
      s.style.borderRadius = '50%';
      const duration = 1.5 + Math.random() * 2.5;
      const delay = Math.random() * 5;
      s.style.animation = `twinkle ${duration}s ease-in-out infinite`;
      s.style.animationDelay = delay + 's';
      topFixed.appendChild(s);
    }
  }
  
  // Bottom fixed stars
  const bottomFixed = document.querySelector('.stars-fixed-bottom');
  if (bottomFixed && bottomFixed.children.length === 0) {
    for (let i = 0; i < 20; i++) {
      const s = document.createElement('div');
      s.className = 'fixed-star';
      const size = Math.random() > 0.7 ? 3 : (Math.random() > 0.4 ? 2 : 1.5);
      s.style.width = size + 'px';
      s.style.height = size + 'px';
      s.style.top = (Math.random() * 100) + '%';
      s.style.left = (Math.random() * 100) + '%';
      s.style.position = 'absolute';
      s.style.backgroundColor = '#D4A843';
      s.style.borderRadius = '50%';
      const duration = 1.5 + Math.random() * 2.5;
      const delay = Math.random() * 5;
      s.style.animation = `twinkle ${duration}s ease-in-out infinite`;
      s.style.animationDelay = delay + 's';
      bottomFixed.appendChild(s);
    }
  }
}

/* ── Animation keyframes ── */
const style = document.createElement('style');
style.textContent = `
  @keyframes twinkle {
    0%, 100% { opacity: 0.3; }
    50% { opacity: 1; }
  }
  
  .stars-fixed-top,
  .stars-fixed-bottom {
    position: fixed;
    width: 100%;
    pointer-events: none;
    z-index: 1;
  }
  
  .stars-fixed-top {
    top: 60px;
    height: 100px;
  }
  
  .stars-fixed-bottom {
    bottom: 0;
    height: 80px;
  }
  
  .fixed-star {
    box-shadow: 0 0 2px rgba(212, 168, 67, 0.8);
  }
`;
document.head.appendChild(style);

document.addEventListener('DOMContentLoaded', function() {
  initIndexAvatars();
  initFixedStars();
});
