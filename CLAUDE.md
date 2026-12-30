# Chatment（Ver.2 / Ver.3）

## 目的
チャットとドキュメントを1本の縦の流れにまとめたコミュニケーションツール。
授業中のバックチャネルや、学会発表を聴きながらの意見交換に使う。
画面の上下を仕切りで分けていて（PC版のみ）、各参加者の仕切りの位置（ratio）を集計・記録する。
論文の評価実験で使った版：Ver.1（前のプロジェクト・フォルダ）／Ver.2（このリポジトリの main）／Ver.3（このリポジトリの WISS-Challenge）

## 技術と役割
- client/：React 18 + TypeScript + Vite。Loro（CRDT：同時編集を自動でまとめるデータ構造）で文書を持つ
- server/：Node.js + Express + Socket.IO + Mongoose（MongoDB）。更新の中継・保存、ログ、ルーム管理、サマリーAPI
- 本番：server は Render、DB は MongoDB Atlas。server が client/dist（ビルド済みの画面）も配信する（server/app.js）。デプロイ手順：要確認
- ルート：client と server を同時に起動するスクリプトと、負荷試験用スクリプト（load-test.js など）

## コマンド（どのフォルダで実行するかに注意）
- ルート：`npm start` … server（ポート3005）と client の開発サーバー（ポート5173）を同時に起動
- client/：`npm run dev`、`npm run build`（tsc + vite build → dist/）、`npm test`（vitest）、`npm run lint`
- server/：`npm start`、`npm run dev`（--watch）、`npm test`（node --test）、`npm run lint`、`npm run bench`
- 開発中は Vite が /api と /socket.io を 127.0.0.1:3005 に転送する（client/vite.config.ts）
- 手元の起動は server/.env を読み、ローカルの MongoDB につながる（2026-12-28 に確認）。.env を書き換えると本番につながりうる

## データの流れと保存先
- チャットとドキュメントは、1つの LoroDoc の中の `stream`（LoroMovableList）に並ぶ。各ブロックの type は 'chat' または 'doc'
- 自分の変更 → Socket.IO の `send-update`（差分だけ）→ server が反映して、同じルームの他の人へ `receive-update`
- 入室時：`join-doc` → server が `sync-snapshot`（文書全体）を返す
- server の保存：MongoDB の DocumentSnapshot に、最大1秒ごとにまとめて保存（snapshot-manager.js）
- client の保存：localStorage に文書の写し（次に開くときを速くするため。正本は server）
- 操作ログ：`user-action` → UserActionLog。システムログ → SystemLog
- 仕切りの位置：server のメモリ（ratio-tracker.js）→ SummarySnapshot（手動・自動・1分ごと）
- ほかのコレクション：Room、RoomMember、User（参加者の名前・属性・年代）
- 外部連携API（integration.js）：TetWISS と連携。名前は HMAC で伏せて渡す

## 大事なファイル
- server/index.js：起動、終了時の保存、定期スナップショット
- server/socket-handlers.js：リアルタイム通信の処理すべて
- server/db.js：MongoDB のスキーマ（データの形）
- server/snapshot-manager.js：文書の読み込み・保存・メモリからの解放
- server/lib/logs.js、lib/ratio-tracker.js、lib/sanitize.js：ログ保存、仕切りの集計、受信データの検査
- server/routes/：ルームとサマリーの API
- server/scripts/：DB を直接書き換えるスクリプト（seed・delete・restore など）
- client/src/loro/：schema.ts（ブロックの形と操作）、sync-client.ts（通信）、local-storage.ts
- client/src/components/：ChatPanel、DocPanel、SplitView（仕切り）、SummaryPage、AdminPanel
- client/src/components/Telomere.tsx：仕切りのそばに、自分と他の参加者の仕切りの位置を丸で表示（20帯ごとに人数をまとめる）
- client/src/export/figure/：サマリーのグラフを PNG・PowerPoint（横15cm、BIZ UDPゴシック 10pt、カラー／モノクロ）で書き出す
- client/src/export/exporter.ts：テキスト・JSON・Cosense 記法での書き出し

## 守る決まり
- 参加者の名前、発言、ログなどの実データを、コード・テスト・Git・チャットに出さない。例には架空のデータを使う
- 本番のデータベースは、確認なしに変更・削除しない。server/scripts/ の実行も含む
- 負荷試験（load-test.js、socketio-test.yml、server/bench/ など）を本番に向けて実行しない
- ログの記録項目や保存形式（UserActionLog、SystemLog、SummarySnapshot など）を変えるときは、先に確認する
- 論文や発表で説明した機能の動きを変えるときは、先に確認する：チャットとドキュメントの縦の統合、仕切りの位置の記録・匿名共有、サマリー
- 接続情報や API キーを書かない。.env の値は表示しない（変数の名前を挙げるのはよい）
- 説明と報告は日本語で、平易な言葉で書く
