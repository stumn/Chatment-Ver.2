/**
 * TetWISS と同じやり方で、連携API を10秒ごとに読みに行く手元用の確認ツール。
 *
 * 使い方（PowerShell）:
 *   $env:INTEGRATION_TOKEN = '<トークン>'
 *   npm run integration:poll
 *   （止めるときは Ctrl+C。止めると、1分ごとの集計を表示する）
 *
 * 環境変数:
 *   INTEGRATION_TOKEN  必須。Render に設定したものと同じ値
 *   CHATMENT_URL       読みに行くサーバー（既定: 本番）。手元のサーバーなら http://localhost:3005
 *   POLL_SECONDS       読みに行く間隔（既定: 10）
 *
 * .env は読まない（手元の .env の INTEGRATION_TOKEN は本番と別の値のことがあるため）。
 */

const BASE_URL = (process.env.CHATMENT_URL || 'https://chatment-wiss-challenge.onrender.com').replace(/\/$/, '');
const TOKEN = process.env.INTEGRATION_TOKEN;
const INTERVAL_MS = Math.max(1, Number(process.env.POLL_SECONDS) || 10) * 1000;

if (!TOKEN) {
  console.error('INTEGRATION_TOKEN が設定されていません。');
  console.error("PowerShell なら  $env:INTEGRATION_TOKEN = '<トークン>'  を先に実行してください。");
  process.exit(1);
}

// 種類ごとの状態。seen で同じ id を二重に数えない。latest は次に since に渡す時刻
const kinds = {
  posts: { label: '投稿', seen: new Set(), latest: null, items: [] },
  reactions: { label: '反応', seen: new Set(), latest: null, items: [] },
};

async function fetchKind(name) {
  const state = kinds[name];
  const params = new URLSearchParams({ limit: '500' });
  // time は秒単位なので、同じ秒の投稿をもう一度受け取ることがある。id で弾くので問題ない
  if (state.latest) params.set('since', state.latest);
  const res = await fetch(`${BASE_URL}/api/integration/${name}?${params}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  if (!res.ok) {
    const hint = {
      401: 'トークンが違います',
      404: 'サーバーに設定がないか、ルームが閉じられています',
    }[res.status] || '';
    throw new Error(`${state.label}: HTTP ${res.status} ${hint}`);
  }

  const list = await res.json();
  const fresh = list.filter(item => !state.seen.has(item.id)).reverse(); // 古い順に並べ直す
  for (const item of fresh) {
    state.seen.add(item.id);
    state.items.push(item);
    if (!state.latest || Date.parse(item.time) > Date.parse(state.latest)) state.latest = item.time;
  }
  return fresh;
}

function clock(iso) {
  return iso.slice(11, 19);
}

async function poll() {
  const lines = [];
  let freshCount = 0;
  for (const name of Object.keys(kinds)) {
    try {
      for (const item of await fetchKind(name)) {
        freshCount++;
        lines.push(`  ${clock(item.time)}  ${kinds[name].label}  ${item.user}  room=${item.room}`);
      }
    } catch (err) {
      lines.push(`  [エラー] ${err.message}`);
    }
  }
  const users = new Set([...kinds.posts.items, ...kinds.reactions.items].map(item => item.user));
  console.log(`[${new Date().toLocaleTimeString('ja-JP')}] 新着 ${freshCount} 件`
    + ` ／ 累計 投稿 ${kinds.posts.items.length}・反応 ${kinds.reactions.items.length}・参加者 ${users.size} 人`);
  for (const line of lines) console.log(line);
}

// 1分ごとに、件数と人数（TetWISS が見るのはこの種の「いつ・誰が」の量）
function printSummary() {
  const byMinute = new Map();
  for (const [name, state] of Object.entries(kinds)) {
    for (const item of state.items) {
      const minute = item.time.slice(0, 16);
      if (!byMinute.has(minute)) byMinute.set(minute, { posts: 0, reactions: 0, users: new Set() });
      const row = byMinute.get(minute);
      row[name]++;
      row.users.add(item.user);
    }
  }
  console.log('\n分ごとの集計（JST）');
  console.log('  時刻    投稿  リアクション  人数');
  for (const minute of [...byMinute.keys()].sort()) {
    const row = byMinute.get(minute);
    console.log(`  ${minute.slice(11)}  ${String(row.posts).padStart(4)}  ${String(row.reactions).padStart(12)}  ${String(row.users.size).padStart(4)}`);
  }
}

console.log(`${BASE_URL} を ${INTERVAL_MS / 1000} 秒ごとに読みます（Ctrl+C で終了）`);
poll();
const timer = setInterval(poll, INTERVAL_MS);
process.on('SIGINT', () => {
  clearInterval(timer);
  printSummary();
  process.exit(0);
});
