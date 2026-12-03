import React, { useCallback, useEffect, useRef, useState } from 'react';

interface GuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** スマホ表示のときは true。スマホ用のカードを出す */
  isMobile?: boolean;
}

interface GuideStep {
  title: string;
  body: React.ReactNode;
  /** カード上半分の図 */
  Illust: React.FC;
}

/* ───────── 図で使う小さな部品 ───────── */

/** ドキュメントの箱（青系） */
const DocBox: React.FC<{ children?: React.ReactNode; className?: string }> = ({ children, className }) => (
  <div className={`gd-box gd-box--doc ${className ?? ''}`}>
    <div className="gd-box__label">ドキュメント</div>
    {children}
  </div>
);

/** チャットの箱（オレンジ系） */
const ChatBox: React.FC<{ children?: React.ReactNode; className?: string }> = ({ children, className }) => (
  <div className={`gd-box gd-box--chat ${className ?? ''}`}>
    <div className="gd-box__label">チャット</div>
    {children}
  </div>
);

/** 行の左端の6点（並べ替えのつまみ） */
const Grip: React.FC = () => (
  <span className="gd-grip" aria-hidden="true">
    {Array.from({ length: 6 }).map((_, i) => <span key={i} />)}
  </span>
);

/* ───────── 図（1枚ずつ） ───────── */

/** 同じ投稿が両方に出る */
const IllustUnified: React.FC = () => (
  <div className="gd-col gd-w-420">
    <DocBox>
      <div className="gd-heading">＃コメント</div>
      <div className="gd-line">・発表の比較が分かりやすい</div>
      <div className="gd-line gd-line--hl">・授業でも使えそう！</div>
    </DocBox>
    <div className="gd-divider" />
    <ChatBox>
      <div className="gd-bubble">すごい、速い</div>
      <div className="gd-bubble gd-line--hl">授業でも使えそう！</div>
    </ChatBox>
    <div className="gd-caption">同じ投稿が、両方に出る</div>
  </div>
);

/** 仕切りをドラッグ */
const IllustDivider: React.FC = () => (
  <div className="gd-col gd-w-420">
    <DocBox className="gd-h-70" />
    <div className="gd-drag-row">
      <div className="gd-drag-bar" />
      <div className="gd-drag-text">↕ ドラッグ</div>
      <div className="gd-drag-bar" />
    </div>
    <ChatBox className="gd-h-150" />
  </div>
);

/**
 * 右端の丸の色（5段階）。上から順に、仕切りが上にある（チャットが広い）人。
 * 色は実際の丸と同じ（index.css の --ratio-*）。top は、その段階の丸が出るおおよその高さ。
 */
const RATIO_LEGEND = [
  { color: 'var(--ratio-chat-only)', label: 'チャットだけ', top: '5%' },
  { color: 'var(--ratio-chat-more)', label: 'チャット多め', top: '25%' },
  { color: 'var(--ratio-half)', label: '半々', top: '50%' },
  { color: 'var(--ratio-doc-more)', label: 'ドキュメント多め', top: '75%' },
  { color: 'var(--ratio-doc-only)', label: 'ドキュメントだけ', top: '95%' },
];

/** ほかの人の仕切り（右端の丸） */
const IllustOthers: React.FC = () => (
  <div className="gd-row gd-row--stretch">
    <div className="gd-col gd-w-320">
      <DocBox className="gd-h-100" />
      <div className="gd-divider" />
      <ChatBox className="gd-h-100" />
    </div>
    <div className="gd-rail" aria-hidden="true">
      {RATIO_LEGEND.map((r, i) => (
        // 真ん中（半々）の丸を「あなた」にする
        <span key={r.label} className={i === 2 ? 'is-me' : undefined} style={{ top: r.top, background: r.color }} />
      ))}
    </div>
    <div className="gd-legend">
      {RATIO_LEGEND.map((r) => (
        <div key={r.label}><span className="gd-dot" style={{ background: r.color }} /> {r.label}</div>
      ))}
      <div className="gd-legend__me"><span className="gd-dot is-me" /> あなた</div>
    </div>
  </div>
);

/** 絵文字のリアクション → ドキュメントの行の色 */
const IllustReaction: React.FC = () => (
  <div className="gd-row gd-row--wrap">
    <ChatBox className="gd-w-220">
      <div className="gd-bubble">比率が見えるのいいね</div>
      <div className="gd-chips">
        <span className="gd-chip">👍 5</span>
        <span className="gd-chip">😮 2</span>
      </div>
    </ChatBox>
    <div className="gd-arrow" aria-hidden="true">→</div>
    <DocBox className="gd-w-220">
      <div className="gd-line gd-line--hl">・比率が見えるのいいね</div>
      <div className="gd-note">反応が多い行に色が付く</div>
    </DocBox>
  </div>
);

/** ドキュメントを編集・左端の6点で並べ替え */
const IllustEdit: React.FC = () => (
  <div className="gd-col gd-w-420">
    <DocBox>
      <div className="gd-heading">＃質疑</div>
      <div className="gd-edit-row">
        <Grip />
        <div className="gd-line gd-line--editing">・評価はどうした？<span className="gd-caret" /></div>
      </div>
      <div className="gd-edit-row gd-edit-row--lifted">
        <Grip />
        <div className="gd-line">・ほかの教科でも使える？</div>
      </div>
      <div className="gd-edit-row">
        <Grip />
        <div className="gd-line">・準備にかかった時間は？</div>
      </div>
    </DocBox>
    <div className="gd-caption">クリックで編集／左端の6点をつかんで並べ替え</div>
  </div>
);

/** 目次とミニマップからジャンプ */
const IllustJump: React.FC = () => (
  <div className="gd-row gd-row--wrap">
    <div className="gd-toc">
      <div className="gd-toc__title">目次</div>
      <div className="gd-heading">＃コメント</div>
      <div className="gd-toc__item">・授業でも使えそう</div>
      <div className="gd-heading">＃質疑</div>
      <div className="gd-toc__item gd-line--hl">・評価はどうした？</div>
    </div>
    <div className="gd-minimap" aria-hidden="true">
      <span className="is-on" /><span /><span className="is-on" /><span />
    </div>
    <div className="gd-arrow" aria-hidden="true">→</div>
    <DocBox className="gd-w-240">
      <div className="gd-heading">＃質疑</div>
      <div className="gd-line gd-line--hl">・評価はどうした？</div>
      <div className="gd-note">クリックした場所へジャンプ</div>
    </DocBox>
  </div>
);

/* スマホ用 */

/** チャット画面とドキュメント画面を切り替えて、同じ投稿を見る */
const IllustMobileUnified: React.FC = () => (
  <div className="gd-flip">
    <div className="gd-mini">
      <div className="gd-mini__tab"><span className="gd-mini__icon">💬</span>チャット</div>
      <div className="gd-mini__chat">
        <div className="gd-mini__post">
          <span className="gd-mini__node" />
          <div className="gd-mini__meta">10:30 先生</div>
          <div className="gd-mini__text gd-mini__text--heading"># 今日の流れ</div>
          <div className="gd-mini__chips"><span>👍</span><span>👎</span><span>＋</span></div>
        </div>
        <div className="gd-mini__post is-hl">
          <span className="gd-mini__node" />
          <div className="gd-mini__meta">10:31 先生</div>
          <div className="gd-mini__text gd-mini__text--hot">授業でも使えそう！</div>
          <div className="gd-mini__chips"><span>👍 3</span><span>👎</span><span>＋</span></div>
        </div>
      </div>
    </div>

    <div className="gd-flip__arrow" aria-hidden="true">⇄</div>

    <div className="gd-mini">
      <div className="gd-mini__tab"><span className="gd-mini__icon">📄</span>ドキュメント</div>
      <div className="gd-mini__doc">
        <div className="gd-mini__h"># 今日の流れ</div>
        <div className="gd-mini__row"><span className="gd-mini__ring" />発表の比較</div>
        <div className="gd-mini__row gd-mini__row--hl"><span className="gd-mini__ring" />授業でも使えそう！</div>
        <div className="gd-mini__row gd-mini__row--indent"><span className="gd-mini__chev">›</span>評価は？</div>
      </div>
    </div>
  </div>
);

/** 画面上のボタンで切り替え */
const IllustMobileSwitch: React.FC = () => (
  <div className="gd-phone">
    <div className="gd-phone__header">
      <span className="gd-phone__title">Chatment</span>
      <span className="gd-phone__btn is-active" aria-label="ドキュメント">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 3h9l3 3v15H6z" /><path d="M15 3v4h4" /><path d="M9 12h6M9 16h6" />
        </svg>
      </span>
      <span className="gd-phone__btn" aria-label="チャット">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H7l-4 2 1.5-4A7.5 7.5 0 1 1 20 11.5Z" />
        </svg>
      </span>
    </div>
    <DocBox className="gd-phone__body">
      <div className="gd-heading">＃コメント</div>
      <div className="gd-line">・授業でも使えそう！</div>
    </DocBox>
    <div className="gd-phone__tip">📄 でドキュメント、💬 でチャット</div>
  </div>
);

/** スマホではチャットから書き込み */
const IllustMobileWrite: React.FC = () => (
  <div className="gd-col gd-w-420">
    <ChatBox>
      <div className="gd-bubble gd-line--hl">質問してもいいですか？</div>
      <div className="gd-input">メッセージを入力…<span className="gd-input__send">送信</span></div>
    </ChatBox>
    <div className="gd-arrow gd-arrow--down" aria-hidden="true">↓</div>
    <DocBox>
      <div className="gd-line gd-line--hl">・質問してもいいですか？</div>
      <div className="gd-note">🔒 スマホでは見るだけ</div>
    </DocBox>
  </div>
);

/* ───────── カードの中身 ───────── */

const STEP_UNIFIED: GuideStep = {
  title: 'チャットとドキュメントが、1つに',
  body: 'チャットに書いても、ドキュメントに書いても、同じ投稿として両方に出ます。好きな方から書いてください。',
  Illust: IllustUnified,
};

const STEP_REACTION: GuideStep = {
  title: '絵文字で、気軽にリアクション',
  body: 'チャットで付けた反応は、ドキュメントでは行の色として届きます。どちらを見ていても、盛り上がりが分かります。',
  Illust: IllustReaction,
};

const PC_STEPS: GuideStep[] = [
  STEP_UNIFIED,
  {
    title: '仕切りを動かして、好きな比率に',
    body: '真ん中の仕切りをドラッグすると、チャットとドキュメントの広さを自由に変えられます。変わるのは自分の画面だけです。',
    Illust: IllustDivider,
  },
  {
    title: 'みんなの使い方が、ちょっとだけ見える',
    body: '右端の丸は、ほかの人の仕切りの位置です。オレンジほどチャットを広く、青ほどドキュメントを広く使っています。丸をクリックすると、自分の仕切りをその位置に合わせられます。',
    Illust: IllustOthers,
  },
  STEP_REACTION,
  {
    title: 'ドキュメントを、その場で編集',
    body: 'クリックすると、そのまま編集できます。確定すると、みんなに共有されます。左端の6点（⠿）をつかむと、行を並べ替えられます。',
    Illust: IllustEdit,
  },
  {
    title: '目次とジャンプで、迷わない',
    body: '目次やミニマップから、話題の場所へすぐ移動できます。チャットの投稿から、ドキュメントの同じ投稿へも飛べます。',
    Illust: IllustJump,
  },
];

const MOBILE_STEPS: GuideStep[] = [
  // 文は PC と同じ。図だけ「画面を切り替えて見る」スマホ用にする
  { ...STEP_UNIFIED, Illust: IllustMobileUnified },
  {
    title: '上のボタンで切り替え',
    body: '画面の上の 📄 でドキュメント、💬 でチャットを表示します。',
    Illust: IllustMobileSwitch,
  },
  {
    title: 'スマホでは、チャットから書き込み',
    body: 'スマホではドキュメントは見るだけです。チャットに書くと、ドキュメントにも載ります。',
    Illust: IllustMobileWrite,
  },
  STEP_REACTION,
];

/* ───────── 本体 ───────── */

export const GuideModal: React.FC<GuideModalProps> = ({ isOpen, onClose, isMobile = false }) => {
  const steps = isMobile ? MOBILE_STEPS : PC_STEPS;
  const lastIndex = steps.length - 1;
  const [index, setIndex] = useState(0);
  const touchStartX = useRef<number | null>(null);

  // 開き直したときは、いつも1枚目から
  useEffect(() => {
    if (isOpen) setIndex(0);
  }, [isOpen]);

  const go = useCallback((n: number) => {
    setIndex(Math.max(0, Math.min(lastIndex, n)));
  }, [lastIndex]);

  // キーボード：← → で移動、Esc で閉じる
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(index + 1);
      else if (e.key === 'ArrowLeft') go(index - 1);
      else if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, index, go, onClose]);

  if (!isOpen) return null;

  const step = steps[Math.min(index, lastIndex)];
  const isFirst = index === 0;
  const isLast = index === lastIndex;

  // スマホ：左右にスワイプしてカードを移動
  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX;
  };
  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    const dx = e.changedTouches[0].clientX - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(dx) < 50) return;
    go(dx < 0 ? index + 1 : index - 1);
  };

  return (
    <div className="guide-overlay" onClick={onClose}>
      <div
        className={`guide-modal${isMobile ? ' guide-modal--mobile' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="guide-step-title"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <div className="guide-topbar">
          <div className="guide-topbar__progress">
            Chatmentの使い方　{index + 1} / {steps.length}
          </div>
          <button className="guide-skip-btn" onClick={onClose}>スキップ</button>
        </div>

        {/* key を変えると、カードが切り替わるたびにフェードの動きが入る */}
        <div className="guide-stage" key={`stage-${index}`}>
          <step.Illust />
        </div>

        <div className="guide-text" key={`text-${index}`}>
          <h2 id="guide-step-title" className="guide-text__title">{step.title}</h2>
          <p className="guide-text__body">{step.body}</p>
        </div>

        <div className="guide-nav">
          <button className="guide-nav__prev" onClick={() => go(index - 1)} disabled={isFirst}>
            ← 戻る
          </button>
          <div className="guide-dots">
            {steps.map((s, n) => (
              <button
                key={n}
                className={`guide-dot${n === index ? ' is-active' : ''}`}
                onClick={() => go(n)}
                aria-label={`${n + 1}枚目へ：${s.title}`}
                aria-current={n === index ? 'step' : undefined}
              />
            ))}
          </div>
          {isLast ? (
            <button className="guide-nav__next guide-nav__next--start" onClick={onClose}>はじめる</button>
          ) : (
            <button className="guide-nav__next" onClick={() => go(index + 1)}>次へ →</button>
          )}
        </div>
      </div>
    </div>
  );
};
