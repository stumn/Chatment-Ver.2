import React, { useCallback, useEffect, useRef, useState } from 'react';
import { emitUserAction } from '../loro/user-action';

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

/**
 * インデントの記号（› と »）。実物（BlockTimelineCircle）と同じ線の図で描く。
 * 色は、チャットから書いた行ならオレンジ、ドキュメントで書いた行なら青。
 */
const IndentMark: React.FC<{ level: 1 | 2; from: 'chat' | 'doc' }> = ({ level, from }) => (
  <svg
    className={`gd-indent gd-indent--${from}`}
    width={level === 1 ? 12 : 19}
    height="12"
    viewBox={level === 1 ? '0 0 10 10' : '0 0 16 10'}
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    role="img"
    aria-label={level === 1 ? '›' : '»'}
  >
    <path d={level === 1 ? 'M3 1.5l4 3.5-4 3.5' : 'M3 1.5l4 3.5-4 3.5 M9 1.5l4 3.5-4 3.5'} />
  </svg>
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

/** ドキュメントを編集・行の先頭のスペースでインデント・左端の6点で並べ替え */
const IllustEdit: React.FC = () => (
  <div className="gd-col">
    <div className="gd-row gd-row--wrap gd-row--top">
      <div className="gd-col gd-w-280">
        <DocBox>
          <div className="gd-heading">＃質疑</div>
          <div className="gd-edit-row">
            <Grip />
            <div className="gd-line gd-line--mark"><span className="gd-mark gd-mark--chat" />評価はどうした？</div>
          </div>
          {/* 行の先頭でスペースを押した直後：› が付いて1段下がる（ドキュメントで書いたので青） */}
          <div className="gd-edit-row gd-edit-row--indent">
            <Grip />
            <div className="gd-line gd-line--mark gd-line--editing">
              <IndentMark level={1} from="doc" />基準は配った？<span className="gd-caret" />
            </div>
          </div>
          {/* チャットから書いた行のインデントはオレンジ */}
          <div className="gd-edit-row gd-edit-row--indent gd-edit-row--lifted">
            <Grip />
            <div className="gd-line gd-line--mark"><IndentMark level={1} from="chat" />ほかの教科でも使える？</div>
          </div>
        </DocBox>
        {/* 行の先頭で押すキー */}
        <div className="gd-keys">
          <div>
            <kbd className="gd-key">スペース</kbd>（または <kbd className="gd-key">Tab</kbd>）
            で1段下げる <IndentMark level={1} from="doc" /> <IndentMark level={2} from="doc" />
          </div>
          <div>
            <kbd className="gd-key">Backspace</kbd>（または <kbd className="gd-key">Shift</kbd>+<kbd className="gd-key">Tab</kbd>）
            で戻す
          </div>
        </div>
      </div>

      {/* 行にマウスを乗せると出るメニュー（実物の BlockActionToolbar と同じ並び） */}
      <div className="gd-hover">
        <div className="gd-hover__title">行にマウスを乗せると</div>
        <div className="gd-tb" aria-hidden="true">
          <span className="gd-tb__grip"><Grip /></span>
          <div className="gd-tb__grid">
            <div className="gd-tb__row">
              <span className="gd-tb__btn is-active">◯</span>
              <span className="gd-tb__btn gd-tb__btn--chev">›</span>
              <span className="gd-tb__btn gd-tb__btn--chev">»</span>
            </div>
            <div className="gd-tb__row">
              <span className="gd-tb__btn gd-tb__btn--sm">H1</span>
              <span className="gd-tb__btn gd-tb__btn--sm is-active">●</span>
            </div>
          </div>
        </div>
        <ul className="gd-hover__list">
          <li><b>◯ <span className="gd-big-chev">›</span> <span className="gd-big-chev">»</span></b> 段を切り替え</li>
          <li><b>H1</b> 見出しにする</li>
          <li><b>●</b> ふつうの行に戻す</li>
        </ul>
      </div>
    </div>
  </div>
);

/**
 * 目次・ミニマップの記号の見本（凡例）。
 * mark はミニマップの左の記号、line は右の線（反応の向き）。row は右側の見本の行。
 */
const OUTLINE_LEGEND: { mark: 'h1' | 'chat' | 'doc'; line?: 'h1' | 'pos' | 'neg'; row: React.ReactNode; rowClass?: string }[] = [
  { mark: 'h1', line: 'h1', row: <span className="gd-heading">＃ 見出し</span> },
  { mark: 'chat', row: <><span className="gd-mark gd-mark--chat" />チャットから書いた投稿</> },
  { mark: 'doc', row: <><span className="gd-mark gd-mark--doc" />ドキュメントで書いた投稿</> },
  { mark: 'doc', line: 'pos', row: <><span className="gd-mark gd-mark--doc" />👍 が多い</>, rowClass: 'is-pos' },
  { mark: 'doc', line: 'neg', row: <><span className="gd-mark gd-mark--doc" />👎 が多い</>, rowClass: 'is-neg' },
];

/** 目次・ミニマップの見方（左：閉じたときのミニマップ、右：記号の意味） */
const IllustJump: React.FC = () => (
  <div className="gd-col">
    <div className="gd-outline">
      <div className="gd-outline__map" aria-hidden="true">
        {OUTLINE_LEGEND.map((r, i) => (
          <div key={i} className="gd-outline__cell">
            {r.mark === 'h1'
              ? <span className="gd-outline__hash">#</span>
              : <span className={`gd-mark gd-mark--${r.mark}`} />}
            <span className={`gd-outline__line ${r.line ? `is-${r.line}` : ''}`} />
          </div>
        ))}
      </div>
      <div className="gd-outline__rows">
        {OUTLINE_LEGEND.map((r, i) => (
          <div key={i} className={`gd-outline__row ${r.rowClass ?? ''}`}>{r.row}</div>
        ))}
      </div>
    </div>
    <div className="gd-caption">← 目次を閉じると、細いミニマップになる／クリックでその場所へ</div>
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
        <div className="gd-mini__row gd-mini__row--indent"><IndentMark level={1} from="doc" />評価は？</div>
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

const UNIFIED_BODY = 'チャットに書いても、ドキュメントに書いても、同じ投稿として両方に出ます。好きな方から書いてください。';

const STEP_UNIFIED: GuideStep = {
  title: 'チャットとドキュメントが1つに',
  body: UNIFIED_BODY,
  Illust: IllustUnified,
};

const STEP_REACTION: GuideStep = {
  title: '絵文字で気軽にリアクション',
  body: 'チャットで付けた反応は、ドキュメントでは行の色として届きます。どちらを見ていても、盛り上がりが分かります。',
  Illust: IllustReaction,
};

const PC_STEPS: GuideStep[] = [
  // PC では、チャットの投稿からドキュメントの同じ投稿へ飛べることも伝える
  { ...STEP_UNIFIED, body: `${UNIFIED_BODY}チャットの投稿から、ドキュメントの同じ投稿へも飛べます。` },
  {
    title: '仕切りを動かして、好きな比率に',
    body: '真ん中の仕切りをドラッグすると、チャットとドキュメントの広さを自由に変えられます。変わるのは自分の画面だけです。',
    Illust: IllustDivider,
  },
  {
    title: 'みんなの使い方がちょっとだけ見える',
    body: '右端の丸は、ほかの人の仕切りの位置です。オレンジほどチャットを広く、青ほどドキュメントを広く使っています。丸をクリックすると、自分の仕切りをその位置に合わせられます。',
    Illust: IllustOthers,
  },
  STEP_REACTION,
  {
    title: 'ドキュメントをその場で編集',
    body: '行をクリックするだけで、そのまま編集できます。確定してから、みんなに共有されます。行の先頭でスペースを押すと、› が付いて1段下がり、前の行への補足や返事になります。行にマウスを乗せて出るメニューでも、段や見出しを切り替えられます。左端の6点（⠿）をつかむと、行を並べ替えられます。',
    Illust: IllustEdit,
  },
  {
    title: '目次・ミニマップで話題の場所を見つけよう',
    body: '左の目次から、話題の場所へすぐ移動できます。目次を閉じると、細いミニマップになります。',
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
    title: 'スマホではチャットから書き込み',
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
  /** 開いてから見たいちばん先のページ（閉じたときのログに残す） */
  const maxSeenRef = useRef(0);

  // 開き直したときは、いつも1枚目から
  useEffect(() => {
    if (isOpen) {
      setIndex(0);
      maxSeenRef.current = 0;
    }
  }, [isOpen]);

  const go = useCallback((n: number) => {
    const next = Math.max(0, Math.min(lastIndex, n));
    maxSeenRef.current = Math.max(maxSeenRef.current, next);
    setIndex(next);
  }, [lastIndex]);

  /** 閉じる。via：スキップ／はじめる（最後のページ）／Esc／外側のクリック */
  const close = useCallback((via: 'skip' | 'start' | 'escape' | 'overlay') => {
    emitUserAction({
      type: 'guide-close',
      after: { via, page: index + 1, maxPage: maxSeenRef.current + 1, total: steps.length },
      actionDetails: `ガイドを閉じました（${via}、${index + 1}/${steps.length}ページ目）`,
    });
    onClose();
  }, [index, steps.length, onClose]);

  // キーボード：← → で移動、Esc で閉じる
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(index + 1);
      else if (e.key === 'ArrowLeft') go(index - 1);
      else if (e.key === 'Escape') close('escape');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, index, go, close]);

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
    <div className="guide-overlay" onClick={() => close('overlay')}>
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
          <button className="guide-skip-btn" onClick={() => close('skip')}>スキップ</button>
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
            <button className="guide-nav__next guide-nav__next--start" onClick={() => close('start')}>はじめる</button>
          ) : (
            <button className="guide-nav__next" onClick={() => go(index + 1)}>次へ →</button>
          )}
        </div>
      </div>
    </div>
  );
};
